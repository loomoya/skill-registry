# tool/ — vendored catalog toolchain

`tool/scripts/` is a copy of the catalog toolchain from the private repo
`wjzhb/loomoya-cli`, vendored so the `catalog-sync` workflow can run without
access to that repo.

- Upstream commit: `b484465` + the 0.3.26 fixes (`apiGet` writes to a file before parsing,
  curl `--retry-all-errors`, 40-section step ceiling) — see loomoya-cli CHANGELOG `[Unreleased]`
- 2026-12-27: re-copied `scripts/lib/buckets.mjs` after the bucketing fix — heading hits win over
  body hits, and language/runtime/backend buckets (`bodyWeak`) no longer score from body text.
  Before this, `docx`/`pdf`/`pptx` landed in the JavaScript bucket because their bodies mention
  `npm`, and `intentSignals` for the docs bucket had nothing that matched a document task.
- Files copied: `scripts/catalog-sync.mjs`, `scripts/build-shards.mjs`,
  `scripts/publish-mirrors.mjs`, `scripts/lib/{admission,buckets,steps}.mjs`
  plus their `.d.mts` declarations
- Copy verbatim. Do not edit files here: fix them upstream, then re-copy.

Why vendored: the workflow used to do
`actions/checkout` with `repository: wjzhb/loomoya-cli`. That repo is private,
and the job's `GITHUB_TOKEN` only reaches this repository, so every run failed
during checkout with `Not Found - /repos/repos#get-a-repository`
(runs 51771974567, 51932398092).

Re-sync command (run from a loomoya-cli checkout):

```sh
cp scripts/{catalog-sync,build-shards,publish-mirrors}.mjs \
   "$REGISTRY/tool/scripts/"
cp scripts/lib/*.mjs scripts/lib/*.d.mts "$REGISTRY/tool/scripts/lib/"
```
