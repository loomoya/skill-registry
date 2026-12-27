/**
 * Types for the bucketing step. Implementation is plain ESM
 * (`scripts/lib/buckets.mjs`) so the nightly job can run it with bare node;
 * this declaration is what keeps `tsc --noEmit` and the vitest suite agreeing
 * with the script about the contract.
 */

/** 一条待分桶的 skill（只列分桶会读的字段，其余原样带过） */
export interface BucketableSkill {
  id?: string;
  title?: string;
  description?: string;
  triggers?: Array<{ kind?: string; value?: string; weight?: number }>;
  steps?: Array<{ prompt?: string }>;
  body?: string;
}

export interface Bucket {
  id: string;
  words: string[];
  weak?: string[];
  /** 正文命中不计分（语言 / 运行时 / backend 桶） */
  bodyWeak?: boolean;
  /** 包级意图信号覆盖；缺省 = 主题词前 2 + 泛词第 1 */
  signals?: string[];
}

/** 一个源包（拆包只改写 id / name / description / skills / intentSignals） */
export interface SourcePackShape {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  source?: string;
  signals?: { strong?: unknown[]; weak?: unknown[] };
  intentSignals?: { strong?: string[]; weak?: string[] };
  minStrongSignals?: number;
  skills?: BucketableSkill[];
  guards?: unknown[];
  agents?: unknown[];
  tier?: string;
  [key: string]: unknown;
}

export const BUCKETS: Bucket[];
export const DEFAULT_MAX_PER_PACK: number;

export function bucketOf(skill: BucketableSkill): string;
export function bucketSignals(bucketId: string): string[];
export function splitSourcePacks(
  pack: SourcePackShape,
  options?: { maxPerPack?: number },
): SourcePackShape[];
