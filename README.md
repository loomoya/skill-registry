# Loomoya Skill Registry

**English** | [简体中文](./README.zh-CN.md)

Machine-readable catalog of Loomoya practice packs, consumed by
[`loomoya-cli`](https://github.com/loomoya/cli).

## What this is

`loomoya-cli` matches a repository's signals (dependencies, config files, file
extensions) and the user's intent against practice packs. This registry lets
those packs be published and updated independently of CLI releases, so new
stacks can be added without shipping a new CLI version.

## Layout

```
index.json                    # registry manifest: version, updatedAt, packs[], shards[]
packs/<id>@<version>.json     # one practice pack per file (kept for older clients)
shards/part-<n>@<rev>-<sha8>.jsonl.gz  # the same packs, batched for fast fetching
```

`index.json` lists every available pack with its `id`, `version` and relative
`url`. Pack files are immutable once published; a change means a new version.

## Shards

`index.json` also declares `shards`, so a client can pull the whole catalog in a
handful of requests instead of one request per pack:

```json
"shards": [
  { "url": "shards/part-000@1-756e1a74.jsonl.gz", "count": 30, "sha256": "756e1a74…" }
]
```

- Each shard is gzip JSONL — one complete pack per line, identical to the
  corresponding `packs/<id>@<version>.json`; `.gz` and JSON arrays are supported too.
- `sha256` and `count` are verified by clients that understand shards. A mismatch
  fails the whole source instead of quietly serving fewer rules, because "fewer
  packs" and "these packs never existed" look the same to the user.
- `packs[]` stays in place: older CLI versions keep fetching per-pack files, and
  removing `shards` rolls the whole thing back.

Shards are generated from a `loomoya-cli` checkout, which rewrites `index.json`
and writes `shards/`:

```bash
node scripts/build-shards.mjs . --per-shard 500
```

The script refuses to finish if `packs[]` and the shards disagree on the pack set.

## How the CLI uses it

1. Fetch `index.json` and cache it locally.
2. Select packs that match repo signals or the user's stated intent.
3. Download only the matching pack files — or, when the index declares
   `shards`, the few shard files that carry them.
4. If the registry is unreachable, silently fall back to the packs built into
   the CLI — a network failure never blocks a local run.

## Pack format

Each pack is a JSON document with fields such as:

| Field | Meaning |
|---|---|
| `id` / `name` / `version` | stable identifier, display name, semver |
| `description` | one-line summary |
| `source` / `universal` | provenance; whether the pack applies to any repository |
| `signals.strong` | deterministic repo signals (dependencies, config files, extensions) |
| `guards` / `skills` / `flows` / `agents` | assets activated by the pack |
| `exclusiveWith` / `priority` | conflict resolution between packs |

See `packs/base@0.2.0.json` for a complete example.

## Safety

- Packs contain declarative guards only; the CLI never executes commands
  extracted from pack content.
- An asset must pass its fixture self-test before it can be activated.
- Unknown or invalid packs are ignored rather than partially applied.

## Contributing

Packs are generated and validated from the CLI source repository, then synced
here. Please open an Issue before sending a pack so signal rules and scopes can
be agreed first.
