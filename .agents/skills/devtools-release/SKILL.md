---
name: devtools-release
description: Release byond-devtools - versions in vscode/package.json, the README release note, the v* tag that runs the release workflow, and what the maintainer does. Use when a merged change should ship as a new VS Code extension or tagged release.
---

# Releasing byond-devtools

1. Bump `vscode/package.json` `version` (and its lock file) in a PR; minor
   for features, patch for fixes. Update the "Current release" lines at the
   top of README.md.
2. After merge, a `v<version>` tag on `main` runs `.github/workflows/release.yml`:
   tests, packages the `.vsix`, publishes a GitHub release and, when its
   credentials are set, the VS Code Marketplace and Open VSX. The tag must
   match `vscode/package.json`.
3. Pushing tags and publishing are the maintainer's call. Give numbered steps
   (the tag, the commit, release notes) unless they asked you to push the tag.
4. Afterwards check the workflow run and that the release has the `.vsix`.
   Pocket Stronghold 13 pins a devtools commit in its `dependencies.sh`; say
   if that pin should move.
