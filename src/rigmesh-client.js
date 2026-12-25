/**
 * I/O adapter for Rigmesh job manifest loading, loopback RM01 IPC discovery/client,
 * and remote-with-local-fallback job dispatch.
 *
 * Strictly opt-in: connects only to 127.0.0.1 (no DNS), refuses symlinks on manifests
 * and IPC discovery files, never leaks auth tokens in errors, and never runs a shell.
 */

import { lstat, readFile, realpath } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  DEFAULT_MAX_HEADER_BYTES,
  DEFAULT_MAX_PAYLOAD_BYTES,
  MAX_MANIFEST_BYTES,
  TERMINAL_JOB_STATES,
  buildWorkloadArgv,
  drainRm01Frames,
  encodeRm01Frame,
  redactSecrets,
  validateIpcDescriptor,
  validateManifest,
} from './rigmesh.js';

export const IPC_INFO_FILE = 'ipc.json';
export const MAX_IPC_INFO_BYTES = 16_384;
export const MAX_IPC_TOKEN_BYTES = 256;

const DEFAULT_TIMEOUT_MS = 5_000;

async function assertRegularNoSymlink(filePath, label, maxBytes) {
  const st = await lstat(filePath);
  if (st.isSymbolicLink()) throw new Error(`Refusing symlinked ${label}.`);
  if (!st.isFile()) throw new Error(`Missing regular ${label}.`);
  if (st.size <= 0 || st.size > maxBytes) throw new Error(`Invalid ${label} size.`);
}

/**
 * Load and strictly validate a `rigmesh.jobs.manifest.v1` JSON file.
 * Refuses symlinks on the manifest file and its parent directory.
 */
export async function loadManifest(manifestPath) {
  if (typeof manifestPath !== 'string' || manifestPath.trim() === '' || manifestPath.includes('\0')) {
    throw new Error('Job manifest path must not be empty or contain NUL bytes.');
  }
  const trimmed = manifestPath.replace(/[\\/]+$/, '');
  const st = await lstat(trimmed);
  if (st.isSymbolicLink()) throw new Error('Refusing symlinked job manifest file.');
  const parent = path.dirname(trimmed);
  if (parent && parent !== trimmed) {
    const parentStat = await lstat(parent);
    if (parentStat.isSymbolicLink()) throw new Error('Refusing symlinked job manifest parent directory.');
  }
  if (!st.isFile()) throw new Error('Job manifest file does not exist.');
  if (st.size <= 0 || st.size > MAX_MANIFEST_BYTES) {
    throw new Error('Job manifest file size is invalid or exceeds limit.');
  }
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(trimmed));
  const data = JSON.parse(raw);
  return validateManifest(data);
}

/**
 * Discover a local Rigmesh node from `<stateDir>/ipc.json` + token file.
 * Returns `null` when `<stateDir>` or `ipc.json` is absent so callers remain opt-in.
 */
export async function discoverIpcEndpoint(stateDir) {
  if (typeof stateDir !== 'string' || stateDir === '' || stateDir.includes('\0')) {
    throw new Error('Rigmesh IPC state directory must not be empty.');
  }
  const trimmed = stateDir.replace(/[\\/]+$/, '');
  if (!trimmed) throw new Error('Rigmesh IPC state directory must not be a filesystem root.');

  let dirStat;
  try {
    dirStat = await lstat(trimmed);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (dirStat.isSymbolicLink()) throw new Error('Refusing symlinked Rigmesh IPC state directory.');
  if (!dirStat.isDirectory()) return null;

  const realDir = await realpath(trimmed);
  const infoPath = path.join(realDir, IPC_INFO_FILE);
  try {
    await assertRegularNoSymlink(infoPath, 'ipc.json', MAX_IPC_INFO_BYTES);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }

  const infoRaw = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(infoPath));
  const info = JSON.parse(infoRaw);
  const tokenFile = info?.token_file === undefined ? 'ipc-token' : info.token_file;
  if (
    typeof tokenFile !== 'string'
    || tokenFile === ''
    || tokenFile.includes('..')
    || tokenFile.includes('/')
    || tokenFile.includes('\\')
    || tokenFile.includes('\0')
  ) {
    throw new Error('Invalid token_file in ipc.json.');
  }
  const tokenPath = path.join(realDir, tokenFile);
  await assertRegularNoSymlink(tokenPath, 'ipc token file', MAX_IPC_TOKEN_BYTES);
  const rawToken = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(tokenPath));
  return validateIpcDescriptor(info, rawToken);
}

/**
 * Tagged error thrown when a remote Rigmesh daemon cannot be reached before execution starts.
 */
export class RigmeshUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RigmeshUnavailableError';
  }
}

function sendRm01OverLoopback(endpoint, frameHeader, payload, timeoutMs, limits) {
  const wire = encodeRm01Frame(frameHeader, payload, limits);
  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = new Uint8Array(0);
    const socket = createConnection({ host: endpoint.host, port: endpoint.port });

    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn(arg);
    };

    const timer = setTimeout(() => {
      done(reject, new RigmeshUnavailableError(`Rigmesh IPC request '${frameHeader.op}' timed out.`));
    }, timeoutMs);

    socket.on('error', err => {
      done(reject, new RigmeshUnavailableError(`Rigmesh IPC connect failed: ${err.message}`));
    });
    socket.on('close', () => {
      if (!settled) done(reject, new RigmeshUnavailableError('Rigmesh IPC connection closed before response.'));
    });
    socket.on('data', chunk => {
      if (settled) return;
      const merged = new Uint8Array(buf.byteLength + chunk.byteLength);
      merged.set(buf, 0);
      merged.set(chunk, buf.byteLength);
      let drained;
      try {
        drained = drainRm01Frames(merged, limits);
      } catch (err) {
        done(reject, err);
        return;
      }
      buf = drained.rest;
      if (drained.frames.length > 0) done(resolve, drained.frames[0]);
    });
    socket.write(wire);
  });
}

/**
 * Create an authenticated RM01 loopback IPC client.
 * Pass `transport` to inject an offline mock `(frame, endpoint, timeoutMs) => ({ header, payload })`.
 */
export function createIpcClient({
  endpoint,
  transport = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxHeaderBytes = DEFAULT_MAX_HEADER_BYTES,
  maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES,
}) {
  if (!endpoint || endpoint.host !== '127.0.0.1') {
    throw new Error('IPC client requires a validated loopback endpoint.');
  }
  const limits = { maxHeaderBytes, maxPayloadBytes };
  const sanitize = msg => redactSecrets(msg, [endpoint.token]);

  async function request(op, header = {}, payload = new Uint8Array(0), overrideTimeoutMs = null) {
    const opName = String(op ?? '').trim();
    if (!opName) throw new Error('IPC op must not be empty.');
    const effectiveTimeout = overrideTimeoutMs ?? timeoutMs;
    const frameHeader = { ...header, op: opName, token: endpoint.token };
    try {
      if (transport) {
        const reply = await transport({ header: frameHeader, payload }, endpoint, effectiveTimeout);
        if (!reply || typeof reply !== 'object' || !reply.header || typeof reply.header !== 'object') {
          throw new Error('Mock IPC transport must return { header, payload }.');
        }
        return reply;
      }
      return await sendRm01OverLoopback(endpoint, frameHeader, payload, effectiveTimeout, limits);
    } catch (err) {
      const cleaned = sanitize(err?.message ?? String(err));
      if (err instanceof RigmeshUnavailableError) throw new RigmeshUnavailableError(cleaned);
      throw new Error(cleaned);
    }
  }

  async function requestHeader(op, header = {}, payload = new Uint8Array(0), overrideTimeoutMs = null) {
    const reply = await request(op, header, payload, overrideTimeoutMs);
    if (typeof reply.header.error === 'string' && reply.header.error !== '') {
      throw new Error(sanitize(reply.header.error));
    }
    return reply.header;
  }

  return {
    endpoint,
    request,
    requestHeader,
    jobWorkloads: () => requestHeader('job.workloads'),
    jobSubmit: (workloadId, params = {}, opts = {}) => {
      const hdr = { workload_id: workloadId, params };
      if (opts.jobId) hdr.job_id = opts.jobId;
      if (opts.timeoutSeconds !== undefined) hdr.timeout_seconds = opts.timeoutSeconds;
      if (opts.targetPeer) hdr.target_peer = opts.targetPeer;
      return requestHeader('job.submit', hdr);
    },
    jobStatus: (jobId = null, opts = {}) => {
      const hdr = { limit: opts.limit ?? 20 };
      if (jobId) hdr.job_id = jobId;
      if (opts.state) hdr.state = opts.state;
      return requestHeader('job.status', hdr);
    },
    jobLogs: (jobId, opts = {}) => requestHeader('job.logs', {
      job_id: jobId,
      limit: opts.limit ?? 50,
      offset: opts.offset ?? 0,
    }),
    jobCancel: (jobId, reason = 'canceled') => requestHeader('job.cancel', { job_id: jobId, reason }),
    jobArtifacts: jobId => requestHeader('job.artifacts', { job_id: jobId }),
    waitForJob: async (jobId, { pollIntervalMs = 250, maxWaitMs = 300_000 } = {}) => {
      const deadline = Date.now() + Math.max(50, maxWaitMs);
      for (;;) {
        const res = await requestHeader('job.status', { job_id: jobId, limit: 1 });
        const job = res.job;
        if (job && typeof job === 'object' && TERMINAL_JOB_STATES.includes(job.state)) {
          return job;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for job '${jobId}'.`);
        }
        await new Promise(r => setTimeout(r, Math.max(10, pollIntervalMs)));
      }
    },
  };
}

/**
 * Default non-shell local runner using `child_process.spawn(..., { shell: false })`.
 */
export function runLocalArgv(argv, { cwd = undefined, env = undefined, timeoutMs = 300_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ exitCode: timedOut ? -1 : (code ?? -1), timedOut, stdout, stderr });
    });
  });
}

/**
 * Validate a workload call against the manifest allowlist, then dispatch to a remote
 * Rigmesh peer via `remoteClient`. Falls back to `localRunner` ONLY when no remote client
 * is configured or when the remote daemon is unavailable before execution starts.
 *
 * Validation errors and remote terminal failures (`failed`, `canceled`, `timed_out`)
 * are never masked by local fallback.
 */
export async function dispatchJob({
  manifest,
  workloadId,
  params = {},
  targetPeer = null,
  timeoutSeconds = null,
  remoteClient = null,
  localRunner = (argv, opts) => runLocalArgv(argv, opts),
  cwd = undefined,
  pollIntervalMs = 250,
  maxWaitMs = null,
}) {
  if (!manifest || !manifest.workloads || !Object.hasOwn(manifest.workloads, workloadId)) {
    throw new Error(`Workload '${String(workloadId)}' is not allowlisted in the Rigmesh manifest.`);
  }
  const spec = manifest.workloads[workloadId];
  const argv = buildWorkloadArgv(spec, params);
  const effectiveTimeoutSeconds = timeoutSeconds ?? spec.maxTimeoutSeconds;
  const effectiveWaitMs = maxWaitMs ?? effectiveTimeoutSeconds * 1000;

  let fallbackReason = null;
  if (remoteClient) {
    try {
      const submitRes = await remoteClient.jobSubmit(workloadId, params, {
        timeoutSeconds: effectiveTimeoutSeconds,
        targetPeer: targetPeer ?? undefined,
      });
      const jobId = submitRes?.job?.job_id;
      if (typeof jobId !== 'string' || jobId === '') {
        throw new Error('Remote job.submit reply did not include job.job_id.');
      }
      const job = await remoteClient.waitForJob(jobId, { pollIntervalMs, maxWaitMs: effectiveWaitMs });
      const [logsRes, artifactsRes] = await Promise.all([
        remoteClient.jobLogs(jobId).catch(() => ({ lines: [] })),
        remoteClient.jobArtifacts(jobId).catch(() => ({ artifacts: [] })),
      ]);
      return {
        schemaVersion: 1,
        provenance: {
          mode: 'remote',
          workloadId,
          targetPeer: job.target_peer ?? targetPeer ?? null,
          jobId,
          fallbackReason: null,
        },
        state: job.state,
        exitCode: typeof job.exit_code === 'number' ? job.exit_code : null,
        job,
        logs: Array.isArray(logsRes?.lines) ? logsRes.lines : [],
        artifacts: Array.isArray(artifactsRes?.artifacts) ? artifactsRes.artifacts : [],
        stdout: '',
        stderr: '',
      };
    } catch (err) {
      if (!(err instanceof RigmeshUnavailableError)) throw err;
      fallbackReason = err.message;
    }
  }

  const localRes = await localRunner(argv, {
    cwd: cwd ?? spec.cwd ?? undefined,
    env: Object.keys(spec.envOverrides).length ? spec.envOverrides : undefined,
    timeoutMs: effectiveWaitMs,
  });
  return {
    schemaVersion: 1,
    provenance: {
      mode: fallbackReason ? 'local-fallback' : 'local',
      workloadId,
      targetPeer: targetPeer ?? null,
      jobId: null,
      fallbackReason,
    },
    state: localRes.timedOut ? 'timed_out' : (localRes.exitCode === 0 ? 'succeeded' : 'failed'),
    exitCode: localRes.exitCode,
    job: null,
    logs: [],
    artifacts: [],
    stdout: localRes.stdout ?? '',
    stderr: localRes.stderr ?? '',
  };
}
