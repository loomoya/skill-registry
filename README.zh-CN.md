# Loomoya Skill Registry

[English](./README.md) | **中文**

Loomoya 实践包的机器可读目录，供 [`loomoya-cli`](https://github.com/loomoya/cli) 使用。

## 这个仓库是什么

`loomoya-cli` 会拿仓库信号（依赖、配置文件、文件扩展名）和用户意图去匹配实践包。
这个仓库让实践包可以独立于 CLI 发版进行新增和更新——新增技术栈不必等待新的 CLI 版本。

## 目录结构

```
index.json                    # 注册表清单：version、updatedAt、packs[]、shards[]
packs/<id>@<version>.json     # 每个文件一个实践包（留给老客户端）
shards/part-<n>@<rev>-<sha8>.jsonl.gz  # 同一批包，打成分片便于快速拉取
```

`index.json` 列出所有可用包的 `id`、`version` 与相对 `url`。包文件一旦发布即不可变，
有改动就发新版本。

## 分片

`index.json` 同时声明 `shards`，客户端用几个请求就能把整份目录拉下来，不必一包一请求：

```json
"shards": [
  { "url": "shards/part-000@1-756e1a74.jsonl.gz", "count": 30, "sha256": "756e1a74…" }
]
```

- 每片是 gzip 的 JSONL —— 一行一个完整实践包，内容与对应的
  `packs/<id>@<version>.json` 完全一致（也支持未压缩与 JSON 数组）。
- `sha256` 与 `count` 给了就由认分片的客户端校验。对不上则整源失败，而不是悄悄少给几条
  规则 —— 对用户来说「少几个包」和「这些包本来就不存在」长得一模一样。
- `packs[]` 继续保留：老版本 CLI 照旧逐包拉取；删掉 `shards` 就能整体回滚。

分片由 `loomoya-cli` 的脚本生成，会重写 `index.json` 并写出 `shards/`：

```bash
node scripts/build-shards.mjs . --per-shard 500
```

若 `packs[]` 与分片覆盖的包集合不一致，脚本直接失败，不会产出缺包的索引。

## CLI 如何使用

1. 拉取 `index.json` 并在本地缓存。
2. 按仓库信号或用户意图挑出匹配的包。
3. 只下载命中的包文件。
4. 注册表不可达时静默回退到 CLI 内置包——网络失败不会阻塞本地运行。

## 包格式

每个包是一个 JSON 文档，主要字段：

| 字段 | 含义 |
|---|---|
| `id` / `name` / `version` | 稳定标识、展示名、语义化版本 |
| `description` | 一句话说明 |
| `source` / `universal` | 来源；是否适用于任何仓库 |
| `signals.strong` | 确定性仓库信号（依赖、配置文件、扩展名） |
| `guards` / `skills` / `flows` / `agents` | 该包激活的资产 |
| `exclusiveWith` / `priority` | 包之间的互斥与优先级 |

完整示例见 `packs/base@0.2.0.json`。

## 安全约束

- 包内只有声明式护栏；CLI 绝不执行从包内容中提取的命令。
- 每个资产必须通过 fixture 自检才可能被激活。
- 未知或非法的包会被忽略，不会部分生效。

## 贡献

实践包从 CLI 源码仓库生成并校验，再同步到这里。提交新包前请先开 Issue，
确认信号规则与作用域，避免误匹配。
