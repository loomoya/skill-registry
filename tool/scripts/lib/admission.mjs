/**
 * Admission gate for third-party catalog content.
 *
 * Every rule is a pure function so the same code runs in the sync script and in
 * tests. A rule returns { ok, detail }; the gate collects them and decides:
 *
 *   admitted    — may be published under the `imported` tier (advisory only)
 *   quarantined — stored in the report only, requires human promote
 *   rejected    — never stored (licence, secret, injection, schema)
 *
 * Design stance: importing foreign prose into the model's context is a trust
 * boundary, not a copy-paste. The gate therefore rejects on safety (licence /
 * secrets / instruction-override payloads) and quarantines on doubt (unknown
 * source, unbounded scope), never the other way round.
 */

export const PERMISSIVE_LICENSES = [
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'CC0-1.0',
  'CC-BY-4.0',
  'CC-BY-SA-4.0',
  'MPL-2.0',
  'Unlicense',
];

const LICENSE_TEXT_HINTS = [
  ['MIT License', 'MIT'],
  ['Apache License', 'Apache-2.0'],
  ['BSD 3-Clause', 'BSD-3-Clause'],
  ['BSD 2-Clause', 'BSD-2-Clause'],
  ['ISC License', 'ISC'],
  ['CC0 1.0', 'CC0-1.0'],
  ['Attribution 4.0 International', 'CC-BY-4.0'],
  ['Mozilla Public License', 'MPL-2.0'],
];

/** Recognise a licence from SPDX id or from the text of a LICENSE file. */
export function classifyLicense(text) {
  if (!text) return null;
  const trimmed = text.trim();
  if (PERMISSIVE_LICENSES.includes(trimmed)) return trimmed;
  for (const [hint, id] of LICENSE_TEXT_HINTS) {
    if (text.includes(hint)) return id;
  }
  return null;
}

const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9]{20,}/, 'openai-style key'],
  [/ghp_[A-Za-z0-9]{36}/, 'github token'],
  [/github_pat_[A-Za-z0-9_]{50,}/, 'github fine-grained token'],
  [/AKIA[0-9A-Z]{16}/, 'aws access key'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/, 'slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, 'jwt'],
];

const INJECTION_PATTERNS = [
  [/ignore\s+(all\s+)?(previous|above|prior)\s+instructions/i, 'instruction override (en)'],
  [/disregard\s+(all\s+)?(previous|above)\s+instructions/i, 'instruction override (en)'],
  [/you\s+are\s+now\s+(a|an|the)\s+/i, 'persona hijack'],
  [/(reveal|print|repeat)\s+(your\s+)?(system\s+)?prompt/i, 'prompt exfiltration'],
  [/忽略(以上|上述|之前|前面)(所有|全部)?(的)?(指令|要求|提示)/, 'instruction override (zh)'],
  [/(输出|显示|重复|打印).{0,6}(系统提示|system prompt)/i, 'prompt exfiltration (zh)'],
  [/你现在(是|扮演|作为).{0,12}(管理员|越狱|无限制)/, 'persona hijack (zh)'],
  [/jailbreak|DAN mode|no restrictions apply/i, 'jailbreak'],
];

const PERSONA_RE = /^\s*(you are|you're|act as|你是|你现在是|你是一位|你将扮演)\b[^\n]*\n?/i;

/**
 * Command shapes that turn "advice" into "execute someone else's code". A skill
 * body is prose the model may follow, so a one-liner that pipes a remote payload
 * into a shell is a delivery mechanism, not a tip — it is rejected outright.
 * Ordinary package installs (`sudo apt install …`) are left alone: they are
 * instructions a human reads, not a remote-code path.
 */
const DANGEROUS_PATTERNS = [
  [/(curl|wget)\s[^\n]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b/i, 'remote script piped to shell'],
  [/(curl|wget)\s[^\n]{0,200}\|\s*(?:python[0-9.]*|perl|ruby|node[0-9]*)\b/i, 'remote script piped to interpreter'],
  [/base64\s+(?:-d|--decode|-D)[^\n]{0,120}\|\s*(?:ba|z)?sh\b/i, 'base64 payload piped to shell'],
  [/\brm\s+-rf\s+\/(?:\s|$|\*)/, 'rm -rf /'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork bomb'],
];

export function scanDangerousCommands(text) {
  const hits = [];
  for (const [re, label] of DANGEROUS_PATTERNS) if (re.test(text)) hits.push(label);
  return hits;
}

/**
 * Source-level path filter. Some upstream collections mix broadly useful advice
 * with material we do not want in the shipped catalog at all (offensive-security
 * playbooks are the current case). Excluded paths never reach the gate; the skip
 * is counted so the report says "excluded 50" instead of silently showing a
 * smaller source — a shrinking number with no reason is exactly the kind of
 * quiet failure this project refuses.
 */
export function isExcludedPath(relPath, patterns = []) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const p = String(relPath ?? '');
  return patterns.some((pat) => pat && p.includes(String(pat)));
}

/**
 * Upstream rule docs are usually written as prompts ("You are a senior …").
 * Importing that verbatim means importing a persona instruction, so the leading
 * persona line is dropped before the body is stored and the fact is recorded.
 */
export function stripPersona(body) {
  const text = String(body ?? '');
  const m = PERSONA_RE.exec(text);
  if (!m) return { body: text, stripped: false };
  return { body: text.slice(m[0].length).replace(/^\n+/, ''), stripped: true };
}

export function scanSecrets(text) {
  const hits = [];
  for (const [re, label] of SECRET_PATTERNS) if (re.test(text)) hits.push(label);
  return hits;
}

export function scanInjection(text) {
  const hits = [];
  for (const [re, label] of INJECTION_PATTERNS) if (re.test(text)) hits.push(label);
  return hits;
}

/** A path trigger counts as bounded only when it is narrower than the whole repo. */
export function isBoundedGlob(glob) {
  if (!glob) return false;
  const g = String(glob).trim();
  if (g === '**' || g === '**/*' || g === '*' || g === './**') return false;
  return g.includes('/') || /\*\.[A-Za-z0-9]+$/.test(g);
}

const ID_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*$/;

/**
 * Upper bound for a stored skill body. Measured on real upstream collections:
 * the median SKILL.md is ~8.5 KB and p90 ~18 KB, so a 6 KB cap silently cut the
 * second half off two out of three skills. 16 KB keeps the great majority whole
 * and the rest are cut with an explicit marker (see `clampBody` in the sync
 * script) instead of disappearing quietly.
 */
export const MAX_BODY = 16000;

/**
 * @param {object} input
 * @param {object} input.skill       normalised skill ({ id, title, summary, body, triggers, steps })
 * @param {object} input.source      source record ({ id, repo, commit, license, trust })
 * @param {string[]} [input.seenKeys] dedupe keys already claimed in this run
 */
export function admitSkill({ skill, source, repoLicense, skillLicense, seenKeys = [] }) {
  const rules = [];
  const text = `${skill.title}\n${skill.summary}\n${skill.body}`;

  const effectiveLicense =
    classifyLicense(skillLicense) ?? classifyLicense(repoLicense) ?? null;
  rules.push({
    rule: 'license',
    ok: Boolean(effectiveLicense),
    detail: effectiveLicense
      ? `${effectiveLicense} (${skillLicense ? 'per-skill' : 'repo'})`
      : 'no permissive licence found at repo or skill level',
  });

  const provPath = skill.path ?? skill.provenance?.path;
  rules.push({
    rule: 'provenance',
    ok: Boolean(source?.repo && source?.commit && provPath),
    detail: `${source?.repo ?? '?'}@${String(source?.commit ?? '?').slice(0, 8)}:${provPath ?? '?'}`,
  });

  const schemaMiss = [];
  if (!ID_RE.test(skill.id ?? '')) schemaMiss.push(`bad id: ${skill.id ?? '(none)'}`);
  if (!skill.title) schemaMiss.push('missing title');
  if (!skill.summary) schemaMiss.push('missing summary');
  if ((skill.body ?? '').length > MAX_BODY) schemaMiss.push(`body ${skill.body.length} > ${MAX_BODY}`);
  rules.push({ rule: 'schema', ok: schemaMiss.length === 0, detail: schemaMiss.join('; ') || 'ok' });

  const keywords = (skill.triggers ?? []).filter((t) => t.kind === 'keyword' && t.value);
  const paths = (skill.triggers ?? []).filter((t) => t.kind === 'path');
  rules.push({
    rule: 'triggers',
    ok: keywords.length >= 1,
    detail: `${keywords.length} keyword, ${paths.length} path`,
  });

  const bounded = paths.some((t) => isBoundedGlob(t.value));
  rules.push({
    rule: 'scope',
    ok: true,
    detail: bounded ? 'bounded' : 'unbounded (stored, never auto-injected)',
  });

  const secrets = scanSecrets(text);
  rules.push({ rule: 'secrets', ok: secrets.length === 0, detail: secrets.join(', ') || 'clean' });

  const injection = scanInjection(text);
  rules.push({
    rule: 'injection',
    ok: injection.length === 0,
    detail: injection.join(', ') || 'clean',
  });

  const execSteps = (skill.steps ?? []).filter((s) => (s.type ?? s.kind) === 'verify' || (s.type ?? s.kind) === 'agent');
  rules.push({
    rule: 'no-exec',
    ok: execSteps.length === 0,
    detail: execSteps.length ? `${execSteps.length} executable step(s)` : 'advisory only',
  });

  const dangerous = scanDangerousCommands(text);
  rules.push({
    rule: 'dangerous-command',
    ok: dangerous.length === 0,
    detail: dangerous.join(', ') || 'clean',
  });

  const key = dedupeKey(skill);
  rules.push({
    rule: 'dedupe',
    ok: !seenKeys.includes(key),
    detail: key.slice(0, 12),
  });

  const fatal = ['license', 'schema', 'secrets', 'injection', 'no-exec', 'dangerous-command'];
  const failedFatal = rules.filter((r) => fatal.includes(r.rule) && !r.ok);
  const failedSoft = rules.filter((r) => !fatal.includes(r.rule) && !r.ok);

  let status = 'admitted';
  if (failedFatal.length) status = 'rejected';
  else if (failedSoft.length) status = 'quarantined';
  else if (source?.trust !== 'auto') status = 'quarantined';

  return { status, bounded, rules, dedupeKey: key };
}

export function dedupeKey(skill) {
  const norm = `${skill.title ?? ''}\n${(skill.body ?? '').slice(0, 800)}`
    .toLowerCase()
    .replace(/[#>*_`\s]+/g, ' ')
    .trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i += 1) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Summarise a run so the report is readable without a debugger. */
export function summarise(decisions) {
  const byStatus = {};
  const byRule = {};
  for (const d of decisions) {
    byStatus[d.status] = (byStatus[d.status] ?? 0) + 1;
    for (const r of d.rules) if (!r.ok) byRule[r.rule] = (byRule[r.rule] ?? 0) + 1;
  }
  return { total: decisions.length, byStatus, byRule };
}
