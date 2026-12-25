/**
 * Pure core for Rigmesh job manifest validation, allowlisted argv building,
 * RM01 binary framing, and error/descriptor sanitization.
 *
 * Matches Valgorithms/rigmesh-jobs (`rigmesh.jobs.manifest.v1`) and
 * Valgorithms/rigmesh-client-php (`RM01` wire format and `rigmesh.ipc.v1`).
 * Contains no filesystem, network, process, or UI access.
 */

export const MANIFEST_SCHEMA = 'rigmesh.jobs.manifest.v1';
export const MAX_MANIFEST_BYTES = 262_144;
export const IPC_SCHEMA = 'rigmesh.ipc.v1';
export const LOOPBACK_HOST = '127.0.0.1';
export const RM01_MAGIC = 'RM01';
export const RM01_PREFIX_BYTES = 12;
export const DEFAULT_MAX_HEADER_BYTES = 262_144;
export const DEFAULT_MAX_PAYLOAD_BYTES = 16_777_216;
export const REDACTED = '[REDACTED]';
export const TERMINAL_JOB_STATES = Object.freeze(['succeeded', 'failed', 'canceled', 'timed_out']);

const WORKLOAD_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const FLAG_RE = /^--?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PARAM_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TOKEN_RE = /^[a-fA-F0-9]{64}$/;
const IPV4_RE = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
const ALLOWED_PARAM_TYPES = new Set(['string', 'int', 'bool']);

/**
 * Compile a PHP PCRE delimited regex (e.g. `/^[a-z]+$/D`) to a JavaScript RegExp.
 * Supports `D` (already JS default when `m` is unset), `i`, `m`, `s`, and `u`.
 */
export function compilePcrePattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length < 2 || pattern[0] !== '/') {
    throw new Error(`Invalid regex pattern: '${String(pattern)}'.`);
  }
  const end = pattern.lastIndexOf('/');
  if (end <= 0) throw new Error(`Invalid regex pattern: '${pattern}'.`);
  const body = pattern.slice(1, end);
  const rawFlags = pattern.slice(end + 1);
  let jsFlags = '';
  for (const ch of rawFlags) {
    if (ch === 'D') continue;
    if ('imsu'.includes(ch)) { if (!jsFlags.includes(ch)) jsFlags += ch; continue; }
    throw new Error(`Unsupported regex flag '${ch}' in pattern: '${pattern}'.`);
  }
  try {
    return new RegExp(body, jsFlags);
  } catch (err) {
    throw new Error(`Invalid regex pattern '${pattern}': ${err.message}`);
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeValue(key, value, allowNegativeInt) {
  if (value.includes('\0') || value.includes('\r') || value.includes('\n')) {
    throw new Error(`Parameter '${key}' contains forbidden control characters.`);
  }
  if (value.includes('..')) {
    throw new Error(`Parameter '${key}' must not contain path traversal ('..').`);
  }
  if (!allowNegativeInt && value.startsWith('-')) {
    throw new Error(`Parameter '${key}' must not start with '-'.`);
  }
}

/**
 * Validate a single CommandSpec entry matching rigmesh-jobs `CommandSpec::fromArray`.
 * Returns a frozen descriptor object with `workloadId`, `argv`, `cwd`, `allowedParams`,
 * `strictParams`, `maxTimeoutSeconds`, `envOverrides`, and `artifactManifestKey`.
 */
export function validateCommandSpec(entry) {
  if (!isPlainObject(entry)) {
    throw new Error('Each workload entry must be a JSON object.');
  }
  const workloadId = entry.workload_id;
  if (typeof workloadId !== 'string' || !WORKLOAD_ID_RE.test(workloadId)) {
    throw new Error(`Invalid workload_id: '${String(workloadId)}'.`);
  }
  if (!Array.isArray(entry.argv) || entry.argv.length === 0) {
    throw new Error(`CommandSpec '${workloadId}' argv must be a non-empty array.`);
  }
  const argv = entry.argv.map(arg => {
    if (typeof arg !== 'string' || arg === '' || arg.includes('\0')) {
      throw new Error(`CommandSpec '${workloadId}' argv entries must be non-empty strings without NUL bytes.`);
    }
    return arg;
  });

  let cwd = null;
  if (entry.cwd !== undefined && entry.cwd !== null && entry.cwd !== '') {
    if (typeof entry.cwd !== 'string' || entry.cwd.includes('\0')) {
      throw new Error(`CommandSpec '${workloadId}' cwd must be null or a non-empty path without NUL bytes.`);
    }
    cwd = entry.cwd;
  }

  const maxTimeoutSeconds = entry.max_timeout_seconds === undefined ? 300 : entry.max_timeout_seconds;
  if (!Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds < 1 || maxTimeoutSeconds > 86_400) {
    throw new Error(`CommandSpec '${workloadId}' max_timeout_seconds must be an integer between 1 and 86400.`);
  }

  const strictParams = entry.strict_params === undefined ? true : Boolean(entry.strict_params);

  const rawParams = entry.allowed_params === undefined ? {} : entry.allowed_params;
  if (!isPlainObject(rawParams)) {
    throw new Error(`CommandSpec '${workloadId}' allowed_params must be an object.`);
  }
  const allowedParams = Object.create(null);
  for (const [key, rule] of Object.entries(rawParams)) {
    if (!PARAM_KEY_RE.test(key)) {
      throw new Error(`Invalid allowed_params key: '${key}'.`);
    }
    if (!isPlainObject(rule) || typeof rule.flag !== 'string' || !FLAG_RE.test(rule.flag)) {
      throw new Error(`Invalid flag for param '${key}'.`);
    }
    const type = rule.type === undefined ? 'string' : rule.type;
    if (!ALLOWED_PARAM_TYPES.has(type)) {
      throw new Error(`Unsupported type for param '${key}'.`);
    }
    let pattern = undefined;
    if (rule.pattern !== undefined) {
      compilePcrePattern(rule.pattern);
      pattern = rule.pattern;
    }
    let enumValues = undefined;
    if (rule.enum !== undefined) {
      if (!Array.isArray(rule.enum) || rule.enum.some(v => typeof v !== 'string')) {
        throw new Error(`enum for param '${key}' must be an array of strings.`);
      }
      enumValues = Object.freeze([...rule.enum]);
    }
    allowedParams[key] = Object.freeze({
      flag: rule.flag,
      type,
      required: rule.required === true,
      ...(pattern !== undefined ? { pattern } : {}),
      ...(enumValues !== undefined ? { enum: enumValues } : {}),
    });
  }

  const rawEnv = entry.env_overrides === undefined ? {} : entry.env_overrides;
  if (!isPlainObject(rawEnv)) {
    throw new Error(`CommandSpec '${workloadId}' env_overrides must be an object.`);
  }
  const envOverrides = Object.create(null);
  for (const [k, v] of Object.entries(rawEnv)) {
    if (k === '' || k.includes('\0') || k.includes('=') || typeof v !== 'string' || v.includes('\0')) {
      throw new Error(`Invalid env_overrides entry for workload '${workloadId}'.`);
    }
    envOverrides[k] = v;
  }

  let artifactManifestKey = null;
  if (entry.artifact_manifest_key !== undefined && entry.artifact_manifest_key !== null && entry.artifact_manifest_key !== '') {
    if (typeof entry.artifact_manifest_key !== 'string') {
      throw new Error(`Invalid artifact_manifest_key for workload '${workloadId}'.`);
    }
    artifactManifestKey = entry.artifact_manifest_key;
  }

  return Object.freeze({
    workloadId,
    argv: Object.freeze(argv),
    cwd,
    allowedParams: Object.freeze(allowedParams),
    strictParams,
    maxTimeoutSeconds,
    envOverrides: Object.freeze(envOverrides),
    artifactManifestKey,
  });
}

/**
 * Validate a `rigmesh.jobs.manifest.v1` JSON object.
 * Returns a frozen object `{ schema, workloads }` where `workloads` is keyed by `workload_id`.
 */
export function validateManifest(data) {
  if (!isPlainObject(data)) {
    throw new Error('Job manifest root must be a JSON object.');
  }
  if (data.schema !== MANIFEST_SCHEMA) {
    throw new Error(`Unsupported job manifest schema; expected ${MANIFEST_SCHEMA}.`);
  }
  if (!Array.isArray(data.workloads)) {
    throw new Error('Job manifest must contain a workloads array.');
  }
  const workloads = Object.create(null);
  for (const entry of data.workloads) {
    const spec = validateCommandSpec(entry);
    if (Object.hasOwn(workloads, spec.workloadId)) {
      throw new Error(`Duplicate workload_id in manifest: '${spec.workloadId}'.`);
    }
    workloads[spec.workloadId] = spec;
  }
  return Object.freeze({ schema: MANIFEST_SCHEMA, workloads: Object.freeze(workloads) });
}

/**
 * Build the validated argv array for an allowlisted CommandSpec and caller params.
 * Mirrors `Valgorithms\Rigmesh\Jobs\CommandSpec::buildArgv()`.
 */
export function buildWorkloadArgv(spec, params = {}) {
  if (!isPlainObject(params)) {
    throw new Error(`Parameters for workload '${spec.workloadId}' must be an object.`);
  }
  if (spec.strictParams) {
    for (const key of Object.keys(params)) {
      if (!Object.hasOwn(spec.allowedParams, key)) {
        throw new Error(`Disallowed parameter '${key}' for workload '${spec.workloadId}'.`);
      }
    }
  }

  const result = [...spec.argv];
  for (const [key, rule] of Object.entries(spec.allowedParams)) {
    const present = Object.hasOwn(params, key) && params[key] !== undefined && params[key] !== null;
    if (!present) {
      if (rule.required) {
        throw new Error(`Missing required parameter '${key}' for workload '${spec.workloadId}'.`);
      }
      continue;
    }

    const value = params[key];
    if (rule.type === 'bool') {
      if (typeof value !== 'boolean') {
        throw new Error(`Parameter '${key}' must be a boolean.`);
      }
      if (value) result.push(rule.flag);
      continue;
    }

    let stringVal;
    if (rule.type === 'int') {
      if (!Number.isInteger(value)) {
        throw new Error(`Parameter '${key}' must be an integer.`);
      }
      stringVal = String(value);
    } else {
      if (typeof value !== 'string') {
        throw new Error(`Parameter '${key}' must be a string.`);
      }
      stringVal = value;
    }

    assertSafeValue(key, stringVal, rule.type === 'int');

    if (rule.enum && !rule.enum.includes(stringVal)) {
      throw new Error(`Parameter '${key}' value is not in the allowlisted enum.`);
    }
    if (rule.pattern) {
      const regex = compilePcrePattern(rule.pattern);
      if (!regex.test(stringVal)) {
        throw new Error(`Parameter '${key}' failed allowlist pattern validation.`);
      }
    }

    result.push(rule.flag, stringVal);
  }
  return result;
}

/**
 * Return a sanitized summary of a CommandSpec suitable for logs or reports.
 */
export function sanitizeWorkloadDescriptor(spec) {
  const exe = spec.argv[0].split(/[\\/]/).pop();
  return {
    workload_id: spec.workloadId,
    argv_count: spec.argv.length,
    executable: exe,
    cwd: spec.cwd !== null ? REDACTED : null,
    allowed_params: Object.keys(spec.allowedParams),
    strict_params: spec.strictParams,
    max_timeout_seconds: spec.maxTimeoutSeconds,
    env_override_keys: Object.keys(spec.envOverrides),
    artifact_manifest_key: spec.artifactManifestKey,
  };
}

/**
 * Validate a `rigmesh.ipc.v1` discovery descriptor and token text.
 */
export function validateIpcDescriptor(info, rawToken) {
  if (!isPlainObject(info)) throw new Error('ipc.json must contain a JSON object.');
  if (info.schema !== IPC_SCHEMA) throw new Error('Unsupported ipc.json schema.');
  if (info.host !== LOOPBACK_HOST) throw new Error('Refusing non-loopback IPC host in ipc.json.');
  if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535) {
    throw new Error('Invalid IPC port in ipc.json.');
  }
  if (!Number.isInteger(info.pid) || info.pid <= 0) {
    throw new Error('Invalid IPC pid in ipc.json.');
  }
  const tokenFile = info.token_file === undefined ? 'ipc-token' : info.token_file;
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
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!TOKEN_RE.test(token)) {
    throw new Error('IPC token file must contain a 64-character hex token.');
  }
  return Object.freeze({
    host: info.host,
    port: info.port,
    pid: info.pid,
    token,
    tokenFile,
    phpVersion: typeof info.php_version === 'string' ? info.php_version : '',
    startedUnix: Number.isInteger(info.started_unix) ? info.started_unix : 0,
  });
}

/**
 * Redact exact secret tokens and non-loopback IPv4 addresses while preserving 127.0.0.1.
 */
export function redactSecrets(text, extraSecrets = []) {
  let out = String(text ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret !== '') {
      out = out.split(secret).join(REDACTED);
    }
  }
  return out.replace(IPV4_RE, (match, a, b, c, d) => {
    const octets = [Number(a), Number(b), Number(c), Number(d)];
    if (octets.some(n => n > 255)) return match;
    if (octets[0] === 127 && octets[1] === 0 && octets[2] === 0 && octets[3] === 1) return match;
    return REDACTED;
  });
}

/**
 * Encode one binary RM01 frame: "RM01" + uint32BE headerLen + uint32BE payloadLen + JSON + payload.
 */
export function encodeRm01Frame(header, payload = new Uint8Array(0), limits = {}) {
  const maxHeaderBytes = limits.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES;
  const maxPayloadBytes = limits.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  if (!isPlainObject(header)) throw new Error('RM01 header must be a JSON object.');
  if (!Number.isInteger(maxHeaderBytes) || maxHeaderBytes <= 0 || maxHeaderBytes > DEFAULT_MAX_HEADER_BYTES) {
    throw new Error(`maxHeaderBytes must be between 1 and ${DEFAULT_MAX_HEADER_BYTES}.`);
  }
  if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < 0 || maxPayloadBytes > DEFAULT_MAX_PAYLOAD_BYTES) {
    throw new Error(`maxPayloadBytes must be between 0 and ${DEFAULT_MAX_PAYLOAD_BYTES}.`);
  }

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(JSON.stringify(header));
  const payloadBytes = typeof payload === 'string' ? encoder.encode(payload) : new Uint8Array(payload);
  if (headerBytes.byteLength > maxHeaderBytes) {
    throw new Error(`RM01 header exceeds maximum size (${headerBytes.byteLength} > ${maxHeaderBytes}).`);
  }
  if (payloadBytes.byteLength > maxPayloadBytes) {
    throw new Error(`RM01 payload exceeds maximum size (${payloadBytes.byteLength} > ${maxPayloadBytes}).`);
  }

  const out = new Uint8Array(RM01_PREFIX_BYTES + headerBytes.byteLength + payloadBytes.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = 0x52; // R
  out[1] = 0x4d; // M
  out[2] = 0x30; // 0
  out[3] = 0x31; // 1
  view.setUint32(4, headerBytes.byteLength, false);
  view.setUint32(8, payloadBytes.byteLength, false);
  out.set(headerBytes, RM01_PREFIX_BYTES);
  out.set(payloadBytes, RM01_PREFIX_BYTES + headerBytes.byteLength);
  return out;
}

/**
 * Drain all complete RM01 frames from a Uint8Array buffer.
 * Returns `{ frames, rest }` where `rest` holds any trailing incomplete frame bytes.
 */
export function drainRm01Frames(buffer, limits = {}) {
  const maxHeaderBytes = limits.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES;
  const maxPayloadBytes = limits.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const frames = [];
  let offset = 0;

  while (bytes.byteLength - offset >= RM01_PREFIX_BYTES) {
    if (
      bytes[offset] !== 0x52
      || bytes[offset + 1] !== 0x4d
      || bytes[offset + 2] !== 0x30
      || bytes[offset + 3] !== 0x31
    ) {
      throw new Error('Invalid RM01 frame magic.');
    }
    const headerLen = view.getUint32(offset + 4, false);
    const payloadLen = view.getUint32(offset + 8, false);
    if (headerLen <= 0 || headerLen > maxHeaderBytes) {
      throw new Error(`Invalid RM01 header length: ${headerLen}.`);
    }
    if (payloadLen > maxPayloadBytes) {
      throw new Error(`Invalid RM01 payload length: ${payloadLen}.`);
    }
    const frameLen = RM01_PREFIX_BYTES + headerLen + payloadLen;
    if (bytes.byteLength - offset < frameLen) break;

    const headerRaw = decoder.decode(bytes.subarray(offset + RM01_PREFIX_BYTES, offset + RM01_PREFIX_BYTES + headerLen));
    let header;
    try {
      header = JSON.parse(headerRaw);
    } catch (err) {
      throw new Error(`Failed to decode RM01 header JSON: ${err.message}`);
    }
    if (!isPlainObject(header)) {
      throw new Error('RM01 header must decode to a JSON object.');
    }
    const payloadStart = offset + RM01_PREFIX_BYTES + headerLen;
    const payload = bytes.slice(payloadStart, payloadStart + payloadLen);
    frames.push({ header, payload });
    offset += frameLen;
  }

  return { frames, rest: bytes.slice(offset) };
}
