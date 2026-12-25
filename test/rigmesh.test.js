import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MANIFEST_SCHEMA,
  IPC_SCHEMA,
  LOOPBACK_HOST,
  buildWorkloadArgv,
  drainRm01Frames,
  encodeRm01Frame,
  redactSecrets,
  sanitizeWorkloadDescriptor,
  validateIpcDescriptor,
  validateManifest,
} from '../src/rigmesh.js';
import {
  RigmeshUnavailableError,
  createIpcClient,
  discoverIpcEndpoint,
  dispatchJob,
  loadManifest,
} from '../src/rigmesh-client.js';

const MANIFEST_PATH = path.resolve(import.meta.dirname, '..', 'rigmesh', 'jobs.manifest.json');
const TEST_TOKEN = 'a'.repeat(64);

async function makeTempDir() {
  return mkdtemp(path.join(os.tmpdir(), 'byond-devtools-rigmesh-'));
}

test('checked-in rigmesh/jobs.manifest.json loads cleanly and validates allowlisted args', async () => {
  const manifest = await loadManifest(MANIFEST_PATH);
  assert.equal(manifest.schema, MANIFEST_SCHEMA);
  const ids = Object.keys(manifest.workloads).sort();
  assert.deepEqual(ids, [
    'byond.devtools.check',
    'byond.devtools.compile',
    'byond.devtools.lint',
    'byond.devtools.render',
    'byond.devtools.storeys',
    'byond.devtools.summary',
  ]);

  const renderArgv = buildWorkloadArgv(manifest.workloads['byond.devtools.render'], {
    root: '.',
    dme: 'project.dme',
    map: 'maps/test.dmm',
    out: 'out/preview.png',
    tree: 'fixtures/tree.xml',
    z: 1,
    x1: 1,
    y1: 1,
    x2: 16,
    y2: 16,
    joins: 'auto',
    heights: 'off',
    areas: true,
    show_invisible: false,
  });
  assert.deepEqual(renderArgv, [
    'node', 'src/cli.js', 'render',
    '--root', '.',
    '--dme', 'project.dme',
    '--map', 'maps/test.dmm',
    '--out', 'out/preview.png',
    '--tree', 'fixtures/tree.xml',
    '--z', '1',
    '--x1', '1',
    '--y1', '1',
    '--x2', '16',
    '--y2', '16',
    '--joins', 'auto',
    '--heights', 'off',
    '--areas',
  ]);

  const compileArgv = buildWorkloadArgv(manifest.workloads['byond.devtools.compile'], {
    root: '.',
    dme: 'project.dme',
    byond: 'byond/bin',
  });
  assert.deepEqual(compileArgv, [
    'node', 'src/cli.js', 'compile',
    '--root', '.',
    '--dme', 'project.dme',
    '--byond', 'byond/bin',
  ]);

  const sanitized = sanitizeWorkloadDescriptor(manifest.workloads['byond.devtools.render']);
  assert.equal(sanitized.workload_id, 'byond.devtools.render');
  assert.equal(sanitized.executable, 'node');
  assert.equal(sanitized.artifact_manifest_key, 'out');
});

test('validateManifest and buildWorkloadArgv enforce strict allowlist and injection checks', () => {
  assert.throws(() => validateManifest({ schema: 'wrong', workloads: [] }), /schema/);
  assert.throws(() => validateManifest({
    schema: MANIFEST_SCHEMA,
    workloads: [
      { workload_id: 'dup.job', argv: ['node', '-v'] },
      { workload_id: 'dup.job', argv: ['node', '-v'] },
    ],
  }), /Duplicate/);
  assert.throws(() => validateManifest({
    schema: MANIFEST_SCHEMA,
    workloads: [{ workload_id: 'bad id!', argv: ['node'] }],
  }), /workload_id/);
  assert.throws(() => validateManifest({
    schema: MANIFEST_SCHEMA,
    workloads: [{ workload_id: 'bad.timeout', argv: ['node'], max_timeout_seconds: 0 }],
  }), /max_timeout_seconds/);

  const manifest = validateManifest({
    schema: MANIFEST_SCHEMA,
    workloads: [{
      workload_id: 'demo.render',
      argv: ['node', 'src/cli.js', 'render'],
      strict_params: true,
      allowed_params: {
        map: { flag: '--map', required: true, pattern: '/^[a-z0-9_\\/]+\\.dmm$/D' },
        mode: { flag: '--mode', enum: ['preview', 'full'] },
      },
    }],
  });
  const spec = manifest.workloads['demo.render'];
  assert.throws(() => buildWorkloadArgv(spec, {}), /Missing required/);
  assert.throws(() => buildWorkloadArgv(spec, { map: 'a.dmm', extra: 'x' }), /Disallowed parameter/);
  assert.throws(() => buildWorkloadArgv(spec, { map: '../secret.dmm' }), /traversal/);
  assert.throws(() => buildWorkloadArgv(spec, { map: '--evil.dmm' }), /start with '-'/);
  assert.throws(() => buildWorkloadArgv(spec, { map: 'a.dmm\n--evil' }), /control characters/);
  assert.throws(() => buildWorkloadArgv(spec, { map: 'a.dmm', mode: 'shell' }), /enum/);
});

test('loadManifest refuses symlinked manifest files when symlinks are permitted', async t => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));
  const real = path.join(dir, 'real.json');
  const link = path.join(dir, 'link.json');
  await writeFile(real, JSON.stringify({ schema: MANIFEST_SCHEMA, workloads: [] }));
  try {
    await symlink(real, link);
  } catch {
    t.skip('Symlink creation is not permitted in this environment.');
    return;
  }
  await assert.rejects(() => loadManifest(link), /symlink/);
});

test('RM01 binary codec round-trips single, chunked, and multi-frame streams', () => {
  const f1 = encodeRm01Frame({ op: 'job.submit', workload_id: 'byond.devtools.summary' }, 'hello');
  const f2 = encodeRm01Frame({ op: 'job.status', job_id: 'j1' });
  const combined = new Uint8Array(f1.byteLength + f2.byteLength);
  combined.set(f1, 0);
  combined.set(f2, f1.byteLength);

  // Feed incomplete prefix first.
  const first = drainRm01Frames(combined.subarray(0, f1.byteLength + 5));
  assert.equal(first.frames.length, 1);
  assert.deepEqual(first.frames[0].header, { op: 'job.submit', workload_id: 'byond.devtools.summary' });
  assert.equal(new TextDecoder().decode(first.frames[0].payload), 'hello');
  assert.equal(first.rest.byteLength, 5);

  // Feed remaining bytes.
  const tail = new Uint8Array(first.rest.byteLength + (combined.byteLength - f1.byteLength - 5));
  tail.set(first.rest, 0);
  tail.set(combined.subarray(f1.byteLength + 5), first.rest.byteLength);
  const second = drainRm01Frames(tail);
  assert.equal(second.frames.length, 1);
  assert.deepEqual(second.frames[0].header, { op: 'job.status', job_id: 'j1' });
  assert.equal(second.rest.byteLength, 0);

  // Negative controls.
  assert.throws(() => drainRm01Frames(new Uint8Array(12)), /magic/);
  assert.throws(() => encodeRm01Frame([]), /object/);
});

test('discoverIpcEndpoint validates loopback, token format, and optional absence', async t => {
  const dir = await makeTempDir();
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(await discoverIpcEndpoint(path.join(dir, 'missing')), null);
  assert.equal(await discoverIpcEndpoint(dir), null);

  await writeFile(path.join(dir, 'ipc.json'), JSON.stringify({
    schema: IPC_SCHEMA,
    host: LOOPBACK_HOST,
    port: 43210,
    pid: 1234,
    token_file: 'ipc-token',
  }));
  await writeFile(path.join(dir, 'ipc-token'), `${TEST_TOKEN}\n`);
  const ep = await discoverIpcEndpoint(dir);
  assert.equal(ep.host, LOOPBACK_HOST);
  assert.equal(ep.port, 43210);
  assert.equal(ep.token, TEST_TOKEN);

  assert.throws(() => validateIpcDescriptor({ schema: IPC_SCHEMA, host: '0.0.0.0', port: 1, pid: 1 }, TEST_TOKEN), /non-loopback/);
  assert.throws(() => validateIpcDescriptor({ schema: IPC_SCHEMA, host: LOOPBACK_HOST, port: 1, pid: 1, token_file: '../tok' }, TEST_TOKEN), /token_file/);
  assert.throws(() => validateIpcDescriptor({ schema: IPC_SCHEMA, host: LOOPBACK_HOST, port: 1, pid: 1 }, 'short'), /64-character/);
  assert.equal(redactSecrets(`tok=${TEST_TOKEN} host=192.0.2.9 local=127.0.0.1`, [TEST_TOKEN]), 'tok=[REDACTED] host=[REDACTED] local=127.0.0.1');
});

test('dispatchJob dispatches via injected transport, preserves remote failures, and falls back only when unavailable', async () => {
  const manifest = await loadManifest(MANIFEST_PATH);
  const endpoint = validateIpcDescriptor({ schema: IPC_SCHEMA, host: LOOPBACK_HOST, port: 43211, pid: 42 }, TEST_TOKEN);

  // 1. Remote success via injected transport.
  const calls = [];
  const okClient = createIpcClient({
    endpoint,
    transport: async frame => {
      calls.push(frame.header.op);
      assert.equal(frame.header.token, TEST_TOKEN);
      if (frame.header.op === 'job.submit') {
        return { header: { job: { job_id: 'job-1', state: 'queued', target_peer: 'laptop' } }, payload: new Uint8Array(0) };
      }
      if (frame.header.op === 'job.status') {
        return { header: { job: { job_id: 'job-1', state: 'succeeded', exit_code: 0, target_peer: 'laptop' } }, payload: new Uint8Array(0) };
      }
      if (frame.header.op === 'job.logs') {
        return { header: { lines: [{ level: 'info', message: 'rendered ok' }] }, payload: new Uint8Array(0) };
      }
      if (frame.header.op === 'job.artifacts') {
        return { header: { artifacts: [{ name: 'preview.png', bytes: 123 }] }, payload: new Uint8Array(0) };
      }
      throw new Error(`Unexpected op ${frame.header.op}`);
    },
  });

  const remoteOk = await dispatchJob({
    manifest,
    workloadId: 'byond.devtools.render',
    params: { root: '.', dme: 'game.dme', map: 'maps/a.dmm', out: 'out/preview.png' },
    targetPeer: 'laptop',
    remoteClient: okClient,
    localRunner: async () => { throw new Error('localRunner should not run'); },
    pollIntervalMs: 10,
  });
  assert.equal(remoteOk.provenance.mode, 'remote');
  assert.equal(remoteOk.provenance.targetPeer, 'laptop');
  assert.equal(remoteOk.state, 'succeeded');
  assert.equal(remoteOk.exitCode, 0);
  assert.equal(remoteOk.artifacts.length, 1);
  assert.deepEqual(calls, ['job.submit', 'job.status', 'job.logs', 'job.artifacts']);

  // 2. Remote terminal failure must NOT fall back to local execution.
  const failClient = createIpcClient({
    endpoint,
    transport: async frame => {
      if (frame.header.op === 'job.submit') return { header: { job: { job_id: 'job-2', state: 'queued' } }, payload: new Uint8Array(0) };
      if (frame.header.op === 'job.status') return { header: { job: { job_id: 'job-2', state: 'failed', exit_code: 3 } }, payload: new Uint8Array(0) };
      return { header: {}, payload: new Uint8Array(0) };
    },
  });
  const remoteFail = await dispatchJob({
    manifest,
    workloadId: 'byond.devtools.summary',
    params: { root: '.', map: 'fixtures/tiny.dmm' },
    remoteClient: failClient,
    localRunner: async () => { throw new Error('must not mask remote failure'); },
    pollIntervalMs: 10,
  });
  assert.equal(remoteFail.provenance.mode, 'remote');
  assert.equal(remoteFail.state, 'failed');
  assert.equal(remoteFail.exitCode, 3);

  // 3. Remote unavailable triggers clean local-fallback with provenance.
  const downClient = createIpcClient({
    endpoint,
    transport: async () => { throw new RigmeshUnavailableError(`daemon down token=${TEST_TOKEN}`); },
  });
  let localArgv = null;
  const fallbackRes = await dispatchJob({
    manifest,
    workloadId: 'byond.devtools.summary',
    params: { root: '.', map: 'fixtures/tiny.dmm' },
    remoteClient: downClient,
    localRunner: async argv => {
      localArgv = argv;
      return { exitCode: 0, timedOut: false, stdout: '{"schemaVersion":1}', stderr: '' };
    },
  });
  assert.equal(fallbackRes.provenance.mode, 'local-fallback');
  assert.match(fallbackRes.provenance.fallbackReason, /\[REDACTED\]/);
  assert.equal(fallbackRes.provenance.fallbackReason.includes(TEST_TOKEN), false);
  assert.equal(fallbackRes.state, 'succeeded');
  assert.deepEqual(localArgv, ['node', 'src/cli.js', 'summary', '--root', '.', '--map', 'fixtures/tiny.dmm']);

  // 4. Disallowed workload and bad params reject BEFORE touching remote or local.
  await assert.rejects(() => dispatchJob({
    manifest,
    workloadId: 'shell.exec',
    remoteClient: okClient,
    localRunner: async () => { throw new Error('must not run'); },
  }), /not allowlisted/);
  await assert.rejects(() => dispatchJob({
    manifest,
    workloadId: 'byond.devtools.summary',
    params: { root: '..', map: 'fixtures/tiny.dmm' },
    remoteClient: okClient,
    localRunner: async () => { throw new Error('must not run'); },
  }), /traversal/);
});

test('createIpcClient completes real RM01 binary round-trip over ephemeral 127.0.0.1 socket', async t => {
  const manifest = await loadManifest(MANIFEST_PATH);
  const server = createServer(socket => {
    let buf = new Uint8Array(0);
    socket.on('data', chunk => {
      const merged = new Uint8Array(buf.byteLength + chunk.byteLength);
      merged.set(buf, 0);
      merged.set(chunk, buf.byteLength);
      const { frames, rest } = drainRm01Frames(merged);
      buf = rest;
      for (const f of frames) {
        assert.equal(f.header.token, TEST_TOKEN);
        let replyHeader;
        if (f.header.op === 'job.submit') replyHeader = { job: { job_id: 'tcp-1', state: 'queued' } };
        else if (f.header.op === 'job.status') replyHeader = { job: { job_id: 'tcp-1', state: 'succeeded', exit_code: 0 } };
        else if (f.header.op === 'job.logs') replyHeader = { lines: [{ level: 'info', message: 'loopback ok' }] };
        else if (f.header.op === 'job.artifacts') replyHeader = { artifacts: [] };
        else replyHeader = { error: 'unknown op' };
        socket.write(encodeRm01Frame(replyHeader));
      }
    });
  });

  await new Promise(resolve => server.listen(0, LOOPBACK_HOST, resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const endpoint = validateIpcDescriptor({ schema: IPC_SCHEMA, host: LOOPBACK_HOST, port, pid: process.pid }, TEST_TOKEN);
  const client = createIpcClient({ endpoint, timeoutMs: 2000 });

  const res = await dispatchJob({
    manifest,
    workloadId: 'byond.devtools.summary',
    params: { root: '.', map: 'fixtures/tiny.dmm' },
    remoteClient: client,
    pollIntervalMs: 10,
  });
  assert.equal(res.provenance.mode, 'remote');
  assert.equal(res.state, 'succeeded');
  assert.equal(res.logs[0].message, 'loopback ok');
});
