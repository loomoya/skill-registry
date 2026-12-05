# Loomoya Skill Registry

[English](./README.md) | **中文**

Loomoya 实践包的机器可读目录，供 [`loomoya-cli`](https://github.com/loomoya/cli) 使用。

## 这个仓库是什么

`loomoya-cli` 会拿仓库信号（依赖、配置文件、文件扩展名）和用户意图去匹配实践包。
这个仓库让实践包可以独立于 CLI 发版进行新增和更新——新增技术栈不必等待新的 CLI 版本。

## 目录结构

```
index.json                    # 注册表清单：version、updatedAt、packs[]
packs/<id>@<version>.json     # 每个文件一个实践包
```

`index.json` 列出所有可用包的 `id`、`version` 与相对 `url`。包文件一旦发布即不可变，
有改动就发新版本。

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

完整示例见 [`packs/base@0.2.0.json`](./packs/base%400.2.0.json)。

## 安全约束

- 包内只有声明式护栏；CLI 绝不执行从包内容中提取的命令。
- 每个资产必须通过 fixture 自检才可能被激活。
- 未知或非法的包会被忽略，不会部分生效。

## 贡献

实践包从 CLI 源码仓库生成并校验，再同步到这里。提交新包前请先开 Issue，
确认信号规则与作用域，避免误匹配。
