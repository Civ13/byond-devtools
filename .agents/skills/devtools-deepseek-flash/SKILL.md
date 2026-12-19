---
name: devtools-deepseek-flash
description: Start here when you are DeepSeek V4.1 Flash (for example in Freebuff) working on byond-devtools - which jobs to take or hand back, a separate worktree, how to load the other skills, the checks and the PR handoff. Use at the start of every devtools task run on that model.
---

# Working on byond-devtools as DeepSeek V4.1 Flash

The maintainer uses DeepSeek V4.1 Flash for small jobs; Claude reviews and
merges its pull requests. [AGENTS.md](../../../AGENTS.md) still applies in
full.

## Take it or hand it back

Take: questions about the code, small bug fixes with a known cause, docs and
help text, a test for existing behavior, running `npm test` and
`npm run check`, and read-only map inspection for another repository
(`devtools-map-work`).

Hand back, changing nothing, when the job needs: parser limits or grammar,
the edit, resize or storeys write paths, the MCP server's permissions, game
boots, the VS Code editor's UI, or a release. Say in two or three sentences
what was asked, what you found and why you stopped.

## Work in your own worktree

Never edit, switch branches or pull in the maintainer's checkout
(`D:\GitHub\byond-devtools`). From Git Bash:

```bash
cd /d/GitHub/byond-devtools
git fetch origin main
git worktree add -b deepseek/<short-topic> ../.worktrees/devtools-<short-topic> origin/main
```

Open that worktree as the project so `AGENTS.md` and `.agents/skills` load.

## Load the other skills

Your client may run a skill only as `/name`. Open and read in full
[devtools-change](../devtools-change/SKILL.md) before editing code, or
[devtools-map-work](../devtools-map-work/SKILL.md) for map tasks.

## Rules that are easy to miss

- Keep `src/dmm.js`, `src/edit.js`, `src/render.js` and `src/diff.js` free
  of file, network and process calls.
- Never apply an edit to another repository's map unless the task says so,
  and never boot a game unless the user asked for an in-game render or
  playtest.
- Never claim a check passed that you did not run; paste the last lines of its
  output into the PR.

## Hand off

Commit with a plain message ending in `Assisted-by: DeepSeek V4.1 Flash`,
push your `deepseek/<short-topic>` branch and open a PR whose body starts with
`Written with DeepSeek V4.1 Flash; needs review before merge.` Never merge,
approve or close a PR. Remove the worktree when done:
`git -C /d/GitHub/byond-devtools worktree remove ../.worktrees/devtools-<short-topic>`.
