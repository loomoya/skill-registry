#!/usr/bin/env node
/**
 * Pull practice material from upstream repos into catalog packs, through the
 * admission gate (scripts/lib/admission.mjs).
 *
 *   node scripts/catalog-sync.mjs --sources catalog-sources.json \
 *     --out /tmp/catalog-out --report /tmp/catalog-out/report.json
 *
 * Deliberately zero runtime dependencies: tarball fetch + tar extraction + a
 * small frontmatter reader. This is authoring tooling, not shipped runtime code.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { MAX_BODY, admitSkill, classifyLicense, dedupeKey, isExcludedPath, stripPersona, summarise } from './lib/admission.mjs';
import { DEFAULT_MAX_PER_PACK, splitSourcePacks } from './lib/buckets.mjs';
import { humanSteps } from './lib/steps.mjs';

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? dflt : args[i + 1];
};
const SOURCES = arg('sources', 'catalog-sources.json');
const OUT = arg('out', '/tmp/catalog-out');
const REPORT = arg('report', join(OUT, 'report.json'));
const WORK = arg('work', '/tmp/catalog-sync');
const LIMIT = Number(arg('limit-per-source', '400'));
const NO_BUCKETS = args.includes('--no-buckets');
const MAX_PER_PACK = Number(args.includes('--max-per-pack') ? args[args.indexOf('--max-per-pack') + 1] : DEFAULT_MAX_PER_PACK);
const ONLY = arg('only', '');

const sh = (cmd, argv, opts = {}) =>
  execFileSync(cmd, argv, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 128 * 1024 * 1024,
    ...opts,
  });

/**
 * HTTP/2 是 curl 的默认协商结果，但 GitHub 边缘在长连接上会返回
 * `HTTP/2 stream 1 was not closed cleanly: CANCEL (err 8)`——2026-12-26 在真机上
 * 第一次跑 nightly 就撞上：api.github.com 的 commits/main 直接失败，整个源 0 条，
 * 报告里只有一行 errors。强制 HTTP/1.1 并让 curl 自己重试，比在外面猜要不要重跑可靠。
 */
// `--retry` 只覆盖传输层的一小撮错误码；(18) transfer closed / (92) stream CANCEL
// 都是连接被中途掐断，必须 --retry-all-errors 才会自动重试。
const CURL_NET = ['--http1.1', '--retry', '4', '--retry-delay', '2', '--retry-all-errors'];

/**
 * API 响应先落盘再解析。直接把 curl 的 stdout 当 JSON 用，配合 `--retry-all-errors`
 * 会踩到一个很隐蔽的坑：传输中途断了，curl 已经把半截响应写进管道，重试成功后又写一遍，
 * 拼起来就是 `Bad control character in string literal in JSON at position 447904`——
 * 2026-12-26 的全量 sync 上 anthropic / davila7 / superpowers 三个源同时这么挂，
 * 而 curl 自己的退出码是 0。写到文件里，重试只会覆盖同一个文件，最后读到的必是完整响应。
 */
function apiGet(url) {
  const tmp = join(tmpdir(), `loomoya-api-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  try {
    sh('curl', ['-sSL', ...CURL_NET, '--max-time', '60', '-o', tmp, url]);
    return JSON.parse(readFileSync(tmp, 'utf8'));
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // 临时文件已经被清掉/没建起来，都不影响结果
    }
  }
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Minimal YAML frontmatter reader: scalars, quoted scalars, inline arrays, folded blocks. */
export function readFrontmatter(text) {
  if (!text.startsWith('---')) return { data: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: text };
  const raw = text.slice(3, end).replace(/^\n/, '');
  const body = text.slice(end + 4).replace(/^\n/, '');
  const data = {};
  let pending = null;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    if (/^\s+/.test(line) && pending) {
      data[pending] = `${data[pending] ?? ''} ${line.trim()}`.trim();
      continue;
    }
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, valueRaw] = m;
    let value = valueRaw.trim();
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      pending = key;
      data[key] = '';
      continue;
    }
    pending = null;
    if (/^\[.*\]$/.test(value)) {
      value = value.slice(1, -1).split(',').map((v) => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    } else {
      value = value.replace(/^['"]|['"]$/g, '');
    }
    data[key] = value;
  }
  return { data, body };
}

const slug = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

const firstHeading = (md) => (/^#\s+(.+)$/m.exec(md)?.[1] ?? '').trim();

const firstParagraph = (md) =>
  md
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !l.startsWith('|'))[0]
    ?.replace(/[*_`]/g, '')
    .slice(0, 200) ?? '';

const STOP_TOKENS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'your', 'when', 'how', 'use', 'using', 'rules', 'rule', 'guide', 'best', 'practices']);

/**
 * Weighted keywords: where a word appears says how much it means.
 *
 *   title   3  — "React Router v7" really is about react-router
 *   summary 2  — the one-line description the author chose
 *   body    1  — everything else (headings + first 1.5k chars)
 *
 * The same word seen in several places keeps its highest weight. Ranking in
 * `scoreSkill` already multiplies by `trigger.weight`, so weighting has to be
 * decided here, at ingest — a selector cannot invent relevance it was not given.
 */
export function weightedKeywords({ title = '', summary = '', body = '' } = {}) {
  const weights = new Map();
  const take = (text, weight) => {
    for (const tok of String(text ?? '').toLowerCase().split(/[^a-z0-9+#.]+/)) {
      if (tok.length < 3 || STOP_TOKENS.has(tok)) continue;
      if ((weights.get(tok) ?? 0) >= weight) continue;
      weights.set(tok, weight);
    }
  };
  take(title, 3);
  take(summary, 2);
  take(String(body ?? '').slice(0, 1500), 1);
  return [...weights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([value, weight]) => ({ value, weight }));
}

const keywordTriggers = (parts) =>
  weightedKeywords(parts).map(({ value, weight }) => ({ kind: 'keyword', value, weight }));

function pathTriggers(globs) {
  const list = Array.isArray(globs) ? globs : String(globs ?? '').split(',');
  return list
    .map((g) => g.trim())
    .filter((g) => g && g !== '**' && g !== '**/*')
    .slice(0, 4)
    .map((g) => ({ kind: 'path', value: g }));
}

/**
 * Cut an over-long body but say so in the text. A silently half-copied skill is
 * worse than a short one: the reader trusts it and the model follows the first
 * half of a procedure whose second half was removed.
 */
function clampBody(body, tag) {
  const text = String(body ?? '');
  if (text.length <= MAX_BODY) return text;
  const marker = `\n\n[truncated: ${text.length} characters in the original — full text at ${tag}]`;
  return `${text.slice(0, Math.max(0, MAX_BODY - marker.length))}${marker}`;
}

function adaptSkillsMd({ file, rel, sourceId, commit }) {
  const text = readFileSync(file, 'utf8');
  const { data, body } = readFrontmatter(text);
  const name = data.name || firstHeading(body) || rel.split('/').slice(-2)[0];
  const summary = String(data.description || firstParagraph(body)).slice(0, 300);
  return [{
    id: `${sourceId}.${slug(name)}`,
    kind: 'skill',
    version: '0.1.0',
    origin: 'imported',
    tier: 'imported',
    title: name,
    summary,
    body: clampBody(body, `${sourceId}@${String(commit).slice(0, 8)}:${rel}`),
    triggers: [
      ...keywordTriggers({ title: name, summary, body }),
      ...pathTriggers(data.globs || data.paths || ''),
    ],
    steps: [],
    provenance: { source: sourceId, repo: null, commit, path: rel },
  }];
}

function adaptInstructionsMd({ file, rel, sourceId, commit }) {
  const text = readFileSync(file, 'utf8');
  const { data, body } = readFrontmatter(text);
  const title = firstHeading(body) || data.description || rel.split('/').pop();
  const summary = String(data.description || firstParagraph(body)).slice(0, 300);
  return [{
    id: `${sourceId}.${slug(rel.replace(/\.instructions\.md$/, ''))}`,
    kind: 'skill',
    version: '0.1.0',
    origin: 'imported',
    tier: 'imported',
    title: `${title}`.slice(0, 120),
    summary,
    body: clampBody(body, `${sourceId}@${String(commit).slice(0, 8)}:${rel}`),
    triggers: [
      ...keywordTriggers({ title, summary, body }),
      ...pathTriggers(data.applyTo || data.globs || ''),
    ],
    steps: [],
    provenance: { source: sourceId, repo: null, commit, path: rel },
  }];
}

function adaptCursorMdc({ file, rel, sourceId, commit }) {
  const text = readFileSync(file, 'utf8');
  const { data, body } = readFrontmatter(text);
  const base = rel.split('/').pop().replace(/\.mdc$/, '');
  const name = data.description ? base : base;
  const summary = String(data.description || firstParagraph(body) || base).slice(0, 300);
  return [{
    id: `${sourceId}.${slug(base)}`,
    kind: 'skill',
    version: '0.1.0',
    origin: 'imported',
    tier: 'imported',
    title: base.replace(/[-_]/g, ' '),
    summary,
    body: clampBody(body, `${sourceId}@${String(commit).slice(0, 8)}:${rel}`),
    triggers: [
      ...keywordTriggers({ title: base, summary, body }),
      ...pathTriggers(data.globs || ''),
    ],
    steps: [],
    provenance: { source: sourceId, repo: null, commit, path: rel },
  }];
}

const ADAPTERS = {
  'skills-md': { match: (p) => p.endsWith('/SKILL.md') || p === 'SKILL.md', adapt: adaptSkillsMd },
  'instructions-md': { match: (p) => p.endsWith('.instructions.md'), adapt: adaptInstructionsMd },
  'cursor-mdc': { match: (p) => p.endsWith('.mdc'), adapt: adaptCursorMdc },
};

const sourceIdSafe = (source) => sourcePackId(source);

function toCatalogSkill(sk, sourceId, commit) {
  const paths = sk.triggers.filter((t) => t.kind === 'path');
  const keywords = sk.triggers.filter((t) => t.kind === 'keyword').slice(0, 8);
  const example = sk.summary.slice(0, 160) || sk.title;
  return {
    kind: 'skill',
    id: sk.id,
    version: '0.1.0',
    status: 'active',
    description: (sk.summary || sk.title).slice(0, 400),
    triggers: [
      ...keywords.map((t) => ({ kind: 'keyword', value: t.value, ...(t.weight ? { weight: t.weight } : {}) })),
      ...paths.map((t) => ({ kind: 'path', value: t.value, glob: t.value })),
      { kind: 'domain', value: sourceId },
      { kind: 'tag', value: 'imported' },
      { kind: 'example', value: example },
    ],
    inputs: [],
    outputs: [],
    steps: humanSteps(sk.body),
    provides: [],
    needs: [],
    scripts: [],
    sourceRefs: [{
      protocol: 'https://github.com/',
      file: `${sk.provenance.repo}/blob/${commit}/${sk.provenance.path.replace(/^[^/]+\//, '')}`,
    }],
    fixtures: { exampleQuery: example },
    flags: sk.flags ?? [],
    bounded: sk.bounded,
  };
}

/**
 * 大仓库的 tarball 会超过单次超时：davila7/claude-code-templates 是 60 MB，
 * 在 180 s 里只下到 24 MB，整个源被判失败（真机踩到）。这里把上限提到 10 分钟，
 * 并用 `-C -` 续传 —— 重跑时从断点继续，而不是每次都从 0 开始。
 */
function downloadTarball(url, dest) {
  // 几十 MB 的仓库在慢链路上单次跑不完（60 MB / 180 s 只到 24 MB）：每轮续传最多 10 分钟，最多 4 轮。
  // 每轮失败都只是「这次没下完」，不是「源不可用」——只有 4 轮都失败才抛。
  const attempts = 4;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      sh('curl', ['-sSL', ...CURL_NET, '--max-time', '600', '-C', '-', '-o', dest, url]);
      return;
    } catch (err) {
      if (i === attempts) throw err;
    }
  }
}

function sourcePackId(source) {
  return source.packId ?? source.id;
}

function processSource(source, report) {
  const commit = apiGet(`https://api.github.com/repos/${source.repo}/commits/${source.branch ?? 'main'}`).sha;
  const dir = join(WORK, source.id, commit.slice(0, 10));
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, 'src.tar.gz');
  const tarballUrl = `https://codeload.github.com/${source.repo}/tar.gz/${commit}`;
  if (!existsSync(tarball)) downloadTarball(tarballUrl, tarball);
  const extract = join(dir, 'src');
  const extractedMark = join(dir, '.extracted');
  if (!existsSync(extractedMark)) {
    // 只用「目录存在」判断解压过会踩坑：上次失败会留下一个空目录，下一次跑就跳过解压，
    // 把一个空的源当成「上游本来没内容」——报告里 errors 还是空的（真机踩到）。
    // 所以用完成标记，解压前先清空。
    rmSync(extract, { recursive: true, force: true });
    mkdirSync(extract, { recursive: true });
    try {
      sh('tar', ['-xzf', tarball, '-C', extract]);
    } catch {
      // 续传接坏了或包不完整：删掉重下再解，而不是把一个坏包当成「源不可用」
      rmSync(extract, { recursive: true, force: true });
      rmSync(tarball, { force: true });
      mkdirSync(extract, { recursive: true });
      downloadTarball(tarballUrl, tarball);
      sh('tar', ['-xzf', tarball, '-C', extract]);
    }
    writeFileSync(extractedMark, '');
  }
  const root = join(extract, readdirSync(extract).find((d) => !d.startsWith('.')) ?? '');
  const files = walk(root);
  if (files.length === 0) {
    // 空源必须是错误，不能是一个「admitted: 0」的成功
    report.errors.push(`${source.id}: extracted 0 files — refusing to report an empty source as success`);
    return;
  }

  const repoLicenseRaw = (() => {
    const f = files.find((p) => /^\/(LICENSE|LICENSE\.md|LICENSE\.txt|COPYING)$/i.test(p.slice(root.length)));
    return f ? readFileSync(f, 'utf8') : '';
  })();
  const repoLicense = classifyLicense(source.license ?? '') ?? classifyLicense(repoLicenseRaw);

  const adapters = source.adapters.map((a) => ADAPTERS[a]).filter(Boolean);
  const seen = new Set();
  const decisions = [];
  const admitted = [];
  let scanned = 0;

  for (const file of files) {
    const rel = posix.join(source.id, relative(root, file).split('\\').join('/'));
    if (isExcludedPath(rel, source.excludePaths)) {
      report.skipped.push({ source: source.id, path: rel });
      continue;
    }
    const adapter = adapters.find((a) => a.match(rel));
    if (!adapter) continue;
    scanned += 1;
    if (scanned > LIMIT) {
      report.notes.push(`${source.id}: hit --limit-per-source ${LIMIT}, ${files.length} files scanned`);
      break;
    }
    let skills;
    try {
      skills = adapter.adapt({ file, rel, sourceId: source.id, commit });
    } catch (err) {
      report.errors.push(`${source.id}:${rel}: ${err.message}`);
      continue;
    }
    for (const skill of skills) {
      skill.provenance.repo = source.repo;
      const clean = stripPersona(skill.body);
      skill.body = clean.body;
      if (clean.stripped) skill.flags = [...(skill.flags ?? []), 'persona-stripped'];
      const skillLicensePath = skill.provenance.path.replace(/\/[^/]+$/, '/LICENSE.txt');
      const abs = join(root, skill.provenance.path.slice(source.id.length + 1));
      const sibling = [
        join(abs, '..', 'LICENSE.txt'),
        join(abs, '..', 'LICENSE'),
      ].find((p) => existsSync(p));
      const skillLicense = sibling ? readFileSync(sibling, 'utf8') : '';
      const key = dedupeKey(skill);
      const decision = admitSkill({
        skill,
        source: { ...source, commit },
        repoLicense,
        skillLicense,
        seenKeys: [...seen],
      });
      if (decision.status === 'admitted') seen.add(key);
      decisions.push({ source: source.id, id: skill.id, path: skill.provenance.path, ...decision });
      if (decision.status === 'admitted') admitted.push({ ...skill, bounded: decision.bounded });
    }
  }

  // 包级 intent 信号必须在源清单里手写：机械取前 N 个关键词会让包对任何查询都
  // 得 0 分（真机踩到 copilot 包 399 条资产全不可达）。没写就是空数组，宁可不匹配，
  // 也不要用「自动生成」假装它可用。
  const intentTokens = Array.isArray(source.intentSignals) ? source.intentSignals.slice(0, 12) : [];

  const pack = {
    id: sourcePackId(source),
    name: source.title ?? source.repo,
    version: '0.1.0',
    description: `Imported from ${source.repo}@${commit.slice(0, 8)} (${repoLicense ?? 'unknown licence'}). ${admitted.length} skills admitted by the gate.`,
    source: `https://github.com/${source.repo}`,
    signals: { strong: [], weak: [] },
    intentSignals: { strong: intentTokens },
    weights: {},
    minStrongSignals: 1,
    skills: admitted.map((sk) => toCatalogSkill(sk, sourceIdSafe(source), commit)),
    guards: [],
    agents: [],
  };
  pack.upstream = { repo: source.repo, commit, fetchedAt: new Date().toISOString() };
  pack.tier = source.trust === 'auto' ? 'imported' : 'quarantined';
  // 拆包：一个源几十上百条塞进一个文件，分片就只能切出一片大文件，
  // 客户端问什么都得整片拉。按主题桶拆包后，分片才有颗粒度。
  const packs = NO_BUCKETS ? [pack] : splitSourcePacks(pack, { maxPerPack: MAX_PER_PACK });
  return { packs, pack, decisions, scanned, repoLicense, commit };
}

function main() {
  const cfg = JSON.parse(readFileSync(SOURCES, 'utf8'));
  mkdirSync(OUT, { recursive: true });
  mkdirSync(WORK, { recursive: true });
  const report = { generatedAt: new Date().toISOString(), sources: [], notes: [], errors: [], skipped: [], decisions: [] };
  const packs = [];
  const allDecisions = [];

  // `--only nosuchsource` 以前什么都不做、exit 0：拼错源名等于静默跳过整轮同步。
  if (ONLY) {
    const wanted = ONLY.split(',').map((id) => id.trim()).filter(Boolean);
    const known = new Set(cfg.sources.map((source) => source.id));
    const unknown = wanted.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      console.error(`Unknown source id(s): ${unknown.join(', ')}`);
      console.error(`Known: ${[...known].join(', ')}`);
      process.exitCode = 1;
      return;
    }
  }

  for (const source of cfg.sources) {
    if (ONLY && !ONLY.split(',').includes(source.id)) continue;
    try {
      // 先清掉这个源上一轮留下的包。`--out` 常指向仓库里的目录（workflow 用
      // `registry/packs-imported`），checkout 会把旧包一起带回来；桶一旦重排
      // （`<源>.javascript` → `<源>.docs`），没人负责删旧文件，旧桶就会跟着被发布。
      for (const stale of readdirSync(OUT)) {
        if (stale.startsWith(`${source.id}.`) && stale.endsWith('.json') && !stale.endsWith('.report.json')) {
          rmSync(join(OUT, stale), { force: true });
        }
      }
      const { packs: sourcePacks, pack, decisions, scanned, repoLicense, commit } = processSource(source, report);
      report.sources.push({
        id: source.id,
        repo: source.repo,
        commit,
        license: repoLicense,
        trust: source.trust,
        filesMatched: scanned,
        excluded: report.skipped.filter((x) => x.source === source.id).length,
        admitted: pack.skills.length,
        bounded: pack.skills.filter((s) => s.bounded).length,
        packs: sourcePacks.map((p) => ({ id: p.id, skills: p.skills.length })),
        summary: summarise(decisions),
      });
      report.decisions.push(...decisions);
      allDecisions.push(...decisions);
      for (const sourcePack of sourcePacks) {
        if (!sourcePack.skills?.length) continue;
        packs.push(sourcePack);
        writeFileSync(
          join(OUT, `${sourcePack.id}@${sourcePack.version}.json`),
          `${JSON.stringify(sourcePack, null, 1)}\n`,
        );
      }
    } catch (err) {
      report.errors.push(`${source.id}: ${err.message}`);
    }
  }

  report.totals = {
    sources: report.sources.length,
    packs: packs.length,
    admitted: allDecisions.filter((d) => d.status === 'admitted').length,
    quarantined: allDecisions.filter((d) => d.status === 'quarantined').length,
    rejected: allDecisions.filter((d) => d.status === 'rejected').length,
    skipped: report.skipped.length,
    bounded: allDecisions.filter((d) => d.status === 'admitted' && d.bounded).length,
  };
  report.totals.summary = summarise(allDecisions);
  writeFileSync(REPORT, `${JSON.stringify(report, null, 1)}\n`);

  console.log(JSON.stringify({
    packs: packs.map((p) => ({ id: p.id, skills: p.skills.length })),
    totals: report.totals,
    errors: report.errors,
  }, null, 1));

  // 源级错误必须让作业变红。以前 errors 只写进报告、进程仍然 exit 0：夜间同步一个源
  // 都没拉到，job 是绿的，PR 因无 diff 被跳过，没人知道 catalog 已经停更。
  // 只在「一条都没抓到」或「有源报错」时失败；单条技能被拒是正常准入结果，不算错误。
  if (report.errors.length > 0) {
    console.error(
      `\n${report.errors.length} source-level error(s) — failing so a stalled sync cannot look green.`,
    );
    process.exitCode = 1;
  }
}

main();
