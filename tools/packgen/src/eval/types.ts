export type EvalSeverity = "error" | "warning";

export type EvalTier = "tier1" | "tier2";

export interface EvalFinding {
  ruleId: string;
  severity: EvalSeverity;
  tier: EvalTier;
  /** Item ID if scoped to a single item, or null for pack-wide findings. */
  itemId: string | null;
  message: string;
  detail?: string;
}

export interface EvalOptions {
  /** Optional filter: matches exact itemId, objective prefix, or domain ID (e.g. "2" or "2.0"). */
  filter?: string;
  /** Minimum exam-eligible items required per objective when exam has >= 20 exam-eligible items (default 2). */
  minItemsPerObjective?: number;
  /** Strict mode: treat warnings as exit code 2. */
  strict?: boolean;
  /** Verify sourceRef URLs over HTTP (cached). */
  checkUrls?: boolean;
  /** Run Tier 2 behavioral/adversarial LLM graders (cached by item sha256). */
  solve?: boolean;
  /** Bypass .cache/kenning-eval reads/writes when true. */
  noCache?: boolean;
  /** Custom cache directory (defaults to .cache/kenning-eval). */
  cacheDir?: string;
  /** Number of items to evaluate concurrently during --solve (default 1). */
  concurrency?: number;
}

export interface ChoiceOnlyStats {
  evaluated: number;
  correct: number;
  highConfidenceCorrect: number;
  accuracyPct: number;
}

export interface EvalItemScore {
  itemId: string;
  type: string;
  objectives: string[];
  errors: number;
  warnings: number;
  findings: EvalFinding[];
}

export interface EvalReport {
  packId: string;
  packVersion: string;
  packTitle: string;
  evaluatedAt: string;
  mode: "static-only" | "urls" | "full";
  totalItems: number;
  evaluatedItems: number;
  unreviewedAiCount: number;
  errorCount: number;
  warningCount: number;
  passed: boolean;
  /** Exit code per CLI contract: 0 pass, 1 hard error, 2 warning under --strict. */
  exitCode: 0 | 1 | 2;
  cacheStats?: { hits: number; misses: number };
  choiceOnlyStats?: ChoiceOnlyStats;
  byRule: Record<string, { severity: EvalSeverity; count: number }>;
  findings: EvalFinding[];
  /** Items with findings ranked worst-first (errors desc, then warnings desc). */
  worstItems: EvalItemScore[];
}
