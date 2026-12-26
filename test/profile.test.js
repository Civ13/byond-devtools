import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  analyzeProfile,
  analyzeSendmapsProfile,
  diffProfiles,
  escapeHtml,
  ownerTypeOf,
  parseProfileRows,
  parseSendmapsRows,
  renderProfileHtml,
} from '../src/profile.js';
import { loadProfileReport, writeProfileHtml } from '../src/profile-project.js';
import { createAgentApi } from '../src/agent-api.js';

const execFileAsync = promisify(execFile);

test('parseProfileRows validates JSON arrays, BOM, bounds, and malformed entries', () => {
  const rows = parseProfileRows('\uFEFF[{"name":"/proc/a","calls":4,"self":0.1,"total":0.5,"real":0.6,"over":1}]');
  assert.deepEqual(rows, [{ name: '/proc/a', calls: 4, self: 0.1, total: 0.5, real: 0.6, over: 1 }]);
  assert.deepEqual(parseProfileRows('[]'), []);
  assert.throws(() => parseProfileRows('{bad'), /Malformed profile JSON/);
  assert.throws(() => parseProfileRows('{}'), /must be an array/);
  assert.throws(() => parseProfileRows('[{"calls":1}]'), /Invalid proc profile entry/);
  assert.throws(() => parseProfileRows('[{"name":"/a"}]', { maxBytes: 5 }), /byte limit/);
  assert.throws(() => parseProfileRows('[{"name":"/a"},{"name":"/b"}]', { maxRows: 1 }), /maxRows/);
});

test('parseSendmapsRows and analyzeSendmapsProfile aggregate strictly per unit', () => {
  assert.deepEqual(parseSendmapsRows('[]'), []);
  const empty = analyzeSendmapsProfile([]);
  assert.equal(empty.entryCount, 0);
  assert.equal(empty.mixedUnits, false);
  assert.deepEqual(empty.totalsByUnit, []);

  const rows = parseSendmapsRows(JSON.stringify([
    { name: 'SendMaps', value: 0.125, calls: 50, unit: 'seconds' },
    { name: 'TurfUpdates', value: 400, calls: 50, unit: 'turfs' },
    { name: 'OtherTimer', value: 0.025, calls: 0, unit: 'seconds' },
    { name: 'RawCounter', value: 12, calls: 3 },
  ]));
  const summary = analyzeSendmapsProfile(rows, { top: 2 });
  assert.equal(summary.entryCount, 4);
  assert.equal(summary.totalCalls, 103);
  assert.equal(summary.mixedUnits, true);
  assert.equal(summary.entries.length, 2);
  assert.equal(summary.entries[0].name, 'TurfUpdates');
  assert.equal(summary.entries[0].valuePerCall, 8);
  assert.deepEqual(summary.totalsByUnit, [
    { unit: 'seconds', totalValue: 0.15, totalCalls: 50, entries: 2 },
    { unit: 'turfs', totalValue: 400, totalCalls: 50, entries: 1 },
    { unit: null, totalValue: 12, totalCalls: 3, entries: 1 },
  ]);
  assert.throws(() => parseSendmapsRows('[{"value":1}]'), /Invalid sendmaps/);
});

test('analyzeProfile computes metrics, handles 0 calls, sorts all modes, and groups by owner type', () => {
  const sample = [
    { name: '/mob/living/simple_animal/proc/tick', calls: 100, self: 0.2, total: 1.0, real: 1.1, over: 5 },
    { name: '/mob/living/simple_animal/verb/yell', calls: 0, self: 0, total: 0, real: 0, over: 0 },
    { name: '/proc/cirrAstar', calls: 20, self: 0.8, total: 0.9, real: 0.95, over: 1 },
    { name: '/world/New', calls: 1, self: 0.05, total: 0.5, real: 0.55, over: 0 },
  ];

  const byTotal = analyzeProfile(sample, { sortBy: 'total', groupByType: true });
  assert.equal(byTotal.procs[0].proc, '/mob/living/simple_animal/proc/tick');
  assert.equal(byTotal.procs[0].selfMs, 200);
  assert.equal(byTotal.procs[0].totalMs, 1000);
  assert.equal(byTotal.procs[0].usPerCall, 2000);
  assert.equal(byTotal.procs[0].totalUsPerCall, 10000);
  assert.equal(byTotal.procs[0].calleeShare, 0.8);
  assert.equal(byTotal.procs[0].overtimeRatio, 0.05);

  const zeroRow = byTotal.procs.find(p => p.proc === '/mob/living/simple_animal/verb/yell');
  assert.equal(zeroRow.usPerCall, 0);
  assert.equal(zeroRow.totalUsPerCall, 0);
  assert.equal(zeroRow.calleeShare, 0);
  assert.equal(zeroRow.overtimeRatio, 0);

  assert.equal(ownerTypeOf('/mob/living/simple_animal/proc/tick'), '/mob/living/simple_animal');
  assert.equal(ownerTypeOf('/proc/cirrAstar'), '/proc');
  assert.equal(ownerTypeOf('/world/New'), '/world');
  assert.equal(byTotal.groups[0].type, '/mob/living/simple_animal');
  assert.equal(byTotal.groups[0].procCount, 2);
  assert.equal(byTotal.groups[0].calls, 100);
  assert.equal(byTotal.groups[0].overtime, 5);

  assert.equal(analyzeProfile(sample, { sortBy: 'self' }).procs[0].proc, '/proc/cirrAstar');
  assert.equal(analyzeProfile(sample, { sortBy: 'calls' }).procs[0].proc, '/mob/living/simple_animal/proc/tick');
  assert.equal(analyzeProfile(sample, { sortBy: 'us_per_call' }).procs[0].proc, '/world/New');
  assert.equal(analyzeProfile(sample, { sortBy: 'overtime' }).procs[0].proc, '/mob/living/simple_animal/proc/tick');
  assert.throws(() => analyzeProfile(sample, { sortBy: 'bogus' }), /Invalid sortBy/);
});

test('diffProfiles aligns procs and computes regressions, improvements, and speedupFactor', () => {
  const before = [
    { name: '/proc/cirrAstar', calls: 100, self: 2.0, total: 2.5, real: 2.5, over: 4 },
    { name: '/proc/slow_new', calls: 10, self: 0.1, total: 0.1, real: 0.1, over: 0 },
    { name: '/proc/removed', calls: 5, self: 0.2, total: 0.2, real: 0.2, over: 0 },
  ];
  const after = [
    { name: '/proc/cirrAstar', calls: 100, self: 0.5, total: 0.6, real: 0.6, over: 0 },
    { name: '/proc/slow_new', calls: 10, self: 0.3, total: 0.4, real: 0.4, over: 1 },
    { name: '/proc/added', calls: 2, self: 0.05, total: 0.05, real: 0.05, over: 0 },
  ];
  const diff = diffProfiles(before, after, { top: 10 });
  assert.equal(diff.regressions[0].proc, '/proc/slow_new');
  assert.ok(Math.abs(diff.regressions[0].deltaTotalSeconds - 0.3) < 1e-9);
  assert.equal(diff.improvements[0].proc, '/proc/cirrAstar');
  assert.ok(Math.abs(diff.improvements[0].deltaTotalSeconds - -1.9) < 1e-9);
  assert.equal(diff.improvements[0].speedupFactor, 4);
  assert.ok(Math.abs(diff.totals.beforeTotalSeconds - 2.8) < 1e-9);
  assert.ok(Math.abs(diff.totals.afterTotalSeconds - 1.05) < 1e-9);
  assert.ok(diff.totals.percentChange < 0);
});

test('renderProfileHtml escapes XSS payloads strictly and uses zero external assets', () => {
  const xssProc = '/proc/<script>alert("xss\'1&2")</script>';
  const analysis = analyzeProfile([{ name: xssProc, calls: 1, self: 0.1, total: 0.1, real: 0.1, over: 0 }], {
    groupByType: true,
    sendmapsRows: [{ name: '<img src=x onerror=alert(1)>', value: 1, calls: 1, unit: 'ms&"' }],
  });
  const diff = diffProfiles([], [{ name: xssProc, calls: 1, self: 0.1, total: 0.1, real: 0.1, over: 0 }]);
  const html = renderProfileHtml({ analysis, diff }, { title: '<Title & "Quote" \'Single\'>' });

  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&#39;1&amp;2&quot;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;Title &amp; &quot;Quote&quot; &#39;Single&#39;&gt;/);
});

test('10,000-proc JSON parse and analysis throughput benchmark', () => {
  const rows = [];
  for (let i = 0; i < 10000; i++) {
    rows.push({
      name: `/obj/type_${i % 100}/proc/op_${i}`,
      calls: (i % 50) + 1,
      self: (i % 100) * 0.0001,
      total: (i % 100) * 0.0002,
      real: (i % 100) * 0.00025,
      over: i % 3,
    });
  }
  const payload = JSON.stringify(rows);
  const t0 = performance.now();
  const report = analyzeProfile(parseProfileRows(payload), { top: 25, groupByType: true });
  const elapsedMs = performance.now() - t0;
  assert.equal(report.totals.procCount, 10000);
  assert.equal(report.procs.length, 25);
  assert.equal(report.groups.length, 25);
  assert.ok(elapsedMs < 2000, `10k-proc parse+analyze took ${elapsedMs.toFixed(1)} ms`);
});

test('profile-project, CLI profile standalone/--root/--html/--force, and MCP profile_analyze', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bd-profile-'));
  const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'bd-profile-out-'));
  try {
    const beforeFile = path.join(dir, 'before.json');
    const afterFile = path.join(dir, 'after.json');
    const sendmapsFile = path.join(dir, 'sendmaps.json');
    const htmlFile = path.join(dir, 'report.html');
    const outsideFile = path.join(outsideDir, 'secret.json');

    await writeFile(beforeFile, JSON.stringify([
      { name: '/proc/cirrAstar', calls: 100, self: 1.0, total: 1.2, real: 1.2, over: 2 },
    ]));
    await writeFile(afterFile, JSON.stringify([
      { name: '/proc/cirrAstar', calls: 100, self: 0.25, total: 0.3, real: 0.3, over: 0 },
      { name: '/mob/living/proc/Life', calls: 50, self: 0.1, total: 0.2, real: 0.2, over: 1 },
    ]));
    await writeFile(sendmapsFile, JSON.stringify([
      { name: 'SendMaps', value: 0.04, calls: 20, unit: 'seconds' },
    ]));
    await writeFile(outsideFile, '[]');

    // writeProfileHtml refuses overwrite without force: true
    await writeProfileHtml(htmlFile, '<html>initial</html>', { force: false });
    await assert.rejects(() => writeProfileHtml(htmlFile, '<html>second</html>', { force: false }), /pass --force to overwrite/);
    await writeProfileHtml(htmlFile, '<html>second</html>', { force: true });
    assert.equal(await readFile(htmlFile, 'utf8'), '<html>second</html>');

    // CLI standalone (no --root) + --html --force
    const { stdout } = await execFileAsync(process.execPath, [
      'src/cli.js', 'profile',
      '--in', afterFile,
      '--before', beforeFile,
      '--sendmaps', sendmapsFile,
      '--sort', 'self',
      '--group',
      '--top', '5',
      '--html', htmlFile,
      '--force',
    ]);
    const cliOut = JSON.parse(stdout);
    assert.equal(cliOut.schemaVersion, 1);
    assert.equal(cliOut.provenance.truthLayer, 'byond-profile');
    assert.equal(cliOut.data.procs[0].proc, '/proc/cirrAstar');
    assert.equal(cliOut.data.groups.length, 2);
    assert.equal(cliOut.data.sendmaps.entryCount, 1);
    assert.equal(cliOut.data.diff.improvements[0].proc, '/proc/cirrAstar');
    assert.match(await readFile(htmlFile, 'utf8'), /<!doctype html>/);

    // CLI with --root containment refuses escaping paths
    await assert.rejects(() => execFileAsync(process.execPath, [
      'src/cli.js', 'profile', '--root', dir, '--in', '../' + path.basename(outsideDir) + '/secret.json',
    ]), /escapes project root/);

    // CLI with --root works for relative paths
    const { stdout: rootedOut } = await execFileAsync(process.execPath, [
      'src/cli.js', 'profile', '--root', dir, '--in', 'after.json', '--before', 'before.json',
    ]);
    assert.equal(JSON.parse(rootedOut).data.diff.improvements[0].speedupFactor, 4);

    // loadProfileReport works directly
    const loaded = await loadProfileReport({ root: dir, file: 'after.json', sendmapsFile: 'sendmaps.json' });
    assert.equal(loaded.analysis.sendmaps.totalCalls, 20);

    // MCP profile_analyze (project-relative and outDir absolute allowed; outside rejected)
    const mcpOutDir = path.join(dir, 'mcp-out');
    await mkdir(mcpOutDir, { recursive: true });
    const outDirFile = path.join(mcpOutDir, 'captured.json');
    await writeFile(outDirFile, await readFile(afterFile));

    const api = createAgentApi({ root: dir, outDir: mcpOutDir });
    const tool = api.tools.find(t => t.name === 'profile_analyze');
    assert.equal(tool.annotations.readOnlyHint, true);

    const res = await api.call('profile_analyze', {
      file: outDirFile,
      before_file: 'before.json',
      sendmaps_file: 'sendmaps.json',
      group_by_type: true,
      sort_by: 'total',
    });
    assert.equal(res.data.procs[0].proc, '/proc/cirrAstar');
    assert.equal(res.data.groups.length, 2);
    assert.equal(res.data.diff.improvements[0].speedupFactor, 4);
    assert.equal(res.data.sendmaps.entryCount, 1);

    await assert.rejects(() => api.call('profile_analyze', { file: outsideFile }), /inside the server output folder/);
    await assert.rejects(() => api.call('profile_analyze', { file: 'after.json', unknown_key: 1 }), /unknown argument/);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(outsideDir, { recursive: true, force: true });
  }
});
