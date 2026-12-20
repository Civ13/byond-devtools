---
name: devtools-map-work
description: Use the byond-devtools CLI or MCP server on a game repository's maps - summary, lint, static and in-game renders, safe edits with patches, diffs, prefabs, contracts, storeys and sprite diffs - with the right flags and what each result proves. Use when inspecting, rendering or editing a Civ13 or Pocket Stronghold 13 map.
---

# Map work with byond-devtools

Run from this checkout with Node 22+; `node src/cli.js --help` lists every
command. Output is JSON on stdout; exit 3 means problems were found.

## Common commands (Civ13 shown; PS13 uses `--dme tgstation.dme`)

```sh
R=/path/to/Civ13; B="/path/to/byond/bin"
node src/cli.js summary --root $R --map maps/x.dmm --dme civ13.dme
node src/cli.js lint    --root $R --map maps/x.dmm --dme civ13.dme --byond "$B"
node src/cli.js render  --root $R --map maps/x.dmm --dme civ13.dme --byond "$B" --out /tmp/x.png --z 1 --x1 1 --y1 1 --x2 64 --y2 64
node src/cli.js diff    --root $R --map maps/x.dmm --git-ref origin/master --out /tmp/diff.png --dme civ13.dme --byond "$B"
node src/cli.js icon-diff --before old.dmi --after new.dmi --out /tmp/icons.png
```

Pass `--tree FILE` instead of `--byond` to reuse a saved type tree.

## Editing a map

1. Write a JSON patch, or make one with `prefab-place` or `storeys`.
2. Preview: `diff --patch patch.json` (add `--out` for a picture).
3. Dry run: `edit --map ... --patch patch.json`; add `--contract` to check a
   spatial contract.
4. Apply: `edit ... --apply` (checks the base SHA-256 and expected stacks)
   with `--inverse-out undo.json` to keep a way back.

Never hand-edit a large map's grid or use another tool to rewrite it.

## Editing a storey map level by level

`levels --apply` lifts each storey of a storey map's surface onto its own new
level; edit those levels, then `storeys --surface <surface> --apply` folds
them back. Untouched tiles come back with the same stack. Check `kept` (left
on the surface) in the report, and never commit the lifted map: fold it back
first.

## What a result proves

- `render` draws authored source and type defaults, not what a player sees.
  `ingame` boots the game headless (`-safe`, 127.0.0.1, temp folder, no saves)
  and is closer, but only run it when the user asked for an in-game render.
- `lint` passing is not a full compile; Civ13 still needs its own compile and
  map checks (`civ13-map-renders` there).
- Put renders of every changed map area in the game PR.
