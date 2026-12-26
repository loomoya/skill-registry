/**
 * Turn an imported markdown body into advisory steps.
 *
 * A SKILL.md is structured prose: `##` sections are the actual procedure. The
 * first version of this kept only the first 6 sections at 220 characters each,
 * which for the median upstream skill (≈8.5 KB, a dozen sections) meant the
 * catalog shipped roughly one fifth of the text while the report still said
 * "admitted" — a number that looks fine and content that is not.
 *
 * So: keep up to 20 sections at 400 characters each, and when sections are
 * dropped, say so in the payload instead of ending mid-procedure.
 */
export const DEFAULT_MAX_SECTIONS = 20;
export const DEFAULT_MAX_CHARS = 400;

export function humanSteps(body, options = {}) {
  const maxSections = Number(options.maxSections ?? DEFAULT_MAX_SECTIONS);
  const maxChars = Number(options.maxChars ?? DEFAULT_MAX_CHARS);
  const chunks = [];
  const lines = String(body ?? '').split('\n');
  let head = '';
  let buf = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (!text && !head) return;
    const prompt = `${head ? `${head} — ` : ''}${text.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim()}`.slice(0, maxChars);
    if (prompt) chunks.push({ type: 'human', prompt });
    buf = [];
  };
  for (const line of lines) {
    const h = /^#{2,4}\s+(.+)$/.exec(line);
    if (h) {
      flush();
      head = h[1].trim();
      continue;
    }
    buf.push(line);
  }
  flush();

  const kept = chunks.slice(0, maxSections).map((c, i) => ({ id: `note-${i + 1}`, type: c.type, prompt: c.prompt }));
  const dropped = chunks.length - kept.length;
  if (dropped > 0) {
    kept.push({
      id: `note-${kept.length + 1}`,
      type: 'human',
      prompt: `[truncated: ${dropped} more section(s) in the upstream document — open sourceRefs for the full text]`,
      truncated: true,
    });
  }
  return kept;
}
