import { z } from "zod";

/** Where a piece of content came from. Shown on every item as a badge. */
export const Origin = z.enum([
  "kenning_curated",
  "personal_upload",
  "comptia_objectives",
  "shared",
]);
export type Origin = z.infer<typeof Origin>;

/** How the content was produced. Shown as a smaller tag next to the badge. */
export const Method = z.enum([
  "human",
  "ai_generated",
  "ai_generated_reviewed",
  "rule_generated",
]);
export type Method = z.infer<typeof Method>;

export const SourceRef = z.object({
  title: z.string().min(1),
  publisher: z.string().nullable().optional(),
  url: z.string().url().optional(),
  page: z.number().int().positive().optional(),
  chunkIds: z.array(z.string()).optional(),
});

export const Provenance = z.object({
  origin: Origin,
  method: Method,
  sourceRef: SourceRef.optional(),
  /** AI provider adapter id when method is ai_*; null otherwise. */
  provider: z.string().nullable().optional(),
  /** True when this item is an AI rephrase of an existing study item. */
  rephrased: z.boolean().optional(),
  /** Human-readable AI model brand name (e.g. "Google", "Anthropic", "OpenAI"). */
  brandLabel: z.string().nullable().optional(),
  /** Human-readable AI model/version label (e.g. "Gemini 4 Neon (High)", "Claude Sonnet 4.6"). */
  modelLabel: z.string().nullable().optional(),
  /** Raw AI model version/slug (e.g. "gemini-4-neon-high", "claude-sonnet-4-6"). */
  modelId: z.string().nullable().optional(),
  /** Active provider short label (e.g. "Antigravity CLI", "Anthropic", "OpenAI"). */
  providerLabel: z.string().nullable().optional(),
  packVersion: z.string().optional(),
  createdAt: z.iso.datetime().optional(),
});
export type Provenance = z.infer<typeof Provenance>;

/**
 * Items may never claim CompTIA origin: CompTIA wrote the objectives,
 * not Kenning's questions about them (plan §4a).
 */
export const ItemProvenance = Provenance.refine(
  (p) => p.origin !== "comptia_objectives",
  { message: "items cannot have comptia_objectives origin; use kenning_curated", path: ["origin"] },
);

const ORIGIN_LABEL: Record<Origin, string> = {
  kenning_curated: "Kenning Curated",
  personal_upload: "Personal Upload",
  comptia_objectives: "CompTIA Exam Objectives",
  shared: "Shared",
};

const METHOD_LABEL: Record<Method, string> = {
  human: "Human-authored",
  ai_generated: "AI-generated",
  ai_generated_reviewed: "AI-generated · reviewed",
  rule_generated: "Rule-generated",
};

/**
 * Format the user-facing model/version attribution string for AI-rephrased or AI-generated items
 * (e.g. "Claude Sonnet 5.5 (Medium)", "Gemini 4 Neon (High)"), falling back to brand/provider
 * only when no model name is recorded.
 */
export function formatAiModelAttribution(p: Provenance): string | null {
  const model = (p.modelLabel ?? p.modelId ?? "").trim();
  if (model) return model;
  const brand = (p.brandLabel ?? p.providerLabel ?? "").trim();
  if (brand) return brand;
  if (p.provider) return p.provider;
  return null;
}

export function provenanceLabel(p: Provenance): { badge: string; method: string } {
  if (p.rephrased) {
    const modelAttribution = formatAiModelAttribution(p);
    return {
      badge: "AI Rephrased",
      method: modelAttribution ?? METHOD_LABEL[p.method],
    };
  }
  let badge = ORIGIN_LABEL[p.origin];
  if (p.sourceRef && (p.origin === "personal_upload" || p.origin === "shared")) {
    badge += ` · ${p.sourceRef.title}`;
    if (p.sourceRef.page) {
      badge += ` · p. ${p.sourceRef.page}`;
    }
  }
  return { badge, method: METHOD_LABEL[p.method] };
}
