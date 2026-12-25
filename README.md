# BYOND Devtools

A dependency-free toolkit for trustworthy BYOND map work, shared by people and agents:
inspection, a native type tree, static and in-game rendering, safe copy-on-write edits,
diffs, prefabs, generator-aware inspection, spatial contracts, an agent API/MCP server and
native compile/playtest capture, plus a VS Code map editor. Every layer says what
it was checked against (see [verification](docs/verification.md)).

## Install

- **VS Code:** install [BYOND Map Editor](https://marketplace.visualstudio.com/items?itemName=civ13.byond-devtools-vscode)
  from the Marketplace (search "BYOND Map Editor", formerly "BYOND Map Preview", in the Extensions panel), then set
  `byondDevtools.byondBin` to your BYOND `bin` folder. The `.vsix` is also attached to each
  [GitHub release](https://github.com/Civ13/byond-devtools/releases).
- **CLI:** clone this repository and run `node src/cli.js` with Node.js 22+. There is
  nothing to install.

Current release: [v0.4.0](https://github.com/Civ13/byond-devtools/releases/tag/v0.4.0): the VS Code editor compares a map
with a git revision (changed tiles outlined, Next change) and opens a tile's definition in the text;
the MCP server gains `dump_render` (live views such as Civ13's `character_view`, with screen
objects, snapshots over time and a list of clickable atoms that draw nothing), `icon_diff`,
resources and prompts, and the CLI gains `icon-diff` for sprite review. v0.3.0 added kind toggles, type
highlighting, animated states, icon renders, animated PNGs, image comparison and in-game renders
(see [Agent API (MCP)](#agent-api-mcp)).

v0.5.0 added [map resize](#resize-a-map) in the CLI (`resize`), MCP (`map_resize`) and VS Code
(**BYOND: Resize map**). v0.5.1 widens the dictionary keys when resize needs a key on a full map,
and is published to Open VSX too; v0.5.2 edits (CLI, MCP and the map editor) widen the keys on a full map
as well. Next, v0.6.0 (on `main`, not yet tagged): maps with a height file (Civ13 hills) show their
elevation, as the game's slope shading or a height map, in renders and the map editor (`--heights`).

## Core parser

- Dependency-free ECMAScript modules on Node.js 22+.
- Bounded DMM/TGM syntax parsing: dictionary, ordered atom stacks, opaque variable
  override text, one-based coordinates, multiple/offset blocks, multiple z levels.
- Source-preserving inspection: original input text is retained; no serialization,
  normalization, evaluation, mutation, network access or game process control.
- JSON summaries, exact-cell inspection and paginated type/subtype search.
- Snapshot objects/arrays are frozen, and internal lookup maps are private.
- Project-relative, realpath-contained UTF-8 file reads, SHA-256 provenance, and a
  deliberately lexical DME include inventory.
- Synthetic tests, a TGM fixture, and a CI corpus job over every Civ13 map. No game
  assets are vendored.

## Quick start

No npm install is necessary. Run:

```sh
npm test
npm run check
node src/cli.js summary --root . --map fixtures/tiny.dmm
node src/cli.js cell --root . --map fixtures/tiny.dmm --x 1 --y 2 --z 1
node src/cli.js find --root . --map fixtures/tiny.dmm --type /obj --subtypes --limit 10
```

For an existing Civ13 checkout (paths with spaces must be quoted):

```sh
node src/cli.js summary --root /path/to/Civ13 --map maps/nomads/nomads_gaia.dmm --dme civ13.dme
node src/cli.js project --root /path/to/Civ13 --dme civ13.dme
```

The same commands work on Windows with the checkout's Windows path. CI runs the
tests on Ubuntu and Windows with Node 22 and 24, and parses every map in a
shallow Civ13 checkout on both (`npm run corpus -- --root PATH`). Output is JSON; errors use stderr and
exit status 1. Only `edit --apply` writes a map (see below).

## What this does NOT prove

Passing the parser is not full-game compilation or playability validation. Overrides
remain raw DM expressions, never evaluated. No inheritance, active conditional
includes, lighting, smoothing, runtime overlays, pathfinding, runtime state or
persistent saves are resolved by the parser; the static preview shows authored source plus type defaults (with read-only preview joins, below), and the `ingame` render (below) is the view after runtime changes and lighting. The `--dme` option binds the file hash but does not
resolve its type environment. Unknown paths are retained, not silently removed.

Sparse/offset blocks are placed the way BYOND 516 places them (header y counts down
from the map top, see [architecture](docs/architecture.md)); missing cells are holes
that BYOND fills with `/turf` in `/area`. Source spans use JavaScript UTF-16 code-unit offsets, **not byte offsets**.
Files must be valid UTF-8. CLI hashes describe exact disk bytes; parser `source`
is decoded text. Neither is a native binary `.sav` representation.

The conservative syntax profile accepts ASCII identifier paths and alphabetic
keys of uniform width (1–8 characters). The default 65,534-definition cap is a
protective implementation limit, not a promise of native compatibility. It rejects
unsupported constructs instead of repairing them. Comments inside opaque override
expressions are balanced but not interpreted; comments between an atom's prefix
and type path are currently rejected. See [architecture](docs/architecture.md).

## Roadmap (complete)

All phases are merged; v0.1.0 released them, v0.2.0 added map editing, v0.3.0 render options and v0.4.0 map compare, live views and sprite review:

1. Strict read-only inspection, provenance and source-preserving observation fixtures (done).
2. Native type tree, DMI decoding and coordinate-linked static rendering (done).
3. VS Code custom editor, tested in Stable and Insiders on Linux and Windows (done, `vscode/`; editing since v0.2.0).
4. One copy-on-write edit transaction with old-value preconditions, bounded edits,
   inverse patch and verified unchanged regions, plus a semantic and visual diff (done).
5. Prefabs, generator-aware tools, spatial contracts and a local agent API/MCP server (done;
   icon, animated, comparison and in-game render tools in v0.3.0).
6. Authorized native compiler, runtime-error and profiler capture, and local playtests,
   distinct from static validation; no live-server or persistence actions (done).

## Native type tree and lint

`types` and `lint` read the project's real compiled type tree from your own installed
DreamMaker (`-o`). The compiler runs on a one-line probe `.dme` in a temporary directory
that includes the project's `.dme`, so its `.rsc` lands there, not in your checkout.
A saved tree (`DreamMaker -o civ13.dme > tree.xml`) can be passed with `--tree`.

```sh
node src/cli.js types --root /path/to/Civ13 --dme civ13.dme --byond /path/to/byond/bin
node src/cli.js types --root /path/to/Civ13 --dme civ13.dme --byond BIN --type /obj/structure/closet
node src/cli.js lint  --root /path/to/Civ13 --dme civ13.dme --byond BIN --map maps/1943/berlin.dmm
```

DreamMaker's printed values are not evaluated (operators are dropped: `2 + 0.1` prints
`20.1`, `4|1` prints `41`). Each value is therefore resolved from its declaring source
line: a plain literal, a `#define` for one, or `+ - * /` arithmetic over those in 32-bit
floats. Anything else (`NORTH|EAST`, `\improper` text, proc calls) is reported as
unresolved with its source text. Fixture values are checked against instances created
in DreamDaemon. On Civ13 every `icon`, `icon_state`, `layer` and `plane` of all 11,289
atom types resolves. `lint` exits 3 when it finds unknown types or overrides of undeclared
vars. It complements Civ13's `scripts/maplint.py`, which checks tile structure.

## DMI icons

`src/png.js` and `src/dmi.js` are an original, dependency-free PNG and DMI decoder: all
non-interlaced colour types and bit depths, `tRNS` transparency, every row filter, and
the `Description` metadata (states, dirs, frames, delays, movement states). Interlaced
PNGs and malformed metadata are rejected with an error.

```sh
node src/cli.js icon --root /path/to/Civ13 --dmi icons/obj/closet.dmi
```

Pixels are checked against DreamDaemon's `icon.GetPixel`: every pixel of 15 fixtures
(one per colour type and depth), and a 24,660-pixel sample over all 384 Civ13 icons, with
zero differences. Recorded lookup rules: a duplicated state name uses the first state; a
movement lookup with no movement state, a direction the state lacks, or a frame past
its count returns nothing. The renderer's display fallback (`{display: true}`) is not yet
checked natively.

## Static map preview

`render` draws a bounded region of a map as a PNG from the authored map and the native
type tree, with icons decoded from the checkout. It is a preview of authored source plus
compiled type defaults, **not a client screenshot**.

```sh
node src/cli.js render --root /path/to/Civ13 --dme civ13.dme --byond BIN \
  --map maps/nomads/nomads_gaia.dmm --z 2 --x1 400 --y1 160 --x2 463 --y2 223 --grid 16 --out gaia.png
```

- Writes only the `--out` PNG, refuses to overwrite it without `--force`, and renders at
  most 128x128 tiles and 16 Mpx. Icon files are read inside `--root` only.
- Draw order: plane, layer, then south rows over north rows, then the tile's native
  contents order (turfs, objs, mobs). Icons anchor at the tile's bottom-left and use
  `icon_state`, `dir`, `pixel_x/y/w/z`, hex `color` and `alpha` (frame 1).
- Map overrides apply when they are plain values; type defaults use the same resolver as
  `types`. Fixture defaults are checked against DreamDaemon instance values.
- Preview joins (`--joins auto|civ13|none`, default `auto`): read-only stand-ins for icon
  updates a game makes from neighbouring tiles, written as data in `src/joins.js` and picked
  from the type tree. The `civ13` set reproduces natural floor edges (tier bleeding, the
  water/sand rule, inner corners), diagonal water joins (water meeting water only across a
  corner draws its own water cut to `water_diagonal_join.dmi` corner masks, as Civ13's
  `water_diagonal_joins()` does), self-smoothing floors such as carpet, drain ditch
  junctions with their outfall and clog overlays, aqueduct junctions, and tables, which join
  tables of the same look on the same storey into one top. They read the
  tiles around the region too, so joins are right at crop edges. Nothing derived is written
  to the map; an authored `icon` or `icon_state` on a junction piece is kept
  (`join-kept-override`). `preview-join` counts the atoms changed, `join-unresolved` a var
  the rules could not read, and `join-unmodelled` a runtime effect they do not reproduce
  (a ditch's join to a well's runoff). Subtypes that override the game's update proc are
  left alone. Rules are checked against a booted Civ13 world in `docs/verification.md`.
- Terrain heights (`--heights hills|map|off`, default `hills`): ground levels from the
  height file a map's metadata atom names (Civ13 hills: `terrain_height_file`, for example
  `maps/heights/nomads_gaia.txt`), read by `src/heights.js` with the game's own rules.
  `hills` draws the game's slope tint and terrace line sprites (`icons/turf/terrain_shade.dmi`,
  `terrain_terrace.dmi`) above the ground and below objects, lit from the north-west as when
  no sun lights the hills; built floors, floor covers and water stay unshaded and snow takes the
  game's colour matrix. `map` tints the ground by level (green lowland through yellow,
  orange and brown to pale summits) with a dark contour line at every whole level.
  `--heights-file` renders with another file. A file the game would ignore (missing, wrong
  size, bad row) is reported as `heights-ignored` and the map renders flat; water flow lines
  are counted as `heights-unmodelled`. `provenance.heights` names the file and its hash.
- Not modelled: `New()`/`Initialize()` changes, runtime overlays and smoothing beyond the
  preview joins and hill shading, the sun's moving light on hills, lighting, animation past frame 1, filters, transforms, colour matrices on map atoms,
  `see_invisible`.
- Everything not drawn exactly is counted in the JSON report: `unknown-type` and
  `missing-icon` draw a magenta/black placeholder, `missing-state` draws nothing (as in
  game), `invisible-skipped` (`--show-invisible` draws them), and `approximate-var` when a
  render var is an expression the resolver cannot prove. `--areas` also draws area icons.

## In-game render

`ingame` shows what the map looks like after the game has run: icons changed in
`New()`/`Initialize()`, smoothing, runtime overlays and underlays, colour matrices,
transforms, planes, plane masters and lighting. It **runs game code**: it compiles the
project's `.dme` with a probe appended (in a temp folder; the checkout is not written),
boots it in DreamDaemon with `-safe` on 127.0.0.1 with no saves and only `config/`
copied in, waits until the round is playing and lighting has settled, records the final
appearance of every atom in the region, and shuts down. Never point it at a live server.

```sh
node src/cli.js ingame --root /path/to/Civ13 --dme civ13.dme --byond BIN --profile civ13 \
  --z 2 --x1 400 --y1 160 --x2 431 --y2 191 --time-of-day Midday --save-dump gaia.json --out gaia-ingame.png
node src/cli.js ingame --root . --dump gaia.json --out again.png --force   # re-render without booting
```

- Profiles say when a game is ready: `default` (plain worlds) and `civ13` (starts the
  round like an admin's start-now, waits for lighting creation and its update queue, builds
  the HUD's plane masters, turns webhooks and Tor checks off). `--map` swaps another map
  into the `.dme`'s `BEGIN/END_SELECTED_MAP` block.
- The game runs in a temp folder with a copy of `config/` only. Files it reads at run
  time go in with `--data PATH[,PATH...]` (project-relative, for example
  `--data maps/heights` for Civ13's hills).
- The image is composed by byond-devtools from the recorded appearances, not taken from a
  client: planes in order, plane masters (colour matrix over the whole plane surface,
  then their blend mode), layers, south over north, underlays/self/overlays with
  inherited dir, colour, alpha, offsets and transform, blend modes, and `see_invisible`
  of a living player.
- A transform moves the whole tree under it: an overlay's pixel offsets turn and scale with
  its parent, about the parent's icon centre. A `KEEP_TOGETHER` appearance holding a
  `BLEND_INSET_OVERLAY` entry is composed on its own surface, so the inset entries are masked
  by what the group has drawn (a picture clipped to its backdrop); other `KEEP_TOGETHER`
  groups are drawn sprite by sprite and counted as approximate.
- Maptext is written when the dump carries it (`maptext_text` with `maptext_x`, `maptext_y`,
  `maptext_width`, `maptext_height`): capitals in a built-in 5x7 face, the first colour the
  markup names, `<br>` line breaks, `text-align` and `vertical-align`. Counted as approximate;
  the client's font, sizes and outlines are not reproduced.
- Not modelled, counted in the report: filters (including the client's ambient-occlusion
  shadow), `vis_contents` on movables (turf `vis_contents` are drawn), animation past frame 1,
  `client.color` and screen objects on secondary maps.
- A dump may carry `screen` (`[appearance, screen_loc]` pairs from `client.screen`) with `view`
  (client.view) and `center`: screen objects are placed by `screen_loc` (numbers, WEST/EAST/NORTH/
  SOUTH/CENTER with offsets, `:pixel` offsets, `a to b` ranges) and sorted into the same planes.
- The result lists `undrawn`: visible, clickable movables (`mouse_opacity` not 0) whose whole
  appearance tree put no pixel on the map, so an object a player can interact with but cannot
  see shows up as a finding.

## VS Code map editor

`vscode/` is a custom editor for `.dmm` files: rendered views with the static renderer,
tile inspection and diagnostics, and editing (place, erase, stamp and move objects, edit a
tile's stack and var overrides, undo/redo). Every change is a whole-stack edit planned by
`src/edit.js`, and Save writes one patch through `src/edit-project.js` (base sha256,
expected stacks, verification, atomic replace), so a map changed on disk is never overwritten. CI runs its integration suite inside real VS Code
Stable and Insiders on Linux and Windows. It is published on the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=civ13.byond-devtools-vscode)
as `civ13.byond-devtools-vscode`. See [vscode/README.md](vscode/README.md).

Releasing: bump `vscode/package.json`'s version, merge, then push a matching tag `vX.Y.Z`.
The Release workflow runs the tests, publishes a GitHub release with the `.vsix`, and
publishes to the Marketplace and Open VSX when they are set up:

- Marketplace: Microsoft Entra sign-in with no stored token. Repository variables
  `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` name an app registration with a federated credential
  for this repository's `release` environment (subject
  `repo:Civ13@41390861/byond-devtools@1449711083:environment:release`, GitHub's ID form).
- Open VSX: secret `OVSX_PAT` (an access token from open-vsx.org). The first release
  creates the `civ13` namespace.

## Safe map edits

`edit` replaces whole tile stacks at given coordinates. It is a dry run unless `--apply` is
passed. A patch is JSON:

```json
{ "base": "<sha256 of the map file>",
  "bounds": { "x1": 10, "y1": 10, "x2": 20, "y2": 20, "z": 1 },
  "edits": [ { "x": 12, "y": 14, "z": 1,
               "expect": ["/turf/floor/dirt", "/area/caribbean/nomads/forest"],
               "set": ["/obj/structure/table{dir = 4}", "/turf/floor/dirt", "/area/caribbean/nomads/forest"] } ] }
```

```sh
node src/cli.js edit --root /path/to/Civ13 --map maps/x.dmm --patch patch.json                  # dry run
node src/cli.js edit --root /path/to/Civ13 --map maps/x.dmm --patch patch.json --apply --inverse-out undo.json
```

- Preconditions: the file's sha256 must equal `base`, and each cell's current stack must
  equal `expect` (whitespace outside quotes is ignored). Otherwise nothing is written.
- Only the edited grid keys change, plus new dictionary entries for new stacks. New entries
  take the lowest free key and go in key order, in the file's own DMM or TGM style and line
  endings; an existing identical stack is reused. Unused entries are kept and reported as
  `orphanedKeys`. When every key of the current width is taken, the map is first re-keyed one
  character wider, as `resize` does (`widenedKeys: {from, to}` in the result); that rewrites
  every key, so the diff is large, and every tile is still verified.
- Overrides must be `name = value` pairs. A tile with two areas is refused (DreamMaker
  rejects it). Cells outside the existing blocks cannot be added; use `resize` for that.
- The output is re-parsed: the world size, every old dictionary entry and every untouched
  cell must be identical, and edited cells must hold the new stacks.
- `--apply` writes a temp file beside the map, flushes and re-hashes it, re-hashes the
  original to catch concurrent changes, then renames it over the map. A UTF-8 BOM is kept.
- The inverse patch (`base` = the new hash) restores every cell. It is not byte-for-byte:
  the new dictionary entries stay, unused.

## Resize a map

`resize` changes a map's size, adds or removes levels, and fills holes between grid blocks.
It is a dry run unless `--apply` is passed.

```sh
node src/cli.js resize --root /path/to/Civ13 --map maps/x.dmm --max-x 120 --max-y 100 --fill "/turf/floor/dirt,/area/caribbean/nomads"
node src/cli.js resize --root /path/to/Civ13 --map maps/x.dmm --max-x 120 --offset-x 20 --fill "..." --base <sha256> --apply
```

- Unset axes keep their size. `--offset-x`/`--offset-y` move the existing tiles, so a
  positive offset grows the map west or south. New space and holes get the `--fill` stack
  (one turf and exactly one area); tiles moved past the new edge are cropped.
  `--offset-z -N` drops the lowest N levels and moves the rest down (pair it with `--max-z`).
- The dictionary is kept byte for byte. The fill reuses an identical existing entry, or takes
  the lowest free key in key order. The grid is rewritten as complete blocks in the map's own
  style (one block per level, or one column per block for TGM) with its line endings, so a
  resize to the same size is byte-identical. Unused entries are kept and reported.
- When every key of the map's width is taken (52 one-letter keys, for example), the fill
  first widens all keys by one character: each key keeps its order and gains a leading `a`
  (`b` becomes `ab`), the widened map is checked tile by tile, and the report says
  `widenedKeys: {from, to}`. This rewrites every dictionary line, so the diff is large.
- The output is re-parsed and every tile is checked: kept tiles hold their old stacks at the
  moved coordinates, all others hold the fill. `--apply` writes atomically as `edit` does,
  and `--base` refuses a map that changed since the dry run. Each axis is at most 2000 (and at most 4,000,000 tiles).

## Map diff

`diff` compares a map with another file, a git revision, or the result of a patch dry run.
Cells are compared by atom stack, not dictionary key, so a map that mapmerge2 re-keyed has no
changes. Each changed cell lists the atoms removed and added (as multisets); `reordered` means
the same atoms in a new order, and `added`/`removed` mean a hole on the other side.

```sh
node src/cli.js diff --root /path/to/Civ13 --map maps/x.dmm --git-ref HEAD
node src/cli.js diff --root /path/to/Civ13 --map maps/x.dmm --patch patch.json \
  --dme civ13.dme --byond BIN --out diff.png      # before | after | changed tiles
```

- Counts, per-level bounds and per-type totals are complete; the cell list stops at `--limit`
  (default 10,000) and says `truncated`.
- `--out` renders the changed area (bounding box plus `--pad` tiles, at most 64 a side, or an
  explicit `--x1..--y2 --z`) twice with the static renderer and writes three panels: before,
  after, and after with unchanged tiles dimmed and changed tiles outlined (yellow modified,
  blue reordered, green added, red removed).
- `--git-ref` runs `git show REF:path` without a shell; revisions with `..` or a leading
  `-` are refused. A patch diff never writes the map.

## Prefabs

A prefab is a rectangle of tile stacks lifted from a map as JSON, with atom text kept as
authored. Placing one never writes the map: it makes an ordinary `edit` patch whose `expect`
stacks are the target's current tiles, so it gets the same base-hash and stale-stack checks,
and can be previewed with `diff --patch` first.

```sh
node src/cli.js prefab-extract --root R --map maps/a.dmm --x1 8 --y1 260 --x2 19 --y2 270 --z 1 \
  --layers movable,turf --out house.json
node src/cli.js prefab-place --root R --map maps/b.dmm --prefab house.json --x 410 --y 170 --z 2 --out patch.json
node src/cli.js diff --root R --map maps/b.dmm --patch patch.json --dme civ13.dme --byond BIN --out preview.png
node src/cli.js edit --root R --map maps/b.dmm --patch patch.json --apply --inverse-out undo.json
```

- `--layers` picks what each tile keeps: `movable` (objs and mobs), `turf`, `area`.
- `replace` (default) puts the prefab's stack on each tile, keeping the tile's own turf or
  area where the prefab cell has none. `overlay` adds the prefab's movables on top of what is
  there; a prefab turf or area still replaces the tile's.
- Tiles whose result is unchanged are skipped, so placing a prefab twice is a no-op. Missing
  prefab cells leave the tile alone. The prefab lists its `types`; run `lint` after applying
  when it came from another project. Rotation is not offered: `dir` values would need
  per-type knowledge to turn correctly.

## Storeys from levels

`storeys` folds a map's upper building levels into storeys of its surface level, for games
that build upper floors on the surface itself (profile `civ13`: Civ13's loft storeys). It
uses the rules of Civ13's in-game save migration on the authored map text, and writes an
ordinary `edit` patch for the surface plus the `resize` that drops the folded levels, so the
result gets the same base-hash and stale-stack checks and can be previewed first:

```sh
node src/cli.js storeys --root R --map maps/1969/waco.dmm --dme civ13.dme --byond BIN --surface 2 --out storeys.json
node src/cli.js diff --root R --map maps/1969/waco.dmm --patch storeys.json --dme civ13.dme --byond BIN --out preview.png
node src/cli.js edit --root R --map maps/1969/waco.dmm --patch storeys.json --apply --inverse-out undo.json
node src/cli.js resize --root R --map maps/1969/waco.dmm --max-z 2 --apply
node src/cli.js render ... --z 2 --show-invisible --out storeys.png   # the storeys drawn over the ground
```

- Level `surface + n` becomes storey `n`. `--levels` must be the levels straight above the
  surface, up to the top of the map, so that they can be dropped (at most 5 storeys with
  `civ13`; a game profile with more `hideLevels` allows more).
- A floor turf or floor cover up there lays a loft floor where something roofs it over (a
  roof on that level, a floor on the level above, or an indoor area) and a rooftop where
  nothing does; a dense turf or wall cover lays a loft wall (wooden or stone) on a floor.
- Cover stairs become loft stairs; a flight drawn on two levels is one flight, from the
  lower. The foot of a ladder or stairs between levels becomes a ladder between storeys; the
  top end goes. Structures and machines become fittings of their storey, items lie on its floor, decals on
  its boards, and landmarks (spawn points) come down to the surface tile, with its own things. Each column keeps
  one roof, on the surface.
- Everything else (mobs, structures that cannot be fittings) is listed in
  `leftBehind` and goes with the levels when they are dropped; `stairsToNothing` lists
  flights whose top has no floor, and `unresolved` the type vars the tree could not read.
  Vars come from type defaults and authored overrides: `New()` changes are not seen.

Profile `ps13` (Pocket Stronghold 13) folds every level, the ones under the surface too, and
keeps only the surface, moved to level 1:

```sh
node src/cli.js storeys --root R --map _maps/map_files/Fortress/Fortress.dmm --dme tgstation.dme --byond BIN --surface 6 --profile ps13 --out storeys.json
node src/cli.js edit ... --patch storeys.json --apply            # skip when the report has 0 edits
node src/cli.js resize ... --max-z 1 --offset-z -5 --apply
```

- Level `surface - n` becomes rock storey `-n`. Undug rock (`genturf`, mineral, dormant rock)
  lays nothing; a floor turf lays a dug cell (`/obj/structure/storey/dug`) in its look, open
  air a dug cell with `open = 1`, and a built wall a dug cell and a wall
  (`/obj/structure/storey/wall`). Over the surface, a floor turf lays
  `/obj/structure/storey/floor` and a dense turf a wall on a floor (`natural = 1` for rock).
- The map's edge (`/turf/closed/indestructible`) lays nothing on any level.
- Level stairs become `/obj/structure/storey/stairs` from their storey to the next; a level
  ladder with a ladder above becomes `/obj/structure/storey/ladder`, the top end goes.
- Every other movable (structures, machines, items, effects, landmarks, mobs) keeps its
  storey in its own `storey` var, as pieces do. Lava, water and chasms (`unsupported`) and
  the folded levels' areas (`areasDropped`) are reported, not carried.

Any other game declares its own profile in its repository and passes it with
`--profile-file` (instead of `--profile`). The file is JSON that extends a built-in profile
and overrides its keys with the game's own types; a longer `hideLevels` list lifts the storey
cap (for example decks with maintenance storeys between them):

```json
{ "extends": "civ13", "floor": "/obj/structure/storey/deck", "stairs": "/obj/structure/storey/stairs",
  "open": ["/turf/space"], "hideLevels": [30, 31, 32, 33, 34, 35, 36] }
```

Only keys the base profile has can be overridden, each in the same shape (a type path, a list
of type paths, a number, or `inside`); anything else is refused. `civ13`'s `decals` (empty by
default) names more decal roots beside `decal`, such as a game's floor trims, which are then laid
on the storey's boards like decals. The report's provenance names
the file and its base.

`storeys --apply` does the edit and the resize in one atomic write instead (`--out` is then
optional). Storey pieces already standing on an upper level (as `levels` leaves them) are that
storey's own: they get their storey vars back and no second floor is laid under them.

## Levels from storeys

`levels` is the reverse of `storeys` (loft profiles: `civ13` and game profiles extending it): it
lifts each storey of the surface onto its own new level over it, so a storey map can be edited
level by level in any map editor and folded back:

```sh
node src/cli.js levels --root R --map maps/1969/waco.dmm --dme civ13.dme --byond BIN --apply                # surface 2 -> levels 3, 4
# ... edit levels 3 and 4 like any upper floors ...
node src/cli.js storeys --root R --map maps/1969/waco.dmm --dme civ13.dme --byond BIN --surface 2 --apply   # back to storeys
```

- The surface is the top level (`--surface` defaults to it). Storey `n` goes to level
  `surface + n`: loft pieces by their `storey`, stairs and ladders by `from_storey`, fittings by
  `storey_fitting`, items with `loft_item` and storey decals by their invisibility. Ways up from
  the ground, roofs, landmarks and everything else stay on the surface.
- Lifted atoms lose the storey vars `storeys` puts back, keep their storey layer (so they draw
  over the storey's floor), and pieces their type hides get `invisibility = 0`, so editors and
  `render` show them. `storeys` takes those off again.
- The new levels are open air (the profile's first `open` turf) in one outdoor area: the
  surface's most used area that is not indoors, or `--fill-area`. A turf painted up there folds
  by the level rules of `storeys` (floor, rooftop or wall).
- Folding back without edits gives every tile the stack it had (on Waco, all 20,000 tiles).
  Dictionary entries only the lifted levels used stay in the dictionary, unused.
- `kept` lists atoms left on the surface because folding back would change them: storey vars
  that differ from the ones `storeys` writes, storeys under the surface, or past the last storey.
  `normalised` counts atoms whose storey vars `storeys` will write in full or in its own order.
- Without `--apply`, `--out` writes the patch for after the resize, and `next` lists the
  `resize` and `edit` commands. Rock storey profiles (`ps13`) are refused: that game keeps its
  authored levels and builds the storey map from them.

## Generators

`generators` lists the map atoms that make other content when the world starts: spawners,
loot drops, landmarks and (profile `civ13`) vehicle auto-assemblers. The static preview only
shows their markers, so the report says what each one will produce, read from its vars:

```sh
node src/cli.js generators --root R --map maps/nomads/nomads_gaia.dmm --dme civ13.dme --byond BIN --profile civ13
node src/cli.js generators ... --out gens.png --x1 420 --y1 300 --x2 470 --y2 340 --z 2   # markers outlined
```

- An atom is a generator when its type is a subtype of a profile root (`--roots` overrides).
- For each generator type: instance count, `spawns` (each var whose source line or map
  override is a type path or a `list(...)` of type paths, with pickweight weights and whether
  each type exists), literal `settings` such as `max_number` or `max_range`, `unresolved`
  expressions, and the init procs (`New`, `Initialize`, ...) its type chain defines.
- Multi-line `list(` values are read across lines. Spawn targets come from source text, not
  from running code, so whether the generator really uses a var is not proven.
- `--out` renders the region with invisible atoms shown and outlines generator tiles in cyan.

## Spatial contracts

A contract is a JSON list of checks a map region must pass. `check` runs it and exits 3 on any
failure; `edit --contract` runs it on the edited text and refuses `--apply` when it would fail,
so an agent's edit cannot quietly wall off a spawn or leak a sealed room.

```json
{ "kind": "byond-devtools-contract", "schemaVersion": 1,
  "actors": { "human": { "dense": true, "blocking": { "paths": ["/turf/floor/beach/water/deep"] },
                         "passable": { "paths": ["/obj/structure/simple_door"] } } },
  "rules": [
    { "id": "spawn", "type": "require", "region": { "x1": 10, "y1": 10, "x2": 20, "y2": 20, "z": 1 },
      "match": { "paths": ["/obj/effect/landmark"] }, "min": 1, "max": 4 },
    { "id": "road", "type": "reachable", "from": { "x": 443, "y": 326, "z": 2 }, "to": { "x": 225, "y": 326, "z": 2 }, "actor": "human" },
    { "id": "vault", "type": "enclosed", "seed": { "x": 15, "y": 15, "z": 1 }, "region": { "x1": 12, "y1": 12, "x2": 18, "y2": 18, "z": 1 }, "actor": "human" } ] }
```

```sh
node src/cli.js check --root R --map maps/x.dmm --contract c.json --dme civ13.dme --byond BIN
node src/cli.js edit  --root R --map maps/x.dmm --patch p.json --contract c.json --dme civ13.dme --byond BIN --apply
```

- Rules: `require` (count of matching atoms in `[min, max]`), `forbid`, `area` (every tile's
  area matches), `reachable`, `unreachable`, `enclosed` (a walk from `seed` never leaves the
  region). `match` is `{paths, subtypes}`; subtypes count by default.
- Actors make route assumptions explicit: `blocking` paths, `dense: true` (type default or map
  override `density`, from the native type tree; unprovable densities block and are listed),
  `passable` paths that win over both (doors the actor opens), `diagonal` (corners cannot be
  cut, as with BYOND steps), `maxSteps`. Holes block. Routes stay on one z level.
- Failures carry evidence: counts and up to 20 example tiles, the route found (or that an
  endpoint is blocked and by what), and for a leaking room the first tile outside and the way out.
- A static walk over authored tiles: `Bump()`, `CanPass()`, door locks, runtime spawns and
  stairs are not modelled. On Gaia a 242-step walk across z2 checks in under 2 s.

## Room rules

`rooms` checks a planned or staged set (houses storey by storey, and the yards around them)
against the room and setting rules Civ13 uses for its showcase sets and planned rooms: a ground
entrance onto a path, doors left in wall runs, stairs up to every storey with the opening above
them, a clear walk to every door, stair and piece of furniture, the furniture each purpose needs,
light, enough (and not too much) furnishing, hearths on outside walls with chimneys above, upgrades
only where they fit (door styles, double doors, window rows, shutters, carpets, paintings), power
(outlets in reach, fuse box, supply, ceiling lights by room size and a switch), water (sinks on a
pipe and a drain), and outdoors (things that belong to the setting, clear paths and doorsteps,
utilities in easements, loose goods against something, wild growth on open grass, sidewalks on a
street). It reads no map and runs no game code; it is the check a room generator or a set builder
runs before anything is placed.

```json
{ "kind": "byond-devtools-room-set", "schemaVersion": 1,
  "houses": [{ "name": "the cottage", "box": [0, 0, 6, 5], "street": [[3, 6]], "electric": false, "links": [],
    "levels": [{ "purpose": "workshop", "doors": [{ "x": 3, "y": 5 }], "windows": [[6, 2]],
      "items": [{ "kind": "workbench", "x": 1, "y": 1 }, { "kind": "shelf", "x": 5, "y": 1 },
                { "kind": "barrel", "x": 1, "y": 4 }, { "kind": "crate", "x": 5, "y": 4 }] }] }],
  "yards": [] }
```

```sh
node src/cli.js rooms --set cottage.json                     # exit 0: passes; exit 3: breaks listed
node src/cli.js rooms --set cottage.json --profile-file my-game-rooms.json
```

- Plan tiles: x grows east and y grows south from the top row, as a drawing is laid out (not
  BYOND map coordinates). `box` is the outer wall rectangle; `street` the path tiles outside it;
  a stairs link `{kind, lower, cell, foot, top}` climbs from `foot` on storey `lower` to `top` on
  the storey above. Each break is `{rule, where, storey, message, text}`, sorted by `text`.
- Profiles hold everything game-specific: furniture kinds (role, blocks walking, icon and
  state), door styles, purposes and the roles they need, outdoor settings and props, and the
  reaches and spans. `civ13` is built in; `--profile-file` takes `{"extends": "civ13", ...}`
  where object maps (furniture, doors, purposes, props, settings) merge by key and every other
  key replaces.
- Film-only rules (sight lines, animation, held items, actors' motion) stay with the video kit.
  The port gives the same breaks as the video kit's Python checker on all 76 sets of the
  Charlie's Inferno video and on 3,040 randomly broken copies of them.

## Room plans

`room-plan` lays out and furnishes a house from a short brief and prints a room set that has already
passed every rule above. It picks each storey's furniture from its purpose (`kitchen`, `living`,
`bedroom`, `workshop`, `store`, `inn`, `hall`), lays it out in groups (tables with seats, racks in aisles,
runs along the walls, a rug), carries stairs and chimneys up, plumbs a ground
kitchen or inn, and lays the yard. No model is involved: the same brief and seed give the same house,
and another seed gives another one.

```json
{ "name": "the cottage", "width": 8, "height": 6, "storeys": ["kitchen", "bedroom"], "door": "S", "seed": "one" }
```

```sh
node src/cli.js room-plan --brief brief.json                 # the set is in data.set
node src/cli.js room-plan --brief brief.json --out set.json  # writes a new file, never overwrites
node src/cli.js rooms --set set.json
```

- `width` and `height` are the inside floor, 3 to 18 (at least 4 with stairs); up to 4 storeys, bottom first.
- `upgrades: false` leaves out carpets and shutters.
- `--house-plan timber` (or `stone`) also gives `data.housePlan.code`, a Civ13 house plan design code: a player
  imports it on a design sheet, and pegs it out to build it. A third storey gets a stone foundation. A plan has no
  lamps, rugs, shutters, pipes or yard, and a sink becomes a barrel.
- Roof pillars are set out before the furniture (`src/pillars.js`): as few as hold the roof, on the floor the walls
  do not hold, in even mirrored rows, on the same tiles on every storey, clear of the door, stairs and windows. A
  few large sizes with storeys above use a lopsided layout, because it saves a pillar (`src/pillar-layouts.js`).
  `scripts/pillar-proof.py` finds and proves these with an exact solver, and the tests hold the generator to them.
- `scripts/house-catalogue.js --out FILE.json` writes the ready rooms behind Civ13's "Plan a room"
  (`code/game/objects/room_plans.json` there). Civ13's own checks judge every plan in it.
- Exit 3 when no layout passes, with the rules it broke. It plans only: nothing is written to a map.

## Rooms from plain words

A small local model can turn "a small stone smithy with the door to the east" into a room. It only fills in a form
(`src/room-ask.js`: purposes, size, door side, walls); `room-plan`'s generator lays the room out and the rules above
judge it, so a poor answer is the wrong room, never a broken one. What the form has no place for comes back as a list.

- `src/room-planner.js` is the program a service calls: one JSON request on stdin, one JSON answer on stdout. `ask`
  gives the messages and JSON schema to send the model; `room` takes the filled form, or picks with no model at all,
  and gives the house plan code and a PNG of each storey drawn with a checkout's own sprites (`src/plan-picture.js`).
  It never talks to a model and writes nothing. The pictures show the plan, not a map or a running game.
- `scripts/export-room-planner.js --out DIR` copies it with every module it needs into Civ13 (`tools/room-planner`),
  where the Help worker runs it; `--check` says whether the copies still match.
- `scripts/room-ask-eval.js --model NAME` asks a running Ollama the requests in `test/fixtures/room-ask/requests.json`
  and scores the forms. Tune on `--set practice`; the 50 of the test set are the score.

## Agent API (MCP)

`src/mcp.js` serves the same core as tools over the Model Context Protocol (stdio), for one
project root, so an agent can inspect, render, diff, place prefabs, check contracts and edit
maps without shelling out to the CLI.

```sh
node src/mcp.js --root /path/to/Civ13 --dme civ13.dme --byond /path/to/byond/bin            # read-only
node src/mcp.js --root /path/to/Civ13 --dme civ13.dme --byond /path/to/byond/bin --allow-write
node src/mcp.js --root /path/to/Civ13 --dme civ13.dme --byond /path/to/byond/bin --allow-game    # adds ingame_render
claude mcp add byond-map -- node /path/to/byond-devtools/src/mcp.js --root /path/to/Civ13 --dme civ13.dme --byond BIN
```

Or in a project's `.mcp.json`:

```json
{ "mcpServers": { "byond-map": { "command": "node",
    "args": ["D:/GitHub/byond-devtools/src/mcp.js", "--root", "D:/GitHub/Civ13", "--dme", "civ13.dme",
             "--byond", "C:/Program Files (x86)/BYOND/bin"] } } }
```

- Tools: `map_summary`, `map_cell`, `map_find`, `map_render` (PNG image, at most 64x64 tiles),
  `map_lint`, `type_info`, `map_diff` (optionally rendered), `map_edit`, `prefab_extract`,
  `map_resize`, `prefab_place`, `map_generators`, `map_check`, `project_compile`, `icon_info`, `icon_render`,
  `icon_diff`, `image_compare`, `ingame_render` and `dump_render`. Inputs are validated against each tool's schema; unknown
  arguments are refused. Failures come back as tool errors the model can read.
- Every PNG tool takes `scale` (1-8, nearest neighbour), `background` (`#rrggbb[aa]` or
  `transparent`), `inline` (false leaves the image out of the reply) and `file` (true writes it to
  a `byond-devtools-mcp` folder under the OS temp folder and returns the path, never into the
  project). `map_render` also filters atoms by `kinds`/`exclude_kinds` and `types`/`exclude_types`
  (a type and its subtypes), hiding or dimming the rest (`filter_mode`), and outlines tiles with
  `boxes: [{x, y, width?, height?, color?}]`.
- `icon_render` draws one state, dir and frame of a `.dmi` (or a type's default icon), or with
  `sheet: true` every dir (rows) by frame (columns). `image_compare` compares a reference PNG
  (project-relative, or a `file: true` output) with another PNG or a fresh static render and
  returns the differing pixel count, bounds and max/mean delta over a `threshold`, with a
  reference | candidate | heatmap image.
- `icon_diff` compares a `.dmi` with its version at a git revision (default `HEAD`) or with another
  `.dmi`, state by state (added, removed, changed size, dirs, frames, delays or pixels), with one
  before | after | heatmap row per changed state. It is the `icon-diff` CLI for agents.
- Animated PNGs (APNG; viewers without APNG show frame 1): `icon_render` with `animate: true`
  plays one state in one dir with its own delays, `rewind` and `loop` count; `map_render` with
  `animate: {frames: 2-60, interval_ms}` renders the region at each interval, every animated
  state starting together and stepping by its own delays. `ingame_render` stays a single frame.
- `ingame_render` is the CLI's `ingame` render over MCP: it compiles and boots the game headless
  in a temp folder (`-safe`, 127.0.0.1, no saves) and composes the initialized world. It runs game
  code, so it is refused unless the server was started with `--allow-game`.
- `dump_render` draws an appearance dump in the same format without booting anything, such as a
  live Civ13 character's view (`character_view`). Its icons are inline base64 (runtime icons) or
  project-relative `source` paths read from `--root`; a missing one is a `missing-icon`
  diagnostic. With `dumps` (snapshots over time) instead of `dump` it returns an animated PNG,
  one frame per dump every `interval_ms`. The CLI does the same with
  `ingame --dump FILE.json[,FILE2.json...] --out FILE.png [--interval-ms N]`.
- Read-only by default. `map_edit` with `apply: true` needs `--allow-write`, and then still
  requires the patch's base sha256 and expected stacks, verifies the result, and refuses the
  write if an optional `contract` fails. Read-only tools are annotated `readOnlyHint`.
- Map paths are project-relative with realpath containment, as in the CLI. The type tree is
  built once per server (restart it after changing DM code). Only `ingame_render` runs game code.
- Resources: `byond://guide` (a short how-to), every project map as `byond://map/{path}` (its
  summary), and templates for `byond://icon/{path}` (states) and `byond://type/{path}` (vars).
  Prompts: `render_area`, `review_map_change` and `inspect_icon` set up those jobs for the model.
- The transport-free API is `createAgentApi()` in `src/agent-api.js`.

## Sprite review

`node src/cli.js icon-diff --before old.dmi --after new.dmi --out review.png` compares two versions
of a DMI state by state: added, removed and changed states (size, dirs, frames, delays, pixels).
The PNG has one row per changed state: before | after | heatmap. It exits 3 when anything changed
(`none` stands for a missing side). Civ13 runs it on pull requests that touch `icons/`.

## Compile and playtest

These run your installed BYOND, distinct from the static checks above. Both work in a fresh
temporary folder from a probe `.dme` that includes the checkout by absolute path, so nothing is
written to the checkout.

```sh
node src/cli.js compile  --root /path/to/Civ13 --dme civ13.dme --byond BIN [--map maps/x.dmm]
node src/cli.js playtest --root /path/to/Civ13 --dme civ13.dme --byond BIN --minutes 20 --profile-procs --follow
```

- `compile` runs DreamMaker only (no game code) and reports every error and warning with a
  project-relative `file:line`, the warning code (`unused_var`, ...) and the `.dmb` size; exit
  3 on errors. `--map` selects another map. Civ13 builds in about 10 s on a cloud runner.
- `playtest` **runs the game**: DreamDaemon `-safe`, bound to 127.0.0.1, `-invisible`, with only
  `config/` copied in and no save data, so it cannot reach a live server or its persistence. It
  prints `byond://127.0.0.1:PORT` to join with Dream Seeker and stops `--minutes` (default 30)
  after the world finishes loading, on Ctrl+C, or when the world shuts down.
- The playtest probe compiles with `DEBUG`, so runtime errors carry their source line. They come
  back grouped by message and location with counts, `src`, `usr` and the call stack.
  `--profile-procs` adds BYOND's proc profiler (top procs by total time); a heartbeat records
  CPU, map CPU and player count every 30 s.
- There is no step debugger: BYOND has no debugger protocol to attach to, so the integration
  is compiler diagnostics, runtime-error capture and the proc profiler.
- The VS Code extension has **BYOND: Compile project** and **BYOND: Start local playtest**,
  which put compile errors and runtime errors in the Problems panel. The MCP server offers
  `project_compile`; it never starts a playtest.

## Rigmesh jobs integration

`rigmesh/jobs.manifest.json` declares an allowlisted `rigmesh.jobs.manifest.v1` manifest
compatible with `Valgorithms/rigmesh-jobs` (`JobManifestLoader` / `CommandSpec`) for the
read/build/render CLI workloads (`byond.devtools.render`, `byond.devtools.compile`,
`byond.devtools.lint`, `byond.devtools.storeys`, `byond.devtools.check`,
`byond.devtools.summary`). Because `byond-devtools` is dependency-free Node.js ESM (not
PHP/Composer), no Composer dependency is added.

- `src/rigmesh.js` (pure core): validates manifests, builds allowlisted `argv` arrays,
  encodes/drains binary `RM01` frames, validates `rigmesh.ipc.v1` discovery descriptors,
  and redacts secrets/non-loopback IPv4 addresses.
- `src/rigmesh-client.js` (I/O adapter): symlink-safe manifest loader, opt-in `127.0.0.1`
  loopback IPC client (`createIpcClient` with injectable `transport` for offline tests),
  and `dispatchJob()` with clean `local-fallback` only when the remote daemon is
  unavailable before execution starts (allowlist errors and remote failures are never
  masked). Run `node --test test/rigmesh.test.js` for the offline suite.

## Native BYOND agreement

`scripts/native.js` compiles a map against generated stub types with a separately
installed DreamMaker, boots it headless in DreamDaemon (`-safe`), and compares every cell
(turf, area, underlay count, contents order and literal override values) with the
parser. Recorded rules: the last turf wins and earlier turfs become underlays, objs enter
contents before mobs, six-digit hex colors are stored lower case and white becomes null,
and a tile with two areas fails to compile (reported as a `multiple-areas` diagnostic).

```sh
node scripts/native.js check --byond /path/to/byond/bin fixtures/native/*.dmm
node scripts/native.js corpus --byond /path/to/byond/bin --root /path/to/Civ13
```

This is map-load agreement only. It runs no game code, so it does not prove that a
map works with Civ13's real types.

## Licensing and third-party material

Licensed under AGPL-3.0 (see LICENSE), matching Civ13. The implementation and fixtures
are original. No SpacemanDMM, StrongDMM, FastDMM2, mapmerge2 source, Civ13 map, or BYOND
binary is bundled; CI downloads the pinned BYOND build separately and checks its sha256.
