/**
 * 把「一个源一个巨包」拆成「按主题分的小包」。
 *
 * 为什么必须拆：分片的粒度是 **包**。一个源 399 条都塞进同一个 pack 时，
 * 分片只能切出一片几百 KB 的文件，客户端无论问什么都要整片拉下来；
 * 按主题桶拆包之后，分片才有颗粒度（每片十几 KB），将来按桶取才有意义。
 *
 * 三条约束：
 *   1. **不丢条目**：拆完的包合起来必须与拆前逐条相同（测试盯着）。
 *   2. **不分叉**：分桶只决定「放进哪个文件」，不改 skill 本体。
 *   3. **宁可粗，不可错**：一条规则能同时算前端和后端时，按词表的先后取更具体的那个；
 *      实在认不出来的进 `general`，不硬猜。
 */

/**
 * 桶表：越具体的词放越前（同分时靠前者胜）。id 会进包 id，只能用 [a-z0-9-]。
 *
 * `weak` 是「正文里出现也不算数」的词：它们在任何一段工程话里都会顺带出现
 * （`test your changes` / `call the API` / `the model`），只凭它就分桶会把
 * `blender-python-addon`（正文写着 "test the addon"）分进 testing 桶。
 * weak 词只在标题或关键词里命中才算 —— 那里出现才是「这条 skill 讲的就是它」。
 */
export const BUCKETS = [
  { id: 'react', words: ['react', 'next.js', 'nextjs', 'remix', 'jsx', 'tsx', 'react native'] },
  { id: 'vue', words: ['vue', 'nuxt', 'pinia', 'vuex'] },
  { id: 'angular', words: ['angular', 'rxjs', 'ngrx'] },
  { id: 'svelte', words: ['svelte', 'sveltekit'] },
  { id: 'frontend', words: ['frontend', 'front-end', 'tailwind', 'scss', 'astro', 'vite'], weak: ['css', 'html', 'ui', 'design system'] },
  { id: 'typescript', words: ['typescript', 'tsconfig'] },
  // bodyWeak：这些桶的主题词在正文里出现常常只是「这条 skill 用什么装 / 跑」
  // （`npm install` / `pip install` / `go run` / `express server`），不足以定性。
  { id: 'javascript', words: ['javascript', 'node.js', 'nodejs', 'npm', 'pnpm', 'eslint'], bodyWeak: true },
  { id: 'python', words: ['python', 'pandas', 'pyspark', 'django', 'flask', 'fastapi', 'pytest', 'poetry', 'jupyter'], bodyWeak: true },
  { id: 'go', words: ['golang', 'go', 'goroutine', 'gin', 'cobra'], bodyWeak: true },
  { id: 'rust', words: ['rust', 'cargo', 'tokio'] },
  { id: 'java', words: ['java', 'jvm', 'spring', 'maven', 'gradle', 'hibernate'] },
  { id: 'kotlin', words: ['kotlin', 'coroutines'] },
  { id: 'swift', words: ['swift', 'swiftui', 'xcode'] },
  { id: 'dotnet', words: ['.net', 'dotnet', 'c#', 'csharp', 'wpf', 'blazor', 'asp.net', 'unity'] },
  { id: 'php', words: ['php', 'laravel', 'symfony'] },
  { id: 'ruby', words: ['ruby', 'rails', 'rspec'] },
  { id: 'scala', words: ['scala', 'akka', 'spark'] },
  { id: 'cpp', words: ['c++', 'cpp', 'cmake', 'qt'] },
  { id: 'mobile', words: ['android', 'ios', 'flutter', 'swiftui', 'jetpack'], weak: ['mobile'] },
  { id: 'backend', words: ['backend', 'back-end', 'graphql', 'microservice', 'grpc', 'express', 'nest.js', 'nestjs'], weak: ['api', 'rest', 'server'], bodyWeak: true },
  { id: 'data', words: ['sql', 'database', 'postgres', 'postgresql', 'mysql', 'mongodb', 'redis', 'etl', 'warehouse', 'dbt', 'dataverse', 'nosql'], weak: ['schema'] },
  { id: 'devops', words: ['docker', 'kubernetes', 'k8s', 'terraform', 'github actions', 'ci/cd', 'nginx', 'ansible', 'helm'], weak: ['pipeline', 'deploy'] },
  { id: 'cloud', words: ['aws', 'azure', 'gcp', 'serverless', 'lambda', 's3', 'entra', 'microsoft 365'], weak: ['cloud'] },
  { id: 'testing', words: ['playwright', 'jest', 'vitest', 'cypress'], weak: ['test', 'testing', 'qa', 'e2e'] },
  { id: 'security', words: ['security', 'oauth', 'jwt', 'encryption', 'vulnerability', 'xss', 'csrf'], weak: ['auth', 'secrets'] },
  { id: 'ai', words: ['llm', 'rag', 'embedding', 'openai', 'gpt', 'machine learning'], weak: ['prompt', 'agent', 'ml', 'model'] },
  { id: 'game', words: ['game', 'gamedev', 'unreal', 'godot', 'shader'] },
  { id: 'embedded', words: ['ros', 'ros2', 'arduino', 'embedded', 'iot', 'firmware', 'rtos', 'plc'] },
  {
    id: 'docs',
    words: ['documentation', 'docs', 'readme', 'journal', 'changelog', 'copywriting'],
    // 文档产物格式：只在标题/摘要里出现才算（正文里 `导出为 PDF` 太常见）
    weak: ['writing', 'content', 'pdf', 'docx', 'pptx', 'xlsx', 'ooxml', 'spreadsheet', 'excel', 'powerpoint'],
    // 包级意图信号覆盖：默认规则是「words 前 2 + weak 第 1」，落到 docs 上是
    // `documentation / docs / writing` —— 用户不会说这三个词，他们说「编辑 word 文档」
    // 「做个 ppt」「把 pdf 转成图片」。2026-12-27 实测：英文 `edit word document` 也命不中
    // （`document` 不是 `documentation` 的子串）。所以这里显式列出真正的用户词。
    // 不加 `writing`：它太泛（"writing a test" 会误激活文档包）。
    // `ppt` 单列：用户写的是 ppt，包名里是 pptx；`doc` 故意不加 —— 它会命中 `docker`。
    signals: ['docs', 'document', 'documentation', 'docx', 'pdf', 'ppt', 'pptx', 'xlsx', 'spreadsheet', 'excel'],
  },
];

/**
 * 一包放多少条：太小则请求多，太大则分片又回到「一片几百 KB」。
 *
 * 200 是实测出来的：注入阶段恒选 1–3 条（`selectForInjection` 的上限），
 * 与包大小无关；而 10k 条按 200/包只需要 50 个包（按 40/包是 250 个），
 * 分片粒度足够、文件数少一个数量级。桶数固定 29，所以总量再涨，包数也是
 * 「29 × ceil(单桶条数 / 200)」，不会失控。
 */
export const DEFAULT_MAX_PER_PACK = 200;

const normalize = (text) => String(text ?? '').toLowerCase();

/**
 * 按「词边界」匹配，不用 includes。
 *
 * 踩过：`ui` 是 `suite` 的子串，一句 `always run the test suite` 就把 title 只有
 * 通用工程的规则分进了 frontend；同理 `go` 会吃 `good`、`r` 会吃 `react`。
 * 边界定义是「前后都不是字母数字」：`next.js` / `c++` / `.net` / `c#` 这类带符号的词仍能匹配。
 */
const patternCache = new Map();
function wordPattern(word) {
  let pattern = patternCache.get(word);
  if (!pattern) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pattern = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`);
    patternCache.set(word, pattern);
  }
  return pattern;
}

/** 一条 skill 参与分桶的文本：标题与关键词权重高于正文（正文容易顺带提到别的栈）。 */
function bucketText(skill) {
  const keywords = (skill.triggers ?? [])
    .filter((t) => t.kind === 'keyword')
    .map((t) => t.value);
  return {
    head: normalize([skill.title, skill.description, ...keywords].filter(Boolean).join(' ')),
    body: normalize(String(skill.steps ? JSON.stringify(skill.steps) : (skill.body ?? '')).slice(0, 1500)),
  };
}

/**
 * 给一条 skill 选桶。
 *
 * **两遍，而不是一次加权求和**。求和版本（主题词头部 ×2 + 正文 ×1 + 泛词头部 ×1）在真实数据上
 * 分出了错桶：2026-12-27 的 anthropic 源 18 条里，`docx` / `pdf` / `pptx` 的头部一个主题词都没命中，
 * 只因为正文出现过一次 `npm` / `javascript` 就整条落进 javascript 桶；`academy-guide` 因为正文有
 * "go to" 落进 go 桶；`algorithmic-art` / `canvas-design` 因为正文有 "express" 落进 backend 桶。
 * 桶名会写进包名给用户看（"JavaScript" 里装着 docx/pdf），更糟的是包级 intentSignals 也跟着错，
 * 查「编辑 word 文档」时 docs 桶里只有 theme-factory，一条都匹配不上。
 *
 * 所以：头部命中优先；头部一个都没有时才看正文，并且语言/运行时桶（bodyWeak）的正文命中一律不算 ——
 * `npm` / `pip` / `go` / `express` 在正文里出现几乎都是「用这个装 / 跑」，不是「这条讲的是这个」。
 * 都不成立 → `general`。
 */
export function bucketOf(skill) {
  const { head, body } = bucketText(skill);
  let bestHead = null;
  let bestBody = null;
  for (const bucket of BUCKETS) {
    let headScore = 0;
    let bodyScore = 0;
    for (const word of bucket.words) {
      const pattern = wordPattern(word);
      if (pattern.test(head)) headScore += 2;
      else if (!bucket.bodyWeak && pattern.test(body)) bodyScore += 1;
    }
    for (const word of bucket.weak ?? []) {
      if (wordPattern(word).test(head)) headScore += 1;
    }
    // 同分取词表靠前者：桶表的顺序本身就是「越具体越前」的声明
    if (headScore > 0 && (!bestHead || headScore > bestHead.score)) {
      bestHead = { id: bucket.id, score: headScore };
    }
    if (bodyScore > 0 && (!bestBody || bodyScore > bestBody.score)) {
      bestBody = { id: bucket.id, score: bodyScore };
    }
  }
  if (bestHead) return bestHead.id;
  // bodyWeak 桶（语言 / 运行时 / backend）的正文命中已在上面被排除，剩下的正文命中算数：
  // `kubernetes` / `playwright` / `terraform` 这类专有词出现在正文里，本身就是在说这条 skill 干什么。
  if (bestBody) return bestBody.id;
  return 'general';
}

/**
 * 桶的触发词：给包级 intentSignals 用，让「react 任务」只激活 react 包。
 *
 * 三个词封顶：再多，包对任何查询都会命中。有泛词的桶（testing / ai / backend …）
 * 只取 2 个主题词 + 1 个泛词 —— 只留主题词的话，用户说「add tests」时
 * 一个 testing 包都不会被激活（`playwright` / `jest` 都是具体工具名）。
 */
export function bucketSignals(bucketId) {
  const bucket = BUCKETS.find((b) => b.id === bucketId);
  if (!bucket) return [];
  // 桶可以显式声明信号（docs 需要），否则用通用规则：主题词前 2 + 泛词第 1
  if (bucket.signals?.length) return bucket.signals.map((word) => word.trim()).filter(Boolean);
  const weak = bucket.weak ?? [];
  const strong = bucket.words.slice(0, weak.length > 0 ? 2 : 3);
  return [...strong, ...weak.slice(0, weak.length > 0 ? 1 : 0)]
    .map((word) => word.trim())
    .filter(Boolean);
}

/**
 * 拆包。返回若干 pack，id 形如 `<packId>.<bucket>`，同桶超限再按 `-2`、`-3` 续。
 * 原 pack 的其它字段（version / tier / upstream / signals …）原样带过去，
 * 只有 id / name / description / skills / intentSignals 按桶改写。
 */
export function splitSourcePacks(pack, options = {}) {
  const maxPerPack = options.maxPerPack ?? DEFAULT_MAX_PER_PACK;
  if (!Number.isFinite(maxPerPack) || maxPerPack < 1) {
    throw new Error('maxPerPack must be a positive integer');
  }
  const skills = pack.skills ?? [];
  if (skills.length === 0) return [];

  const groups = new Map();
  for (const skill of skills) {
    const bucket = bucketOf(skill);
    if (!groups.has(bucket)) groups.set(bucket, []);
    groups.get(bucket).push(skill);
  }

  const packs = [];
  // 桶按 BUCKETS 的声明顺序输出（general 最后），包 id 与文件顺序都稳定可 diff
  const order = [...BUCKETS.map((b) => b.id), 'general'];
  for (const bucket of order) {
    const bucketSkills = groups.get(bucket);
    if (!bucketSkills?.length) continue;
    for (let start = 0; start < bucketSkills.length; start += maxPerPack) {
      const chunk = bucketSkills.slice(start, start + maxPerPack);
      const part = start / maxPerPack + 1;
      const id = part === 1 ? `${pack.id}.${bucket}` : `${pack.id}.${bucket}-${part}`;
      const label = bucket === 'general' ? 'general' : bucket;
      packs.push({
        ...pack,
        id,
        name: `${pack.name} · ${label}${part === 1 ? '' : ` (${part})`}`,
        description: `${pack.description} Bucket ${label}${part === 1 ? '' : ` part ${part}`}: ${chunk.length} skills.`,
        // 桶包用自己的词做包级信号：源级信号（例如 "cursor rules"）会让一次查询激活全部桶
        intentSignals:
          bucket === 'general'
            ? pack.intentSignals
            : { ...(pack.intentSignals ?? {}), strong: bucketSignals(bucket) },
        skills: chunk,
      });
    }
  }
  return packs;
}
