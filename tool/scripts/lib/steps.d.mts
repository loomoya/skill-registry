/**
 * Types for the imported-prose → advisory-steps adapter. Same arrangement as
 * `admission.d.mts`: the implementation is plain ESM so the nightly job runs it
 * with bare node, and this declaration keeps `tsc --noEmit` honest about it.
 */

export interface HumanStep {
  id: string;
  type: 'human';
  prompt: string;
  truncated?: boolean;
}

export interface HumanStepsOptions {
  maxSections?: number;
  maxChars?: number;
}

export declare const DEFAULT_MAX_SECTIONS: number;
export declare const DEFAULT_MAX_CHARS: number;

export declare function humanSteps(body?: string | null, options?: HumanStepsOptions): HumanStep[];
