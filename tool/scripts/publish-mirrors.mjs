#!/usr/bin/env node
/**
 * 把 `catalog-sync` 的输出按源发布成 registry 里的镜像目录。
 *
 *   <sync-out>/cursorrules.react@0.1.0.json   ← 同步产物（按桶拆过的小包）
 *        ↓
 *   <registry>/mirrors/cursor-community/index.json
 *   <registry>/mirrors/cursor-community/packs/cursorrules.react@0.1.0.json
 *   <registry>/mirrors/cursor-community/shards/part-000@1-<sha8>.jsonl
 *
 * 为什么要这一步：`catalog-sync` 只知道「源」，registry 的分发单位是「mirror 目录 +
 * 自己的 index.json + 自己的分片」。两者之间原来靠手抄 —— 手抄就会漏，漏了就是
 * 上游更新了但用户永远拿不到。
 *
 * 三条约束：
 *   1. **索引是唯一清单**：packs/ 里不在新索引里的旧文件会被删掉，不留幽灵包
 *      （旧索引 + 新文件 = 客户端读到已经不存在的版本）。
 *   2. **一个源一个 mirror**：不同源的分片互不影响，一个源坏了不拖累另一个。
 *   3. **分片紧跟包重建**：index 与 shards 必须同一次生成，否则内容寻址失效。
 *
 * 用法：
 *   node scripts/publish-mirrors.mjs \
 *     --out /tmp/catalog-out --registry /path/to/skill-registry \
 *     --mirrors catalog-mirrors.json [--format jsonl]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILD_SHARDS = join(HERE, 'build-shards.mjs');

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? dflt : args[i + 1];
};

const OUT = resolve(arg('out', '/tmp/catalog-out'));
const REGISTRY = resolve(arg('registry', '.'));
const MIRRORS_FILE = resolve(arg('mirrors', join(REGISTRY, 'catalog-mirrors.json')));
const FORMAT = (arg('format', 'jsonl') ?? 'jsonl').toLowerCase();
const DRY = args.includes('--dry-run');

/** mirror 映射：{ "cursorrules": "cursor-community", ... } 或 { mirrors: { ... } } */
function readMirrorMap(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  const map = raw.mirrors && typeof raw.mirrors === 'object' ? raw.mirrors : raw;
  const entries = Object.entries(map).filter(([k, v]) => typeof k === 'string' && typeof v === 'string');
  if (entries.length === 0) {
    console.error(`❌ ${file}: no source → mirror mapping`);
    process.exit(1);
  }
  return entries;
}

/**
 * 找出某个源在这次同步里产出的包文件。
 *
 * 包 id 里有点（`cursorrules.react`），所以不能用「文件名前缀 + 分隔符」硬切：
 * 用 `${prefix}.` 前缀就够，因为同步的包 id 一定是 `<源 id>.<桶>`。
 */
export function packFilesFor(prefix, files) {
  // `.report.json` 也要排除：报告和包一样是 .json，混进索引就是「包解析失败 → 整源失败」
  return files.filter(
    (f) => f.startsWith(`${prefix}.`) && f.endsWith('.json') && !f.endsWith('.report.json') && f !== 'report.json',
  );
}

/**
 * 本次 sync 真正产出的包 id，按源。
 *
 * 这个函数存在的原因：`--out` 指向的是**仓库里的目录**（workflow 用 `registry/packs-imported`），
 * 每次 checkout 都会把上一轮的包一起带回来，而桶一旦重排（`<源>.javascript` → `<源>.docs`），
 * 旧文件没有任何人负责删。2026-12-27 的分桶修复就是这样漏出去的：mirror 索引列了 10 个包，
 * 其中 4 个是早已不产出的幽灵桶，包里的 skill 清单与新分片对不上。
 *
 * 所以「本次发什么」以 report.json 为准 —— 那是这一轮 gate 的真实产物。没有可用的 report
 * （老调用方 / 测试 fixture）才回退目录扫描，并在日志里说明。
 */
export function publishedPackIds(report) {
  const sources = report?.sources;
  if (!Array.isArray(sources)) return null;
  const map = new Map();
  for (const source of sources) {
    if (typeof source?.id !== 'string') continue;
    const ids = Array.isArray(source.packs) ? source.packs : [];
    map.set(source.id, new Set(ids.map((p) => p?.id).filter((id) => typeof id === 'string')));
  }
  return map;
}

/** `alpha.docs@0.1.0.json` → `alpha.docs`；认不出来就返回 null。 */
export function packIdOf(file) {
  const m = /^(.+)@[^@/]+\.json$/.exec(file);
  return m ? m[1] : null;
}

function publishOne(prefix, mirrorName, files, allowedIds = null) {
  const dir = join(REGISTRY, 'mirrors', mirrorName);
  const packDir = join(dir, 'packs');
  const names = packFilesFor(prefix, files).filter((n) => allowedIds === null || allowedIds.has(packIdOf(n)));
  if (names.length === 0) return { mirrorName, packs: 0, skipped: true };

  /** @type {Array<{id: string, version: string, url: string}>} */
  const entries = [];
  const keep = new Set();
  let upstream;
  for (const name of names) {
    const pack = JSON.parse(readFileSync(join(OUT, name), 'utf8'));
    if (typeof pack.id !== 'string' || typeof pack.version !== 'string') {
      throw new Error(`${name}: pack is missing id/version`);
    }
    keep.add(name);
    entries.push({ id: pack.id, version: pack.version, url: `packs/${name}` });
    if (!upstream && pack.upstream) upstream = pack.upstream;
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));

  if (!DRY) {
    mkdirSync(packDir, { recursive: true });
    // 先删旧包再写新包：旧索引点名的文件如果已经不存在，客户端会整源失败，
    // 所以顺序必须是「新包就位 → 新索引落盘」，旧的幽灵文件最后清掉。
    for (const name of names) {
      writeFileSync(join(packDir, name), readFileSync(join(OUT, name)));
    }
    for (const existing of readdirSync(packDir)) {
      if (!keep.has(existing)) rmSync(join(packDir, existing), { force: true });
    }
    const index = {
      version: '1',
      updatedAt: new Date().toISOString(),
      ...(upstream ? { upstream } : {}),
      packs: entries,
    };
    const indexPath = join(dir, 'index.json');
    // 原子替换：index.json 是客户端唯一入口，写到一半的索引比写坏的索引更难查
    writeFileSync(`${indexPath}.tmp`, `${JSON.stringify(index, null, 2)}\n`);
    renameSync(`${indexPath}.tmp`, indexPath);
    execFileSync(process.execPath, [BUILD_SHARDS, dir, '--format', FORMAT], { stdio: ['ignore', 'pipe', 'inherit'] });
  }
  return { mirrorName, packs: entries.length, skipped: false };
}

function main() {
  // 校验放在 main 里：测试会 import 本文件，顶层 process.exit 会把测试进程带走
  if (FORMAT !== 'jsonl' && FORMAT !== 'gz') {
    console.error(`❌ --format must be jsonl or gz (got ${FORMAT})`);
    process.exit(1);
  }
  if (!existsSync(MIRRORS_FILE)) {
    console.error(`❌ ${MIRRORS_FILE}: mirror map not found`);
    process.exit(1);
  }
  if (!existsSync(OUT)) {
    console.error(`❌ ${OUT}: sync output not found`);
    process.exit(1);
  }
  const map = readMirrorMap(MIRRORS_FILE);
  const files = readdirSync(OUT).filter((f) => f.endsWith('.json') && f !== 'report.json');
  /** @type {Map<string, Set<string>> | null} */
  let allowed = null;
  const reportPath = join(OUT, 'report.json');
  if (existsSync(reportPath)) {
    try {
      allowed = publishedPackIds(JSON.parse(readFileSync(reportPath, 'utf8')));
    } catch (err) {
      console.warn(`⚠ ${reportPath}: unusable report (${err.message}) — falling back to directory scan`);
    }
  }
  if (!allowed) {
    console.warn('⚠ no usable report.json: publishing every file found in --out (stale files included)');
  }
  const done = [];
  for (const [prefix, mirrorName] of map) {
    const result = publishOne(prefix, mirrorName, files, allowed ? (allowed.get(prefix) ?? new Set()) : null);
    done.push(result);
    if (result.skipped) {
      console.log(`${DRY ? '[dry-run] ' : ''}${mirrorName}: no packs for source "${prefix}" (sync produced none)`);
    } else {
      console.log(`${DRY ? '[dry-run] ' : ''}${mirrorName}: ${result.packs} packs from "${prefix}"`);
    }
  }
  const total = done.reduce((n, r) => n + r.packs, 0);
  console.log(`${DRY ? '[dry-run] ' : ''}${total} packs across ${done.length} mirror(s)`);
}

// 只在直接执行时跑：测试要 import `packFilesFor`，不能顺手把整个发布流程跑一遍
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
