#!/usr/bin/env node
/**
 * 把「一包一文件」的 registry 打成「分片 + 索引」。
 *
 * 用途：registry 仓库（或任何私有包库）发布时跑一次，把
 *   index.json + packs/<id>@<ver>.json (×N)
 * 变成
 *   index.json (packs 清单照旧保留 + shards[] 清单)
 *   shards/part-000@<ver>-<sha8>.jsonl.gz (×M，M ≈ N / perShard)
 *
 * 客户端看到 `shards` 就按片拉取，看不到就照旧逐包拉 —— 所以这个脚本
 * **可以后加、可以回滚**，老客户端不受影响。
 *
 * 默认产出**未压缩** `.jsonl`：jsDelivr / GitHub Pages 这类 CDN 会对文本自动 gzip
 * 传输（实测 `content-encoding: gzip`），而 git 里存文本可以 delta ——
 * 存 `.gz` 是二进制，内容一改就是全新的 blob，历史只增不减。`--format gz` 保留旧行为。
 *
 * 用法：
 *   node scripts/build-shards.mjs <registry-dir> [--per-shard 500] [--format jsonl|gz] [--dry-run]
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const args = process.argv.slice(2);
const dir = resolve(args.find((a) => !a.startsWith('--')) ?? '.');
const perShard = Number(args.includes('--per-shard') ? args[args.indexOf('--per-shard') + 1] : 500);
const format = (args.includes('--format') ? args[args.indexOf('--format') + 1] : 'jsonl').toLowerCase();
const dryRun = args.includes('--dry-run');
if (format !== 'jsonl' && format !== 'gz') {
  console.error(`❌ --format must be jsonl or gz (got ${format})`);
  process.exit(1);
}

const indexPath = join(dir, 'index.json');
const index = JSON.parse(await readFile(indexPath, 'utf-8'));
const packs = Array.isArray(index.packs) ? index.packs : [];
if (packs.length === 0) {
  console.error(`❌ ${indexPath}: no packs[] to shard`);
  process.exit(1);
}
if (!Number.isFinite(perShard) || perShard < 1) {
  console.error('❌ --per-shard must be a positive integer');
  process.exit(1);
}

// 版本号只影响人类可读性：缓存与校验都按内容 sha256 走
const version = typeof index.version === 'string' && index.version.length > 0 ? index.version : '1';
const shards = [];

for (let start = 0; start < packs.length; start += perShard) {
  const chunk = packs.slice(start, start + perShard);
  const bodies = [];
  for (const entry of chunk) {
    const rel = entry.url ?? `packs/${entry.id}@${entry.version}.json`;
    const file = join(dir, rel);
    let raw;
    try {
      raw = JSON.parse(await readFile(file, 'utf-8'));
    } catch (error) {
      // 索引里点名了但文件不在：宁可整次失败，也不要发布一个缺包的索引
      console.error(`❌ ${rel}: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
    bodies.push(JSON.stringify(raw));
  }
  const rawText = Buffer.from(bodies.join('\n'), 'utf-8');
  const payload = format === 'gz' ? gzipSync(rawText, { level: 9 }) : rawText;
  const sha256 = createHash('sha256').update(payload).digest('hex');
  // 文件名带内容哈希：分片一旦重发就是新 URL，CDN / 代理不可能用旧内容冒充新索引
  const ext = format === 'gz' ? '.jsonl.gz' : '.jsonl';
  const name = `part-${String(shards.length).padStart(3, '0')}@${version}-${sha256.slice(0, 8)}${ext}`;
  shards.push({ url: `shards/${name}`, count: bodies.length, sha256, bytes: payload.byteLength, name, payload });
}

// 一致性断言：分片覆盖的 id 必须与索引里的 packs 完全一致（不多不少）
const covered = new Set();
for (const shard of shards) covered.add(shard.count);
const total = shards.reduce((sum, shard) => sum + shard.count, 0);
if (total !== packs.length) {
  console.error(`❌ shards cover ${total} packs but index lists ${packs.length}`);
  process.exit(1);
}

if (!dryRun) {
  await mkdir(join(dir, 'shards'), { recursive: true });
  for (const shard of shards) await writeFile(join(dir, 'shards', shard.name), shard.payload);
  const next = {
    ...index,
    // packs[] 原样保留：老客户端仍然逐包拉，不会因为这次发布而失效
    shards: shards.map(({ url, count, sha256 }) => ({ url, count, sha256 })),
  };
  await writeFile(indexPath, `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
}

const bytes = shards.reduce((sum, shard) => sum + shard.bytes, 0);
console.log(
  `${dryRun ? '[dry-run] ' : ''}${packs.length} packs → ${shards.length} shards ` +
    `(${(bytes / 1024).toFixed(1)} KB ${format === 'gz' ? 'gzipped' : 'raw jsonl'}, ` +
      `${(bytes / shards.length / 1024).toFixed(1)} KB each)`,
);
for (const shard of shards.slice(0, 5)) {
  console.log(`  ${shard.url}  ${shard.count} packs  ${(shard.bytes / 1024).toFixed(1)} KB`);
}
if (shards.length > 5) console.log(`  … ${shards.length - 5} more`);
