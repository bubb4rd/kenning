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

export function provenanceLabel(p: Provenance): { badge: string; method: string } {
  let badge = ORIGIN_LABEL[p.origin];
  if (p.sourceRef && (p.origin === "personal_upload" || p.origin === "shared")) {
    badge += ` · ${p.sourceRef.title}`;
    if (p.sourceRef.page) {
      badge += ` · p. ${p.sourceRef.page}`;
    }
  }
  return { badge, method: METHOD_LABEL[p.method] };
}
