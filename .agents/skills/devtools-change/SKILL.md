---
name: devtools-change
description: Change byond-devtools code safely - which module owns what, the pure-core and write-path boundaries, adding a CLI command or MCP tool, tests and fixtures, and the checks to run. Use for any change under src/, scripts/, test/ or vscode/.
---

# Changing byond-devtools

Read [README.md](../../../README.md) and
[docs/architecture.md](../../../docs/architecture.md) first; AGENTS.md lists the
hard rules.

## Who owns what

| Job | Pure core | File or process adapter |
| --- | --- | --- |
| Parse maps | `src/dmm.js` | `src/project.js` |
| Edit maps | `src/edit.js` | `src/edit-project.js` (the only map writer) |
| Render | `src/render.js` | `src/render-project.js` |
| Diff | `src/diff.js` | `src/diff-project.js` |
| Types and lint | `src/typetree.js` | DreamMaker `-o` from a temp probe |
| Storeys, resize, prefabs | `src/storeys.js`, `src/resize.js`, `src/prefab.js` | through edit patches |
| Room and setting rules | `src/rooms.js` | `rooms` in `src/cli.js` (reads a set JSON, writes nothing) |
| Room set to Civ13 house plan code | `src/house-plan.js` | `room-plan --house-plan` and `scripts/house-catalogue.js` (after a generator change, regenerate Civ13's `room_plans.json`) |
| Room generator | `src/room-gen.js` (checks its output with `src/rooms.js`) | `room-plan` in `src/cli.js` (`--out` writes a new set JSON) |
| Game boots | - | `src/ingame.js`, `playtest` in `src/devrun-project.js` |
| CLI / MCP / VS Code | - | `src/cli.js`, `src/mcp.js` (+ `mcp-extras.js`), `vscode/` |

## Rules

- Pure modules take text or data and return data: no `fs`, network, child
  processes or DM execution in them.
- Never write a map except through `edit-project.js`; new features that
  change maps produce an edit patch.
- New output files never overwrite an existing file unless the command has
  `--force`.
- Preserve original text, stack order, duplicates and overrides. Reject
  unsupported input with a source diagnostic; never drop it silently.
- A new CLI command gets its help line in `src/cli.js`, a README section and
  tests. A new MCP tool gets an input schema (unknown arguments refused), stays
  read-only unless the server was started with `--allow-write`, and writes
  PNGs only to the OS temp folder.
- Do not copy Civ13 maps or assets into `fixtures/`; build small synthetic
  fixtures instead.

## Checks

```sh
npm test           # node --test over test/
npm run check      # node --check over every module
```

For parser or loader changes, also parse every Civ13 map:
`npm run corpus -- --root <Civ13 checkout>`. Native agreement
(`npm run native`) needs BYOND and only runs stub projects. For the VS Code
extension, follow `vscode/README.md`. Report passed, failed and unrun checks
separately; passing tests do not prove native or in-game behavior.
