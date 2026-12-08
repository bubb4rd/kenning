import { z } from "zod";
import { Action, FirewallRule, PacketTest } from "./firewall.ts";
import { ItemProvenance } from "./provenance.ts";

const Id = z.string().min(1);

/** Fields every item has, whatever its type. */
const Base = {
  id: Id,
  objectives: z.array(z.string().min(1)).min(1),
  concepts: z.array(z.string().min(1)).default([]),
  difficulty: z.number().min(0).max(1),
  provenance: ItemProvenance,
  /** Shown after answering: why the answer is right. */
  explanation: z.string().min(1),
  /**
   * Optional deterministic parameter substitution sets for No-AI item variants.
   * Each entry maps exact literal tokens from the base item to alternate values
   * applied simultaneously in one pass (longest keys first), so repeated practice
   * tests transfer with fresh numbers or configs without template syntax in base items.
   */
  variantParams: z.array(z.record(z.string().min(1), z.string().min(1))).min(1).optional(),
};

const Choice = z.object({
  id: Id,
  text: z.string().min(1),
  /** Why this choice is right or wrong. Every distractor gets one (plan §1). */
  why: z.string().min(1),
});

function uniqueIds(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

export const McqSingle = z
  .object({
    ...Base,
    type: z.literal("mcq.single"),
    stem: z.string().min(1),
    choices: z.array(Choice).min(2),
    answer: Id,
  })
  .superRefine((v, ctx) => {
    const ids = v.choices.map((c) => c.id);
    if (!uniqueIds(ids)) ctx.addIssue({ code: "custom", message: "duplicate choice ids", path: ["choices"] });
    if (!ids.includes(v.answer)) ctx.addIssue({ code: "custom", message: "answer is not a choice id", path: ["answer"] });
  });

export const McqMulti = z
  .object({
    ...Base,
    type: z.literal("mcq.multi"),
    stem: z.string().min(1),
    choices: z.array(Choice).min(3),
    /** "Choose N": N is answers.length. */
    answers: z.array(Id).min(2),
  })
  .superRefine((v, ctx) => {
    const ids = v.choices.map((c) => c.id);
    if (!uniqueIds(ids)) ctx.addIssue({ code: "custom", message: "duplicate choice ids", path: ["choices"] });
    if (!uniqueIds(v.answers)) ctx.addIssue({ code: "custom", message: "duplicate answers", path: ["answers"] });
    if (v.answers.some((a) => !ids.includes(a)))
      ctx.addIssue({ code: "custom", message: "answer is not a choice id", path: ["answers"] });
    if (v.answers.length >= v.choices.length)
      ctx.addIssue({ code: "custom", message: "every choice is an answer", path: ["answers"] });
  });

export const TrueFalse = z.object({
  ...Base,
  type: z.literal("tf"),
  statement: z.string().min(1),
  answer: z.boolean(),
});

export const Flashcard = z.object({
  ...Base,
  type: z.literal("flashcard"),
  front: z.string().min(1),
  back: z.string().min(1),
});

export const ShortAnswer = z.object({
  ...Base,
  type: z.literal("short_answer"),
  prompt: z.string().min(1),
  /** One or more accepted answers (trimmed, whitespace-collapsed, case-insensitive). */
  accepted: z.array(z.string().min(1)).min(1),
  placeholder: z.string().optional(),
});

const Card = z.object({ id: Id, text: z.string().min(1) });

export const Matching = z
  .object({
    ...Base,
    type: z.literal("matching"),
    prompt: z.string().min(1),
    left: z.array(Card).min(2),
    right: z.array(Card).min(2),
    /** leftId -> rightId. Right may have extra distractor cards. */
    pairs: z.record(z.string(), Id),
  })
  .superRefine((v, ctx) => {
    const l = v.left.map((c) => c.id);
    const r = v.right.map((c) => c.id);
    if (!uniqueIds(l) || !uniqueIds(r)) ctx.addIssue({ code: "custom", message: "duplicate card ids" });
    const keys = Object.keys(v.pairs);
    if (keys.length !== l.length || l.some((id) => !(id in v.pairs)))
      ctx.addIssue({ code: "custom", message: "every left card needs exactly one pair", path: ["pairs"] });
    if (Object.values(v.pairs).some((id) => !r.includes(id)))
      ctx.addIssue({ code: "custom", message: "pair points at an unknown right card", path: ["pairs"] });
    if (!uniqueIds(Object.values(v.pairs)))
      ctx.addIssue({ code: "custom", message: "two left cards share a right card", path: ["pairs"] });
  });

export const Ordering = z
  .object({
    ...Base,
    type: z.literal("ordering"),
    prompt: z.string().min(1),
    steps: z.array(Card).min(3),
    correctOrder: z.array(Id),
  })
  .superRefine((v, ctx) => {
    const ids = v.steps.map((s) => s.id);
    const ok =
      uniqueIds(ids) &&
      v.correctOrder.length === ids.length &&
      uniqueIds(v.correctOrder) &&
      v.correctOrder.every((id) => ids.includes(id));
    if (!ok) ctx.addIssue({ code: "custom", message: "correctOrder must be a permutation of step ids", path: ["correctOrder"] });
  });

export const FirewallPbq = z.object({
  ...Base,
  type: z.literal("pbq.firewall"),
  scenario: z.string().min(1),
  topology: z.object({
    zones: z.array(z.object({ name: z.string().min(1), cidr: z.string().optional() })).min(1),
  }),
  editor: z.object({
    maxRules: z.number().int().min(1).max(20),
    defaultPolicy: Action,
  }),
  tests: z.array(PacketTest).min(2),
  /** One known-good ruleset; used by checkItem to prove the item is solvable. Not shown to users. */
  referenceSolution: z.array(FirewallRule).min(1),
  scoring: z.literal("fraction_of_tests_passed"),
});

export const ConfigField = z
  .object({
    id: Id,
    label: z.string().min(1),
    options: z.array(z.string().min(1)).min(2),
    /** One or more valid settings; allows multiple correct configurations. */
    accepted: z.array(z.string().min(1)).min(1),
    why: z.string().min(1),
  })
  .superRefine((f, ctx) => {
    if (!uniqueIds(f.options)) ctx.addIssue({ code: "custom", message: "duplicate options", path: ["options"] });
    if (!uniqueIds(f.accepted)) ctx.addIssue({ code: "custom", message: "duplicate accepted values", path: ["accepted"] });
    if (f.accepted.some((a) => !f.options.includes(a))) {
      ctx.addIssue({ code: "custom", message: "accepted value is not in options", path: ["accepted"] });
    }
    if (f.accepted.length >= f.options.length) {
      ctx.addIssue({ code: "custom", message: "every option is accepted", path: ["accepted"] });
    }
  });

export const ConfigPbq = z
  .object({
    ...Base,
    type: z.literal("pbq.config"),
    scenario: z.string().min(1),
    panelTitle: z.string().min(1),
    fields: z.array(ConfigField).min(2),
  })
  .superRefine((v, ctx) => {
    if (!uniqueIds(v.fields.map((f) => f.id))) {
      ctx.addIssue({ code: "custom", message: "duplicate field ids", path: ["fields"] });
    }
  });

export const LogQuestion = z
  .object({
    id: Id,
    prompt: z.string().min(1),
    /** Optional dropdown choices; omit for free-text entry (e.g. IP address or host). */
    options: z.array(z.string().min(1)).min(2).optional(),
    /** One or more accepted answers (matched trimmed, case-insensitively). */
    accepted: z.array(z.string().min(1)).min(1),
    placeholder: z.string().optional(),
    why: z.string().min(1),
  })
  .superRefine((q, ctx) => {
    if (q.options) {
      if (!uniqueIds(q.options)) ctx.addIssue({ code: "custom", message: "duplicate options", path: ["options"] });
      if (q.accepted.some((a) => !q.options!.includes(a))) {
        ctx.addIssue({ code: "custom", message: "accepted answer is not in options", path: ["accepted"] });
      }
      if (q.accepted.length >= q.options.length) {
        ctx.addIssue({ code: "custom", message: "every option is accepted", path: ["accepted"] });
      }
    }
  });

export const LogPbq = z
  .object({
    ...Base,
    type: z.literal("pbq.log"),
    scenario: z.string().min(1),
    artifactTitle: z.string().min(1),
    /** Raw log lines, headers, or alert snippet inspected by the user. */
    artifact: z.string().min(1),
    questions: z.array(LogQuestion).min(2),
  })
  .superRefine((v, ctx) => {
    if (!uniqueIds(v.questions.map((q) => q.id))) {
      ctx.addIssue({ code: "custom", message: "duplicate question ids", path: ["questions"] });
    }
  });

export const TopologySlot = z.object({
  id: Id,
  label: z.string().min(1),
  /** One or more valid device IDs for this slot (multiple valid placements supported). */
  accepted: z.array(Id).min(1),
  why: z.string().min(1),
});

export const TopologyZone = z.object({
  id: Id,
  name: z.string().min(1),
  cidr: z.string().optional(),
  slots: z.array(TopologySlot).min(1),
});

export const TopologyPbq = z
  .object({
    ...Base,
    type: z.literal("pbq.topology"),
    scenario: z.string().min(1),
    devices: z.array(Card).min(2),
    zones: z.array(TopologyZone).min(2),
  })
  .superRefine((v, ctx) => {
    const devIds = v.devices.map((d) => d.id);
    if (!uniqueIds(devIds)) ctx.addIssue({ code: "custom", message: "duplicate device ids", path: ["devices"] });
    const zoneIds = v.zones.map((z) => z.id);
    if (!uniqueIds(zoneIds)) ctx.addIssue({ code: "custom", message: "duplicate zone ids", path: ["zones"] });
    const allSlots = v.zones.flatMap((z) => z.slots);
    if (!uniqueIds(allSlots.map((s) => s.id))) {
      ctx.addIssue({ code: "custom", message: "duplicate slot ids", path: ["zones"] });
    }
    for (const slot of allSlots) {
      if (slot.accepted.some((id) => !devIds.includes(id))) {
        ctx.addIssue({ code: "custom", message: `slot ${slot.id} accepts unknown device`, path: ["zones"] });
      }
      if (slot.accepted.length >= devIds.length) {
        ctx.addIssue({ code: "custom", message: `slot ${slot.id} accepts every device`, path: ["zones"] });
      }
    }
  });

export const TerminalCommand = z.object({
  /** Command text to match (trimmed, whitespace-collapsed, case-insensitive). */
  match: z.string().min(1),
  matchMode: z.enum(["exact", "prefix"]).default("prefix"),
  /** Simulated stdout returned when the user runs this command. */
  output: z.string(),
  /** Optional description listed when the user types `help`. */
  hint: z.string().optional(),
});

export const TerminalPbq = z
  .object({
    ...Base,
    type: z.literal("pbq.terminal"),
    scenario: z.string().min(1),
    promptLabel: z.string().min(1),
    welcome: z.string().optional(),
    commands: z.array(TerminalCommand).min(1),
    /** Optional command prefixes that must appear in the user's command history. */
    requiredCommands: z.array(z.string().min(1)).default([]),
    questions: z.array(LogQuestion).min(1),
  })
  .superRefine((v, ctx) => {
    if (!uniqueIds(v.questions.map((q) => q.id))) {
      ctx.addIssue({ code: "custom", message: "duplicate question ids", path: ["questions"] });
    }
  });

export const DiagramBox = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  label: z.string().optional(),
  tone: z.enum(["board", "slot", "chip", "port", "accent"]).default("slot"),
});

export const HotspotTarget = z.object({
  id: Id,
  /** Short pin label drawn on the diagram (e.g. "A", "B", "1", "2"). */
  marker: z.string().min(1),
  x: z.number(),
  y: z.number(),
  /** Accepted label IDs for this hotspot pin. */
  accepted: z.array(Id).min(1),
  why: z.string().min(1),
});

export const HotspotPbq = z
  .object({
    ...Base,
    type: z.literal("pbq.hotspot"),
    scenario: z.string().min(1),
    diagramTitle: z.string().min(1),
    viewBox: z.object({ width: z.number().positive(), height: z.number().positive() }),
    shapes: z.array(DiagramBox).min(1),
    labels: z.array(Card).min(2),
    hotspots: z.array(HotspotTarget).min(2),
  })
  .superRefine((v, ctx) => {
    const labelIds = v.labels.map((l) => l.id);
    if (!uniqueIds(labelIds)) ctx.addIssue({ code: "custom", message: "duplicate label ids", path: ["labels"] });
    if (!uniqueIds(v.hotspots.map((h) => h.id))) {
      ctx.addIssue({ code: "custom", message: "duplicate hotspot ids", path: ["hotspots"] });
    }
    for (const h of v.hotspots) {
      if (h.accepted.some((id) => !labelIds.includes(id))) {
        ctx.addIssue({ code: "custom", message: `hotspot ${h.id} accepts unknown label`, path: ["hotspots"] });
      }
      if (h.accepted.length >= labelIds.length) {
        ctx.addIssue({ code: "custom", message: `hotspot ${h.id} accepts every label`, path: ["hotspots"] });
      }
    }
  });

export const Item = z.discriminatedUnion("type", [
  McqSingle,
  McqMulti,
  TrueFalse,
  Flashcard,
  ShortAnswer,
  Matching,
  Ordering,
  FirewallPbq,
  ConfigPbq,
  LogPbq,
  TopologyPbq,
  TerminalPbq,
  HotspotPbq,
]);
export type Item = z.infer<typeof Item>;
export type ItemType = Item["type"];
export type ItemOf<T extends ItemType> = Extract<Item, { type: T }>;

/** True/false, flashcards, and short-answer are practice-only (plan §5a). */
export const EXAM_ELIGIBLE: Record<ItemType, boolean> = {
  "mcq.single": true,
  "mcq.multi": true,
  tf: false,
  flashcard: false,
  short_answer: false,
  matching: true,
  ordering: true,
  "pbq.firewall": true,
  "pbq.config": true,
  "pbq.log": true,
  "pbq.topology": true,
  "pbq.terminal": true,
  "pbq.hotspot": true,
};

export const IS_PBQ: Record<ItemType, boolean> = {
  "mcq.single": false,
  "mcq.multi": false,
  tf: false,
  flashcard: false,
  short_answer: false,
  matching: true,
  ordering: true,
  "pbq.firewall": true,
  "pbq.config": true,
  "pbq.log": true,
  "pbq.topology": true,
  "pbq.terminal": true,
  "pbq.hotspot": true,
};

/** The text a learner reads first: stem, statement, card front, prompt or scenario. */
export function itemPrompt(item: Item): string {
  const r = item as Partial<Record<"stem" | "statement" | "front" | "prompt" | "scenario", string>>;
  return (r.stem ?? r.statement ?? r.front ?? r.prompt ?? r.scenario ?? "").replace(/==|\{\{c\d+::|\}\}|`/g, "");
}

export const TYPE_LABEL: Record<ItemType, string> = {
  "mcq.single": "Multiple choice",
  "mcq.multi": "Multiple response",
  tf: "True / False",
  flashcard: "Recall card",
  short_answer: "Short answer",
  matching: "PBQ · Matching",
  ordering: "PBQ · Ordering",
  "pbq.firewall": "PBQ · Firewall rules",
  "pbq.config": "PBQ · Configuration",
  "pbq.log": "PBQ · Log analysis",
  "pbq.topology": "PBQ · Topology",
  "pbq.terminal": "PBQ · Terminal",
  "pbq.hotspot": "PBQ · Diagram hotspot",
};
