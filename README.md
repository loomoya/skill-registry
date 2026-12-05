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
index.json                    # registry manifest: version, updatedAt, packs[]
packs/<id>@<version>.json     # one practice pack per file
```

`index.json` lists every available pack with its `id`, `version` and relative
`url`. Pack files are immutable once published; a change means a new version.

## How the CLI uses it

1. Fetch `index.json` and cache it locally.
2. Select packs that match repo signals or the user's stated intent.
3. Download only the matching pack files.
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

See [`packs/base@0.2.0.json`](./packs/base%400.2.0.json) for a complete example.

## Safety

- Packs contain declarative guards only; the CLI never executes commands
  extracted from pack content.
- An asset must pass its fixture self-test before it can be activated.
- Unknown or invalid packs are ignored rather than partially applied.

## Contributing

Packs are generated and validated from the CLI source repository, then synced
here. Please open an Issue before sending a pack so signal rules and scopes can
be agreed first.
