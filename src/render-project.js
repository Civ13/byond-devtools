/**
 * I/O side of the static renderer: loads a project's type tree, the map and every icon the
 * region needs (project-contained reads only), then calls the pure renderRegion.
 */
import path from 'node:path';
import { readProjectBytes, readProjectFile, loadProjectTypes } from './project.js';
import { parseTypeTree, resolveVar, collectDefines } from './typetree.js';
import { parseDmm } from './dmm.js';
import { decodeDmi } from './dmi.js';
import { encodePng } from './png.js';
import { appearanceResolver, renderRegion, renderScanBounds, MAX_ANCHOR_MARGIN } from './render.js';
import { joinResolver } from './joins.js';
import { heightResolver, parseHeights, composeDerive, paintHeightMap, HEIGHT_MODES } from './heights.js';

/**
 * Load everything needed to render maps of one project. `joins` picks the preview join rules
 * (src/joins.js) and `heights` the terrain height rules (src/heights.js): auto (from the type
 * tree), a profile name, or none.
 */
export async function loadRenderer({ root, dme, binDir, treeFile, joins = 'auto', heights = 'auto' }) {
  const project = await loadProjectTypes({ root, dme, binDir, treeFile });
  const tree = parseTypeTree(project.xml), defines = collectDefines(project.defineSources);
  await project.preload([...new Set([...project.xml.matchAll(/file="([^":]+):\d+"/g)].map(m => m[1]))]);
  const appearance = appearanceResolver(tree, project.sourceLine, defines, resolveVar);
  const joiner = joinResolver(tree, project.sourceLine, defines, resolveVar, { profile: joins });
  const heighter = heightResolver(tree, project.sourceLine, defines, resolveVar, { profile: heights });
  const size = resolveVar(tree.lookupVar('/world', 'icon_size'), project.sourceLine, defines);
  const iconSize = typeof size.value === 'number' && Number.isInteger(size.value) && size.value > 0 ? size.value : 32;
  const icons = new Map(), base = path.posix.dirname(dme.replaceAll('\\', '/'));
  async function loadIcon(file) {
    if (icons.has(file)) return;
    let found = null;
    // Resource paths resolve against the .dme folder (FILE_DIR); a project-root path is the fallback.
    for (const candidate of [...new Set([path.posix.join(base, file), file])]) {
      try { const input = await readProjectBytes(root, candidate); found = { dmi: decodeDmi(input.data, { plainPng: true }), file: candidate, sha256: input.sha256 }; break; }
      catch { /* not here, unreadable or not a DMI */ }
    }
    icons.set(file, found);
  }
  // Height files by path, re-parsed only when their bytes change.
  const heightFiles = new Map();
  /**
   * The terrain heights a parsed map uses: {file, sha256, heights} (heights.error when the game
   * would ignore the file), or null when the map names none. `file` overrides the map's own.
   */
  async function heightsFor(parsed, { file = null } = {}) {
    const named = file ?? heighter.fileFor(parsed);
    if (!named) return null;
    let input = null, found = named;
    for (const candidate of [...new Set([path.posix.join(base, named), named])]) {
      try { input = await readProjectFile(root, candidate, 16 * 1024 * 1024); found = candidate; break; } catch { /* not here */ }
    }
    if (!input) return { file: named, sha256: null, heights: { error: 'height file not found', levels: [], has: () => false, at: () => 0 } };
    const key = `${found}\u0000${parsed.world.maxX}x${parsed.world.maxY}x${parsed.world.maxZ}`, cached = heightFiles.get(key);
    if (cached?.sha256 === input.sha256) return cached;
    const out = { file: found, sha256: input.sha256, heights: parseHeights(input.text, parsed.world) };
    heightFiles.set(key, out);
    return out;
  }
  return { project, tree, defines, appearance, iconSize, icons, loadIcon, joins: { profile: joiner.profile, rules: joiner.rules }, derive: joiner.rules.length ? joiner.derive : null,
    heights: { profile: heighter.profile, resolver: heighter }, heightsFor };
}

/**
 * Render a region of a project map. Returns {png, result, provenance}. Options are those of
 * renderRegion plus `map` (project-relative) or `mapText` (which wins when both are given),
 * `heights` (hills: the game's hill shading, map: a height map, off) and `heightsFile` (a
 * project-relative height file instead of the one the map's metadata names).
 */
export async function renderMap(renderer, { root, map, mapText, heights: heightMode = 'hills', heightsFile = null, ...region }) {
  if (!HEIGHT_MODES.includes(heightMode)) throw new TypeError(`heights must be one of ${HEIGHT_MODES.join(', ')}`);
  const input = mapText !== undefined ? { text: mapText, sha256: null } : await readProjectFile(root, map);
  const parsed = parseDmm(input.text);
  const z = region.z ?? 1;
  const x1 = region.x1 ?? 1, y1 = region.y1 ?? 1, x2 = region.x2 ?? parsed.world.maxX, y2 = region.y2 ?? parsed.world.maxY;
  if (z > parsed.world.maxZ) throw new RangeError(`Map has ${parsed.world.maxZ} z-levels`);
  const tiles = (Math.max(0, x2 - x1) + 1) * (Math.max(0, y2 - y1) + 1);
  if (tiles > (region.maxTiles ?? 128 * 128)) throw new RangeError(`Region of ${tiles} tiles exceeds the ${region.maxTiles ?? 128 * 128}-tile limit`);
  // Resolve appearances (and preview joins, which read the tiles around the region too) once
  // to learn which icon files the region needs, then load them. joins: false turns joins off.
  const ground = heightMode === 'off' || !renderer.heightsFor ? null : await renderer.heightsFor(parsed, { file: heightsFile });
  const hills = ground && heightMode === 'hills' ? renderer.heights.resolver.derive(ground.heights) : null;
  const derive = composeDerive(region.joins === false ? null : renderer.derive, hills);
  const needed = new Set();
  const anchorMargin = MAX_ANCHOR_MARGIN;
  const scan = renderScanBounds(parsed, { x1, y1, x2, y2 }, anchorMargin);
  for (let y = scan.y1; y <= scan.y2; y++) for (let x = scan.x1; x <= scan.x2; x++) {
    const atoms = parsed.inspectCell(x, y, z)?.atoms ?? [];
    atoms.forEach((a, index) => {
      const ap = renderer.appearance(a); if (!(ap.icon && typeof ap.icon === 'object' && ap.icon.resource)) return;
      needed.add(ap.icon.resource);
      const kind = a.path.startsWith('/turf') ? 'turf' : a.path.startsWith('/obj') ? 'obj' : null;
      if (derive && kind) for (const o of derive({ map: parsed, x, y, z, atom: a, index, cell: atoms, kind, ap })?.overlays ?? []) { needed.add(o.icon.resource); if (o.mask?.icon?.resource) needed.add(o.mask.icon.resource); }
    });
  }
  for (const f of [...needed].sort()) await renderer.loadIcon(f);
  const { joins: _joins, ...options } = region;
  const result = renderRegion(parsed, { iconSize: renderer.iconSize, ...options, x1, y1, x2, y2, z, anchorMargin, derive, appearance: renderer.appearance, icon: f => renderer.icons.get(f)?.dmi ?? null });
  if (ground?.heights.error) result.diagnostics.push({ code: 'heights-ignored', detail: `${ground.file}: ${ground.heights.error}`, count: 1 });
  if (ground && heightMode === 'map') paintHeightMap(result, ground.heights, { x1, y2, z }, region.iconSize ?? renderer.iconSize);
  const provenance = { map: map ?? null, sha256: input.sha256, dme: renderer.project.dme, region: { x1, y1, x2, y2, z }, iconSize: region.iconSize ?? renderer.iconSize, truthLayer: result.truthLayer,
    joins: region.joins !== false && renderer.derive ? renderer.joins : { profile: 'none', rules: [] },
    heights: ground ? { mode: heightMode, profile: renderer.heights.profile, file: ground.file, sha256: ground.sha256, error: ground.heights.error ?? null, levels: ground.heights.levels ?? [] }
      : { mode: heightMode === 'off' ? 'off' : 'none', profile: renderer.heights?.profile ?? 'none' },
    icons: [...needed].sort().map(f => ({ resource: f, file: renderer.icons.get(f)?.file ?? null, sha256: renderer.icons.get(f)?.sha256 ?? null })) };
  const png = encodePng(result, { text: { Comment: `byond-devtools static render; ${result.truthLayer}; not a client screenshot` } });
  return { png, result, provenance };
}
