import { z } from "zod";
import { Item } from "./items.ts";

export const Domain = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  /** Share of the exam, 0..1. Domain weights in a blueprint sum to 1. */
  weight: z.number().gt(0).max(1),
});

/** Objective IDs and short titles only; the official objective text stays CompTIA's (plan decision #10). */
export const Objective = z.object({
  id: z.string().min(1),
  domainId: z.string().min(1),
  title: z.string().min(1),
  /** Optional Markdown lesson shown in Learn's walkthrough before the recall and applied questions. */
  lesson: z.string().min(1).optional(),
});

/** Maps a prior exam version's objective onto a new blueprint so mastery carries over (plan §7). */
export const ObjectiveCrosswalk = z.object({
  fromExamCode: z.string().min(1),
  fromObjectiveId: z.string().min(1),
  toObjectiveId: z.string().min(1),
  weight: z.number().gt(0).max(1).default(1),
});
export type ObjectiveCrosswalk = z.infer<typeof ObjectiveCrosswalk>;

export const Blueprint = z.object({
  maxQuestions: z.number().int().positive(),
  minutes: z.number().int().positive(),
  scale: z.object({ min: z.number(), max: z.number() }),
  passingScore: z.number(),
  pbqFirst: z.boolean(),
  domains: z.array(Domain).min(1),
});

export const Exam = z
  .object({
    code: z.string().min(1),
    title: z.string().min(1),
    /** Format facts as published by the exam vendor; verify before each release. */
    blueprint: Blueprint,
    objectives: z.array(Objective).min(1),
    /** Optional objective mappings from an older exam version for mastery carryover (plan §7). */
    crosswalks: z.array(ObjectiveCrosswalk).optional(),
  })
  .superRefine((e, ctx) => {
    const sum = e.blueprint.domains.reduce((s, d) => s + d.weight, 0);
    if (Math.abs(sum - 1) > 0.001)
      ctx.addIssue({ code: "custom", message: `domain weights sum to ${sum}, not 1`, path: ["blueprint", "domains"] });
    const domainIds = new Set(e.blueprint.domains.map((d) => d.id));
    const objIds = new Set(e.objectives.map((o) => o.id));
    e.objectives.forEach((o, i) => {
      if (!domainIds.has(o.domainId))
        ctx.addIssue({ code: "custom", message: `objective ${o.id} has unknown domain ${o.domainId}`, path: ["objectives", i] });
    });
    e.crosswalks?.forEach((cw, i) => {
      if (!objIds.has(cw.toObjectiveId))
        ctx.addIssue({
          code: "custom",
          message: `crosswalk target objective ${cw.toObjectiveId} not found in ${e.code}`,
          path: ["crosswalks", i, "toObjectiveId"],
        });
    });
    const { min, max } = e.blueprint.scale;
    if (!(min < e.blueprint.passingScore && e.blueprint.passingScore <= max))
      ctx.addIssue({ code: "custom", message: "passingScore outside scale", path: ["blueprint", "passingScore"] });
  });
export type Exam = z.infer<typeof Exam>;

/** A course pack: one certification (one or more exams, e.g. A+ Core 1 + Core 2) plus its item bank. */
export const Pack = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    title: z.string().min(1),
    license: z.string().min(1),
    certification: z.object({ name: z.string().min(1), vendor: z.string().min(1) }),
    exams: z.array(Exam).min(1),
    items: z.array(Item),
  })
  .superRefine((p, ctx) => {
    const objectiveIds = new Set(p.exams.flatMap((e) => e.objectives.map((o) => `${e.code}:${o.id}`)));
    const bare = new Set(p.exams.flatMap((e) => e.objectives.map((o) => o.id)));
    const seen = new Set<string>();
    p.items.forEach((item, i) => {
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `duplicate item id ${item.id}`, path: ["items", i, "id"] });
      seen.add(item.id);
      for (const o of item.objectives) {
        // Single-exam packs may use bare ids ("4.5"); multi-exam packs must qualify them ("220-1201:1.2").
        const known = p.exams.length === 1 ? bare.has(o) : objectiveIds.has(o);
        if (!known) ctx.addIssue({ code: "custom", message: `item ${item.id}: unknown objective ${o}`, path: ["items", i, "objectives"] });
      }
    });
  });
export type Pack = z.infer<typeof Pack>;

/**
 * True when a pack has items and ZERO items were AI-generated (plan §10b).
 * Used to display the "No-AI Verified" badge so friends know nothing in the pack came from an AI model.
 */
export function isNoAiPack(pack: Pack): boolean {
  return (
    pack.items.length > 0 &&
    pack.items.every(
      (item) => item.provenance.method !== "ai_generated" && item.provenance.method !== "ai_generated_reviewed",
    )
  );
}
