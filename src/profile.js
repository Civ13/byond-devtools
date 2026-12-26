/**
 * Pure BYOND proc & sendmaps profile analyzer, differential reporter, and self-contained HTML renderer.
 * No filesystem, path, process, child_process, or network access.
 */

export const PROFILE_SORT_FIELDS = Object.freeze(['total', 'self', 'calls', 'us_per_call', 'overtime']);
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_ROWS = 200000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function decodeJsonInput(input, maxBytes) {
  if (Array.isArray(input)) return input;
  let text;
  if (typeof input === 'string') {
    if (textEncoder.encode(input).byteLength > maxBytes) {
      throw new Error(`Profile input exceeds byte limit (${maxBytes})`);
    }
    text = input;
  } else if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) {
      throw new Error(`Profile input exceeds byte limit (${maxBytes})`);
    }
    text = textDecoder.decode(input);
  } else {
    throw new Error('Profile input must be a JSON string, UTF-8 bytes, or an array');
  }
  const clean = text.replace(/^\uFEFF/, '');
  let parsed;
  try {
    parsed = JSON.parse(clean);
  } catch (e) {
    throw new Error(`Malformed profile JSON: ${e.message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Profile JSON must be an array');
  }
  return parsed;
}

function nonNegNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function assertLimit(value, name, { min = 0, max = Infinity } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`);
  }
}

/**
 * Parse and validate BYOND `world.Profile(PROFILE_REFRESH, null, "json")` rows.
 * Accepts JSON string, UTF-8 Uint8Array, or pre-parsed array.
 */
export function parseProfileRows(input, { maxBytes = DEFAULT_MAX_BYTES, maxRows = DEFAULT_MAX_ROWS } = {}) {
  assertLimit(maxBytes, 'maxBytes', { min: 1 });
  assertLimit(maxRows, 'maxRows', { min: 1 });
  const raw = decodeJsonInput(input, maxBytes);
  if (raw.length > maxRows) {
    throw new Error(`Profile row count (${raw.length}) exceeds maxRows (${maxRows})`);
  }
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.name !== 'string' || !r.name) {
      throw new Error(`Invalid proc profile entry at index ${i}`);
    }
    rows.push({
      name: r.name,
      calls: Math.trunc(nonNegNumber(r.calls)),
      self: nonNegNumber(r.self),
      total: nonNegNumber(r.total),
      real: nonNegNumber(r.real),
      over: nonNegNumber(r.over),
    });
  }
  return rows;
}

/**
 * Parse and validate BYOND 516 `world.Profile(PROFILE_REFRESH, "sendmaps", "json")` rows:
 * `{ name, value, calls, unit? }`. Handles `[]` cleanly.
 */
export function parseSendmapsRows(input, { maxBytes = DEFAULT_MAX_BYTES, maxRows = DEFAULT_MAX_ROWS } = {}) {
  assertLimit(maxBytes, 'maxBytes', { min: 1 });
  assertLimit(maxRows, 'maxRows', { min: 1 });
  const raw = decodeJsonInput(input, maxBytes);
  if (raw.length > maxRows) {
    throw new Error(`Sendmaps row count (${raw.length}) exceeds maxRows (${maxRows})`);
  }
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (!r || typeof r !== 'object' || Array.isArray(r) || typeof r.name !== 'string' || !r.name) {
      throw new Error(`Invalid sendmaps profile entry at index ${i}`);
    }
    const unit = typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim() : null;
    rows.push({
      name: r.name,
      value: nonNegNumber(r.value),
      calls: Math.trunc(nonNegNumber(r.calls)),
      unit,
    });
  }
  return rows;
}

/**
 * Aggregate `"sendmaps"` rows strictly per `unit` (never summing mixed units together)
 * and return top entries sorted by `value` descending.
 */
export function analyzeSendmapsProfile(sendmapsRows, { top = 25 } = {}) {
  assertLimit(top, 'top', { min: 0, max: DEFAULT_MAX_ROWS });
  const rows = parseSendmapsRows(sendmapsRows);
  const byUnit = new Map();
  let totalCalls = 0;

  const entries = rows.map(r => {
    totalCalls += r.calls;
    const unitKey = r.unit ?? '';
    let bucket = byUnit.get(unitKey);
    if (!bucket) {
      bucket = { unit: r.unit, totalValue: 0, totalCalls: 0, entries: 0 };
      byUnit.set(unitKey, bucket);
    }
    bucket.totalValue += r.value;
    bucket.totalCalls += r.calls;
    bucket.entries += 1;
    return {
      name: r.name,
      calls: r.calls,
      value: r.value,
      unit: r.unit,
      valuePerCall: r.calls > 0 ? r.value / r.calls : 0,
    };
  });

  entries.sort((a, b) => (b.value - a.value) || (b.calls - a.calls) || a.name.localeCompare(b.name));
  const totalsByUnit = [...byUnit.values()].sort((a, b) => {
    if (a.unit === b.unit) return 0;
    if (a.unit === null) return 1;
    if (b.unit === null) return -1;
    return a.unit.localeCompare(b.unit);
  });

  return {
    entryCount: rows.length,
    totalCalls,
    mixedUnits: totalsByUnit.length > 1,
    totalsByUnit,
    entries: entries.slice(0, top),
  };
}

/** Extract the DM owner type prefix from a proc path (e.g. `/mob/living/proc/foo` -> `/mob/living`, `/proc/bar` -> `/proc`). */
export function ownerTypeOf(procName) {
  const s = String(procName).trim();
  if (s === '/proc' || s.startsWith('/proc/')) return '/proc';
  if (s === '/verb' || s.startsWith('/verb/')) return '/verb';
  const procOrVerb = /^(.*?)\/(?:proc|verb)\//.exec(s);
  if (procOrVerb) return procOrVerb[1] || '/proc';
  if (s.startsWith('/')) {
    const slash = s.lastIndexOf('/');
    if (slash > 0) return s.slice(0, slash);
  }
  return s || '(unknown)';
}

function buildProcMetrics({ proc, calls, selfSeconds, totalSeconds, realSeconds, overtime }) {
  return {
    proc,
    calls,
    selfSeconds,
    totalSeconds,
    realSeconds,
    overtime,
    selfMs: selfSeconds * 1000,
    totalMs: totalSeconds * 1000,
    usPerCall: calls > 0 ? (selfSeconds * 1e6) / calls : 0,
    totalUsPerCall: calls > 0 ? (totalSeconds * 1e6) / calls : 0,
    calleeShare: totalSeconds > 0 ? Math.max(0, (totalSeconds - selfSeconds) / totalSeconds) : 0,
    overtimeRatio: calls > 0 ? overtime / calls : 0,
  };
}

function sortComparator(sortBy) {
  switch (sortBy) {
    case 'total':
      return (a, b) => (b.totalSeconds - a.totalSeconds) || (b.selfSeconds - a.selfSeconds) || (b.calls - a.calls) || (a.proc ?? a.type).localeCompare(b.proc ?? b.type);
    case 'self':
      return (a, b) => (b.selfSeconds - a.selfSeconds) || (b.totalSeconds - a.totalSeconds) || (b.calls - a.calls) || (a.proc ?? a.type).localeCompare(b.proc ?? b.type);
    case 'calls':
      return (a, b) => (b.calls - a.calls) || (b.totalSeconds - a.totalSeconds) || (a.proc ?? a.type).localeCompare(b.proc ?? b.type);
    case 'us_per_call':
      return (a, b) => (b.usPerCall - a.usPerCall) || (b.selfSeconds - a.selfSeconds) || (a.proc ?? a.type).localeCompare(b.proc ?? b.type);
    case 'overtime':
      return (a, b) => (b.overtime - a.overtime) || (b.overtimeRatio - a.overtimeRatio) || (b.totalSeconds - a.totalSeconds) || (a.proc ?? a.type).localeCompare(b.proc ?? b.type);
    default:
      throw new Error(`Invalid sortBy "${sortBy}" (expected one of: ${PROFILE_SORT_FIELDS.join(', ')})`);
  }
}

/**
 * Analyze BYOND proc profile rows (and optional `sendmaps` rows).
 */
export function analyzeProfile(rows, { top = 25, sortBy = 'total', groupByType = false, sendmapsRows = null } = {}) {
  assertLimit(top, 'top', { min: 0, max: DEFAULT_MAX_ROWS });
  if (!PROFILE_SORT_FIELDS.includes(sortBy)) {
    throw new Error(`Invalid sortBy "${sortBy}" (expected one of: ${PROFILE_SORT_FIELDS.join(', ')})`);
  }
  const parsed = parseProfileRows(rows);

  // Merge duplicate proc entries if any exist in synthetic or concatenated logs.
  const merged = new Map();
  let totalCalls = 0;
  let totalSelfSeconds = 0;
  let totalSecondsSum = 0;
  let totalRealSeconds = 0;
  let totalOvertime = 0;

  for (const r of parsed) {
    totalCalls += r.calls;
    totalSelfSeconds += r.self;
    totalSecondsSum += r.total;
    totalRealSeconds += r.real;
    totalOvertime += r.over;
    const prev = merged.get(r.name);
    if (prev) {
      prev.calls += r.calls;
      prev.selfSeconds += r.self;
      prev.totalSeconds += r.total;
      prev.realSeconds += r.real;
      prev.overtime += r.over;
    } else {
      merged.set(r.name, {
        proc: r.name,
        calls: r.calls,
        selfSeconds: r.self,
        totalSeconds: r.total,
        realSeconds: r.real,
        overtime: r.over,
      });
    }
  }

  const cmp = sortComparator(sortBy);
  const allProcs = [...merged.values()].map(buildProcMetrics);
  allProcs.sort(cmp);

  let groups = null;
  if (groupByType) {
    const byType = new Map();
    for (const p of allProcs) {
      const type = ownerTypeOf(p.proc);
      let g = byType.get(type);
      if (!g) {
        g = { type, procCount: 0, calls: 0, selfSeconds: 0, totalSeconds: 0, realSeconds: 0, overtime: 0 };
        byType.set(type, g);
      }
      g.procCount += 1;
      g.calls += p.calls;
      g.selfSeconds += p.selfSeconds;
      g.totalSeconds += p.totalSeconds;
      g.realSeconds += p.realSeconds;
      g.overtime += p.overtime;
    }
    const groupList = [...byType.values()].map(g => ({
      type: g.type,
      procCount: g.procCount,
      ...buildProcMetrics({ ...g, proc: g.type }),
      proc: undefined,
    }));
    for (const g of groupList) delete g.proc;
    groupList.sort(cmp);
    groups = groupList.slice(0, top);
  }

  const sendmaps = sendmapsRows !== null && sendmapsRows !== undefined
    ? analyzeSendmapsProfile(sendmapsRows, { top })
    : null;

  return {
    sortBy,
    top,
    groupByType: !!groupByType,
    totals: {
      procCount: allProcs.length,
      calls: totalCalls,
      selfSeconds: totalSelfSeconds,
      selfMs: totalSelfSeconds * 1000,
      totalSeconds: totalSecondsSum,
      totalMs: totalSecondsSum * 1000,
      realSeconds: totalRealSeconds,
      overtime: totalOvertime,
    },
    procs: allProcs.slice(0, top),
    groups,
    sendmaps,
  };
}

/**
 * Compare before/after proc profiles aligned by proc name.
 * Returns `totals`, `regressions` (deltaTotalSeconds > 0, largest first), and
 * `improvements` (deltaTotalSeconds < 0, largest savings first).
 */
export function diffProfiles(beforeRows, afterRows, { top = 25 } = {}) {
  assertLimit(top, 'top', { min: 0, max: DEFAULT_MAX_ROWS });
  const beforeParsed = parseProfileRows(beforeRows);
  const afterParsed = parseProfileRows(afterRows);

  const index = rows => {
    const map = new Map();
    let selfSum = 0;
    let totalSum = 0;
    let callsSum = 0;
    for (const r of rows) {
      selfSum += r.self;
      totalSum += r.total;
      callsSum += r.calls;
      const cur = map.get(r.name);
      if (cur) {
        cur.calls += r.calls;
        cur.self += r.self;
        cur.total += r.total;
        cur.real += r.real;
        cur.over += r.over;
      } else {
        map.set(r.name, { ...r });
      }
    }
    return { map, selfSum, totalSum, callsSum };
  };

  const b = index(beforeParsed);
  const a = index(afterParsed);
  const names = new Set([...b.map.keys(), ...a.map.keys()]);

  const diffs = [];
  for (const proc of names) {
    const prev = b.map.get(proc) ?? { calls: 0, self: 0, total: 0, real: 0, over: 0 };
    const next = a.map.get(proc) ?? { calls: 0, self: 0, total: 0, real: 0, over: 0 };
    const beforeUsPerCall = prev.calls > 0 ? (prev.self * 1e6) / prev.calls : 0;
    const afterUsPerCall = next.calls > 0 ? (next.self * 1e6) / next.calls : 0;
    let speedupFactor = null;
    if (beforeUsPerCall > 0 && afterUsPerCall > 0) {
      speedupFactor = beforeUsPerCall / afterUsPerCall;
    } else if (prev.total > 0 && next.total > 0) {
      speedupFactor = prev.total / next.total;
    }
    diffs.push({
      proc,
      status: !b.map.has(proc) ? 'added' : !a.map.has(proc) ? 'removed' : 'matched',
      beforeCalls: prev.calls,
      afterCalls: next.calls,
      deltaCalls: next.calls - prev.calls,
      beforeSelfSeconds: prev.self,
      afterSelfSeconds: next.self,
      deltaSelfSeconds: next.self - prev.self,
      beforeTotalSeconds: prev.total,
      afterTotalSeconds: next.total,
      deltaTotalSeconds: next.total - prev.total,
      beforeUsPerCall,
      afterUsPerCall,
      speedupFactor,
    });
  }

  const regressions = diffs
    .filter(d => d.deltaTotalSeconds > 0)
    .sort((x, y) => (y.deltaTotalSeconds - x.deltaTotalSeconds) || (y.deltaSelfSeconds - x.deltaSelfSeconds) || x.proc.localeCompare(y.proc))
    .slice(0, top);

  const improvements = diffs
    .filter(d => d.deltaTotalSeconds < 0)
    .sort((x, y) => (x.deltaTotalSeconds - y.deltaTotalSeconds) || (x.deltaSelfSeconds - y.deltaSelfSeconds) || x.proc.localeCompare(y.proc))
    .slice(0, top);

  const deltaTotalSeconds = a.totalSum - b.totalSum;
  const deltaSelfSeconds = a.selfSum - b.selfSum;
  const percentChange = b.totalSum > 0
    ? (deltaTotalSeconds / b.totalSum) * 100
    : (a.totalSum === 0 ? 0 : null);
  const selfPercentChange = b.selfSum > 0
    ? (deltaSelfSeconds / b.selfSum) * 100
    : (a.selfSum === 0 ? 0 : null);

  return {
    top,
    totals: {
      beforeProcCount: b.map.size,
      afterProcCount: a.map.size,
      beforeCalls: b.callsSum,
      afterCalls: a.callsSum,
      beforeSelfSeconds: b.selfSum,
      afterSelfSeconds: a.selfSum,
      deltaSelfSeconds,
      selfPercentChange,
      beforeTotalSeconds: b.totalSum,
      afterTotalSeconds: a.totalSum,
      deltaTotalSeconds,
      percentChange,
      speedupFactor: b.totalSum > 0 && a.totalSum > 0 ? b.totalSum / a.totalSum : null,
    },
    regressions,
    improvements,
  };
}

const HTML_ESCAPE = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => HTML_ESCAPE[ch]);
}

function fmtNum(v, digits = 3) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : '-';
}

function fmtInt(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v).toLocaleString('en-US') : '-';
}

function fmtPct(v) {
  return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '-';
}

function fmtSignedPct(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
}

/**
 * Render a self-contained static HTML report with zero external network assets
 * and strict HTML escaping for all untrusted proc/type/sendmaps strings.
 */
export function renderProfileHtml(report, { title = 'BYOND Profile Report' } = {}) {
  const safeTitle = escapeHtml(title);
  const analysis = report?.analysis ?? (report?.procs ? report : null);
  const diff = report?.diff ?? (report?.regressions || report?.improvements ? report : null);

  const summaryCards = [];
  if (analysis?.totals) {
    const t = analysis.totals;
    summaryCards.push(
      `<div class="card"><div class="label">Procs</div><div class="val">${fmtInt(t.procCount)}</div></div>`,
      `<div class="card"><div class="label">Total Calls</div><div class="val">${fmtInt(t.calls)}</div></div>`,
      `<div class="card"><div class="label">Self Time</div><div class="val">${fmtNum(t.selfMs, 2)} ms</div></div>`,
      `<div class="card"><div class="label">Total Time</div><div class="val">${fmtNum(t.totalMs, 2)} ms</div></div>`,
      `<div class="card"><div class="label">Overtime</div><div class="val">${fmtInt(t.overtime)}</div></div>`,
    );
  }
  if (diff?.totals) {
    const dt = diff.totals;
    summaryCards.push(
      `<div class="card"><div class="label">Diff Total Delta</div><div class="val">${dt.deltaTotalSeconds >= 0 ? '+' : ''}${fmtNum(dt.deltaTotalSeconds * 1000, 2)} ms (${escapeHtml(fmtSignedPct(dt.percentChange))})</div></div>`,
      `<div class="card"><div class="label">Diff Speedup</div><div class="val">${dt.speedupFactor ? `${fmtNum(dt.speedupFactor, 2)}x` : '-'}</div></div>`,
    );
  }

  const procRowsHtml = (analysis?.procs ?? []).map(p => `<tr>
<td class="mono">${escapeHtml(p.proc)}</td>
<td class="num" data-v="${p.calls}">${fmtInt(p.calls)}</td>
<td class="num" data-v="${p.selfMs}">${fmtNum(p.selfMs, 3)}</td>
<td class="num" data-v="${p.totalMs}">${fmtNum(p.totalMs, 3)}</td>
<td class="num" data-v="${p.usPerCall}">${fmtNum(p.usPerCall, 2)}</td>
<td class="num" data-v="${p.totalUsPerCall}">${fmtNum(p.totalUsPerCall, 2)}</td>
<td class="num" data-v="${p.calleeShare}">${fmtPct(p.calleeShare)}</td>
<td class="num" data-v="${p.overtimeRatio}">${fmtNum(p.overtimeRatio, 3)}</td>
</tr>`).join('\n');

  const groupSection = analysis?.groups?.length ? `
<section>
  <h2>Grouped by Owner Type</h2>
  <table class="sortable">
    <thead><tr><th>Type</th><th>Procs</th><th>Calls</th><th>Self (ms)</th><th>Total (ms)</th><th>us/call</th><th>Overtime</th></tr></thead>
    <tbody>
      ${analysis.groups.map(g => `<tr>
        <td class="mono">${escapeHtml(g.type)}</td>
        <td class="num" data-v="${g.procCount}">${fmtInt(g.procCount)}</td>
        <td class="num" data-v="${g.calls}">${fmtInt(g.calls)}</td>
        <td class="num" data-v="${g.selfMs}">${fmtNum(g.selfMs, 3)}</td>
        <td class="num" data-v="${g.totalMs}">${fmtNum(g.totalMs, 3)}</td>
        <td class="num" data-v="${g.usPerCall}">${fmtNum(g.usPerCall, 2)}</td>
        <td class="num" data-v="${g.overtime}">${fmtInt(g.overtime)}</td>
      </tr>`).join('\n')}
    </tbody>
  </table>
</section>` : '';

  const sendmapsSection = analysis?.sendmaps ? `
<section>
  <h2>Sendmaps Profile</h2>
  <p class="meta">Entries: ${fmtInt(analysis.sendmaps.entryCount)} | Total Calls: ${fmtInt(analysis.sendmaps.totalCalls)} | Units: ${analysis.sendmaps.totalsByUnit.map(u => `${escapeHtml(u.unit ?? 'unitless')}: ${fmtNum(u.totalValue, 3)} (${fmtInt(u.entries)} entries)`).join(', ') || 'none'}</p>
  ${analysis.sendmaps.entries.length ? `<table class="sortable">
    <thead><tr><th>Name</th><th>Unit</th><th>Calls</th><th>Value</th><th>Value/Call</th></tr></thead>
    <tbody>
      ${analysis.sendmaps.entries.map(e => `<tr>
        <td class="mono">${escapeHtml(e.name)}</td>
        <td>${escapeHtml(e.unit ?? '-')}</td>
        <td class="num" data-v="${e.calls}">${fmtInt(e.calls)}</td>
        <td class="num" data-v="${e.value}">${fmtNum(e.value, 4)}</td>
        <td class="num" data-v="${e.valuePerCall}">${fmtNum(e.valuePerCall, 4)}</td>
      </tr>`).join('\n')}
    </tbody>
  </table>` : '<p class="meta">No sendmaps entries recorded.</p>'}
</section>` : '';

  const renderDiffTable = (heading, rows) => `
<section>
  <h2>${escapeHtml(heading)}</h2>
  ${rows.length ? `<table class="sortable">
    <thead><tr><th>Proc</th><th>Before Calls</th><th>After Calls</th><th>Delta Self (ms)</th><th>Delta Total (ms)</th><th>Before us/call</th><th>After us/call</th><th>Speedup</th></tr></thead>
    <tbody>
      ${rows.map(d => `<tr>
        <td class="mono">${escapeHtml(d.proc)}</td>
        <td class="num" data-v="${d.beforeCalls}">${fmtInt(d.beforeCalls)}</td>
        <td class="num" data-v="${d.afterCalls}">${fmtInt(d.afterCalls)}</td>
        <td class="num" data-v="${d.deltaSelfSeconds * 1000}">${d.deltaSelfSeconds >= 0 ? '+' : ''}${fmtNum(d.deltaSelfSeconds * 1000, 3)}</td>
        <td class="num" data-v="${d.deltaTotalSeconds * 1000}">${d.deltaTotalSeconds >= 0 ? '+' : ''}${fmtNum(d.deltaTotalSeconds * 1000, 3)}</td>
        <td class="num" data-v="${d.beforeUsPerCall}">${fmtNum(d.beforeUsPerCall, 2)}</td>
        <td class="num" data-v="${d.afterUsPerCall}">${fmtNum(d.afterUsPerCall, 2)}</td>
        <td class="num" data-v="${d.speedupFactor ?? 0}">${d.speedupFactor ? `${fmtNum(d.speedupFactor, 2)}x` : '-'}</td>
      </tr>`).join('\n')}
    </tbody>
  </table>` : '<p class="meta">None.</p>'}
</section>`;

  const diffSection = diff ? `${renderDiffTable('Regressions (Delta Total > 0)', diff.regressions ?? [])}${renderDiffTable('Improvements (Delta Total < 0)', diff.improvements ?? [])}` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>
  :root { color-scheme: dark light; --bg: #0f1419; --fg: #e6edf3; --card: #161b22; --border: #30363d; --muted: #8b949e; --accent: #58a6ff; }
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 24px; background: var(--bg); color: var(--fg); line-height: 1.45; }
  h1, h2 { margin: 0 0 12px; font-weight: 600; }
  h2 { margin-top: 28px; font-size: 1.15rem; }
  .cards { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0 24px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 10px 14px; min-width: 140px; }
  .card .label { font-size: 0.78rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .card .val { font-size: 1.15rem; font-weight: 600; margin-top: 2px; }
  .meta { color: var(--muted); font-size: 0.9rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; background: var(--card); border: 1px solid var(--border); font-size: 0.88rem; }
  th, td { padding: 7px 10px; border-bottom: 1px solid var(--border); text-align: left; }
  th { cursor: pointer; user-select: none; color: var(--accent); position: sticky; top: 0; background: var(--card); }
  th:hover { text-decoration: underline; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
</style>
</head>
<body>
<h1>${safeTitle}</h1>
<div class="cards">${summaryCards.join('')}</div>
${analysis ? `<section>
  <h2>Proc Profile (Sorted by ${escapeHtml(analysis.sortBy ?? 'total')})</h2>
  <table class="sortable">
    <thead><tr><th>Proc</th><th>Calls</th><th>Self (ms)</th><th>Total (ms)</th><th>Self us/call</th><th>Total us/call</th><th>Callee Share</th><th>Overtime/Call</th></tr></thead>
    <tbody>
      ${procRowsHtml}
    </tbody>
  </table>
</section>` : ''}
${groupSection}
${sendmapsSection}
${diffSection}
<script>
for (const th of document.querySelectorAll('table.sortable th')) {
  th.addEventListener('click', () => {
    const table = th.closest('table');
    const tbody = table.tBodies[0];
    const idx = Array.from(th.parentNode.children).indexOf(th);
    const asc = th.dataset.dir !== 'asc';
    th.dataset.dir = asc ? 'asc' : 'desc';
    const rows = Array.from(tbody.rows);
    rows.sort((a, b) => {
      const ca = a.cells[idx], cb = b.cells[idx];
      const va = ca.dataset.v !== undefined ? Number(ca.dataset.v) : ca.textContent;
      const vb = cb.dataset.v !== undefined ? Number(cb.dataset.v) : cb.textContent;
      if (typeof va === 'number' && typeof vb === 'number') return asc ? va - vb : vb - va;
      return asc ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
    });
    for (const r of rows) tbody.appendChild(r);
  });
}
</script>
</body>
</html>
`;
}
