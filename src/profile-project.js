/**
 * Project-contained and bounded file I/O adapter for `src/profile.js`.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, stat, writeFile } from 'node:fs/promises';
import { readProjectFile } from './project.js';
import { analyzeProfile, diffProfiles, parseProfileRows, parseSendmapsRows } from './profile.js';

const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_ROWS = 200000;

export async function readProfileInputFile(file, { root, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('Profile file path must be a non-empty string');
  if (root) {
    return readProjectFile(root, file, maxBytes);
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > maxBytes) {
    throw new Error(`${file}: not a regular file or byte limit (${maxBytes}) exceeded`);
  }
  const bytes = await readFile(file);
  if (bytes.byteLength > maxBytes) {
    throw new Error(`${file}: byte limit (${maxBytes}) exceeded`);
  }
  return {
    text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    file,
  };
}

export async function loadProfileReport({
  file,
  beforeFile = null,
  sendmapsFile = null,
  root = null,
  top = 25,
  sortBy = 'total',
  groupByType = false,
  maxBytes = DEFAULT_MAX_BYTES,
  maxRows = DEFAULT_MAX_ROWS,
} = {}) {
  const mainInput = await readProfileInputFile(file, { root, maxBytes });
  const rows = parseProfileRows(mainInput.text, { maxBytes, maxRows });

  let sendmapsRows = null;
  let sendmapsSha256 = null;
  if (sendmapsFile) {
    const smInput = await readProfileInputFile(sendmapsFile, { root, maxBytes });
    sendmapsRows = parseSendmapsRows(smInput.text, { maxBytes, maxRows });
    sendmapsSha256 = smInput.sha256;
  }

  let beforeRows = null;
  let beforeSha256 = null;
  if (beforeFile) {
    const bInput = await readProfileInputFile(beforeFile, { root, maxBytes });
    beforeRows = parseProfileRows(bInput.text, { maxBytes, maxRows });
    beforeSha256 = bInput.sha256;
  }

  const analysis = analyzeProfile(rows, { top, sortBy, groupByType, sendmapsRows });
  const diff = beforeRows ? diffProfiles(beforeRows, rows, { top }) : null;

  return {
    provenance: {
      file,
      sha256: mainInput.sha256,
      beforeFile: beforeFile ?? null,
      beforeSha256,
      sendmapsFile: sendmapsFile ?? null,
      sendmapsSha256,
    },
    analysis,
    diff,
  };
}

export async function writeProfileHtml(outPath, html, { force = false } = {}) {
  if (typeof outPath !== 'string' || !/\.html?$/i.test(outPath)) {
    throw new Error('--html must name an .html or .htm file');
  }
  let exists = false;
  try {
    exists = !!(await lstat(outPath));
  } catch {
    exists = false;
  }
  if (exists && !force) {
    throw new Error(`${outPath} exists; pass --force to overwrite`);
  }
  await writeFile(outPath, html, { encoding: 'utf8', flag: force ? 'w' : 'wx' });
  return outPath;
}
