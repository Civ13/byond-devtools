/**
 * File side of map edits: base-hash precondition, dry run, and an atomic apply.
 * The map is written only with `apply: true`, through a temp file in the same folder that is
 * flushed, re-read and hashed before it replaces the original. The original is re-hashed just
 * before the swap so a concurrent change fails the edit instead of being overwritten.
 */
import { open, readFile, rename, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { readProjectBytes } from './project.js';
import { planEdit, EditError } from './edit.js';
import { planResize } from './resize.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Returns {applied, map, postcondition?, baseSha256, newSha256, changes, newKeys, reusedKeys, orphanedKeys, inverse, verified}. */
export async function editMapFile({ root, map, patch, apply = false, maxEdits, postcondition }) {
  if (!patch || typeof patch.base !== 'string' || !/^[0-9a-f]{64}$/.test(patch.base)) throw new EditError('Patch must name the map\'s current sha256 as "base"');
  const input = await readProjectBytes(root, map);
  if (input.sha256 !== patch.base) throw new EditError(`Map changed since the patch was made: base ${patch.base}, file ${input.sha256}`, { actualSha256: input.sha256 });
  const bom = input.data.subarray(0, 3).equals(BOM);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? input.data.subarray(3) : input.data);
  const plan = planEdit(text, patch, maxEdits ? { maxEdits } : undefined);
  const out = Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(plan.text, 'utf8')]);
  const newSha256 = sha256(out);
  const report = { applied: false, map: input.relative.split(path.sep).join('/'), baseSha256: input.sha256, newSha256,
    changes: plan.changes, newKeys: plan.newKeys, reusedKeys: plan.reusedKeys, orphanedKeys: plan.orphanedKeys,
    inverse: { base: newSha256, ...plan.inverse }, verified: plan.verified };
  // A postcondition (for example a spatial contract) sees the planned text; a failure blocks the write.
  if (postcondition) {
    report.postcondition = await postcondition(plan.text);
    if (apply && report.postcondition && report.postcondition.failed) throw new EditError(`Postcondition failed (${report.postcondition.failed} rule(s)); nothing was written`, { postcondition: report.postcondition });
  }
  if (!apply) return report;
  await replaceAtomically(input, out, newSha256);
  return { ...report, applied: true };
}

/** Write out over the map read as input: temp file, read-back, re-hash of the original, rename. */
async function replaceAtomically(input, out, newSha256) {
  const file = path.join(input.projectRoot, input.relative);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.devtools-${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await open(tmp, 'wx');
    try { await handle.writeFile(out); await handle.sync(); } finally { await handle.close(); }
    if (sha256(await readFile(tmp)) !== newSha256) throw new EditError('Temp file did not read back as written');
    if (sha256(await readFile(file)) !== input.sha256) throw new EditError('Map changed while the edit was being written; nothing was replaced');
    await rename(tmp, file);
  } catch (error) { await rm(tmp, { force: true }); throw error; }
  if (sha256(await readFile(file)) !== newSha256) throw new EditError('Map did not read back as written after the swap');
}

/**
 * Resize a map file (see resize.js). spec: {base?, maxX, maxY, maxZ, fill, offsetX?, offsetY?}.
 * With base, the file must still hash to it. Dry run unless apply; the write is atomic like edits.
 */
export async function resizeMapFile({ root, map, spec, apply = false }) {
  const input = await readProjectBytes(root, map);
  if (spec?.base !== undefined && spec.base !== input.sha256) throw new EditError(`Map changed since the resize was planned: base ${spec.base}, file ${input.sha256}`, { actualSha256: input.sha256 });
  const bom = input.data.subarray(0, 3).equals(BOM);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? input.data.subarray(3) : input.data);
  const plan = planResize(text, spec);
  const out = Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(plan.text, 'utf8')]);
  const newSha256 = sha256(out);
  const { text: _text, ...rest } = plan;
  const report = { applied: false, map: input.relative.split(path.sep).join('/'), baseSha256: input.sha256, newSha256, ...rest };
  if (!apply) return report;
  await replaceAtomically(input, out, newSha256);
  return { ...report, applied: true };
}

/**
 * Edits and resizes in one write, in the order given: steps are {edit: patch} or {resize: spec}.
 * Each patch's base must be the sha256 of the map as the steps before it leave it (the file's
 * own hash for the first step). Dry run unless apply; the one write is atomic like edits.
 * Returns {applied, map, baseSha256, newSha256, steps: [{kind, baseSha256, newSha256, ...report}]}.
 */
export async function stepMapFile({ root, map, steps, apply = false }) {
  if (!Array.isArray(steps) || !steps.length) throw new EditError('No steps');
  const input = await readProjectBytes(root, map);
  const bom = input.data.subarray(0, 3).equals(BOM);
  const bytesOf = text => Buffer.concat([bom ? BOM : Buffer.alloc(0), Buffer.from(text, 'utf8')]);
  let text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? input.data.subarray(3) : input.data);
  let sha = input.sha256;
  const done = [];
  for (const [i, step] of steps.entries()) {
    let plan, kind;
    if (step?.edit) {
      kind = 'edit';
      if (step.edit.base !== undefined && step.edit.base !== sha) throw new EditError(`Step ${i}: the patch was made for ${step.edit.base}, the map is ${sha} at this step`);
      if (!step.edit.edits?.length) { done.push({ kind, baseSha256: sha, newSha256: sha, changes: [] }); continue; }
      plan = planEdit(text, step.edit);
    } else if (step?.resize) {
      kind = 'resize';
      if (step.resize.base !== undefined && step.resize.base !== sha) throw new EditError(`Step ${i}: the resize was made for ${step.resize.base}, the map is ${sha} at this step`);
      plan = planResize(text, step.resize);
    } else throw new EditError(`Step ${i} is neither an edit nor a resize`);
    const { text: next, inverse: _inverse, ...rest } = plan;
    const newSha256 = sha256(bytesOf(next));
    done.push({ kind, baseSha256: sha, newSha256, ...(kind === 'edit' ? { changes: rest.changes.length, newKeys: rest.newKeys, orphanedKeys: rest.orphanedKeys } : rest) });
    text = next; sha = newSha256;
  }
  const report = { applied: false, map: input.relative.split(path.sep).join('/'), baseSha256: input.sha256, newSha256: sha, steps: done };
  if (!apply) return report;
  if (sha !== input.sha256) await replaceAtomically(input, bytesOf(text), sha);
  return { ...report, applied: true };
}
