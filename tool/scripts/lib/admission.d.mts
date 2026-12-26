/**
 * Types for the admission gate. The implementation is plain ESM
 * (`scripts/lib/admission.mjs`) so the nightly job can run it with bare node;
 * this declaration is what makes `tsc --noEmit` and the vitest suite agree with
 * the script about the contract. A signature change breaks one of the two, which
 * is the point.
 */

export interface AdmissionRule {
  rule:
    | 'license'
    | 'provenance'
    | 'schema'
    | 'triggers'
    | 'scope'
    | 'secrets'
    | 'injection'
    | 'no-exec'
    | 'dangerous-command'
    | 'dedupe'
    | string;
  ok: boolean;
  detail: string;
}

export interface SkillTrigger {
  kind: string;
  value: string;
  glob?: string;
}

export interface SkillShape {
  id?: string;
  kind?: string;
  title?: string;
  summary?: string;
  body?: string;
  triggers?: SkillTrigger[];
  steps?: Array<{ id?: string; type?: string; kind?: string }>;
  path?: string;
  provenance?: { source?: string; repo?: string; commit?: string; path?: string };
  flags?: string[];
}

export interface SourceShape {
  id?: string;
  repo?: string;
  commit?: string;
  trust?: 'auto' | 'review' | string;
}

export type AdmissionStatus = 'admitted' | 'quarantined' | 'rejected';

export interface AdmissionDecision {
  status: AdmissionStatus;
  bounded: boolean;
  rules: AdmissionRule[];
  dedupeKey: string;
}

export declare const PERMISSIVE_LICENSES: string[];

/** Upper bound for a stored skill body; the sync script clamps to this. */
export declare const MAX_BODY: number;

export declare function classifyLicense(text?: string | null): string | null;

export declare function scanSecrets(text: string): string[];

export declare function scanInjection(text: string): string[];

export declare function scanDangerousCommands(text: string): string[];

export declare function isExcludedPath(relPath?: string, patterns?: string[]): boolean;

export declare function isBoundedGlob(glob?: string | null): boolean;

export declare function stripPersona(body?: string): { body: string; stripped: boolean };

export declare function dedupeKey(skill: { title?: string; body?: string }): string;

export declare function admitSkill(input: {
  skill: SkillShape;
  source?: SourceShape;
  repoLicense?: string;
  skillLicense?: string;
  seenKeys?: string[];
}): AdmissionDecision;

export declare function summarise(decisions: AdmissionDecision[]): {
  total: number;
  byStatus: Record<string, number>;
  byRule: Record<string, number>;
};
