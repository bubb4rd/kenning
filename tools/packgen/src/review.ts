import { provenanceLabel, TYPE_LABEL, type Item, type Pack } from "@kenning/core";

export function listUnreviewed(pack: Pack): Item[] {
  return pack.items.filter((i) => i.provenance.method === "ai_generated");
}

export function approveItems(pack: Pack, itemIds: string[]): { pack: Pack; approved: string[] } {
  const targets = new Set(itemIds);
  const approved: string[] = [];
  const nextItems = pack.items.map((item) => {
    if (!targets.has(item.id) || item.provenance.method !== "ai_generated") return item;
    approved.push(item.id);
    return {
      ...item,
      provenance: {
        ...item.provenance,
        method: "ai_generated_reviewed" as const,
      },
    };
  });
  return { pack: { ...pack, items: nextItems }, approved };
}

export function formatItemForReview(item: Item): string {
  const { badge, method } = provenanceLabel(item.provenance);
  const lines: string[] = [
    `─── ${item.id} (${TYPE_LABEL[item.type]}) ───`,
    `Objectives: ${item.objectives.join(", ")} | Difficulty: ${item.difficulty} | ${badge} (${method})`,
  ];

  switch (item.type) {
    case "mcq.single":
      lines.push(`Stem: ${item.stem}`);
      for (const c of item.choices) {
        const mark = c.id === item.answer ? "✓" : " ";
        lines.push(`  [${mark}] ${c.id}) ${c.text}`);
        lines.push(`      why: ${c.why}`);
      }
      break;
    case "mcq.multi":
      lines.push(`Stem: ${item.stem} (Choose ${item.answers.length})`);
      for (const c of item.choices) {
        const mark = item.answers.includes(c.id) ? "✓" : " ";
        lines.push(`  [${mark}] ${c.id}) ${c.text}`);
        lines.push(`      why: ${c.why}`);
      }
      break;
    case "tf":
      lines.push(`Statement: ${item.statement}`);
      lines.push(`Answer: ${item.answer ? "True" : "False"}`);
      break;
    case "flashcard":
      lines.push(`Front: ${item.front}`);
      lines.push(`Back: ${item.back}`);
      break;
    case "short_answer":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(`Accepted: ${item.accepted.join(" | ")}`);
      break;
    case "matching":
      lines.push(`Prompt: ${item.prompt}`);
      for (const l of item.left) {
        const r = item.right.find((x) => x.id === item.pairs[l.id]);
        lines.push(`  ${l.text}  →  ${r?.text ?? "?"}`);
      }
      break;
    case "ordering":
      lines.push(`Prompt: ${item.prompt}`);
      item.correctOrder.forEach((id, idx) => {
        const s = item.steps.find((x) => x.id === id);
        lines.push(`  ${idx + 1}. ${s?.text ?? id}`);
      });
      break;
    case "pbq.firewall":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Default policy: ${item.editor.defaultPolicy} | Max rules: ${item.editor.maxRules}`);
      lines.push("Reference rules:");
      item.referenceSolution.forEach((r, idx) => {
        lines.push(`  ${idx + 1}. ${r.action} ${r.src} -> ${r.dst}:${r.port}/${r.proto}`);
      });
      lines.push(`Tests: ${item.tests.length} packets`);
      break;
    case "pbq.config":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Panel: ${item.panelTitle}`);
      for (const f of item.fields) {
        lines.push(`  - ${f.label}: [${f.accepted.join(" | ")}] (options: ${f.options.join(", ")})`);
        lines.push(`    why: ${f.why}`);
      }
      break;
    case "pbq.log":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Artifact: ${item.artifactTitle}`);
      for (const q of item.questions) {
        lines.push(`  - ${q.prompt}: [${q.accepted.join(" | ")}]`);
        lines.push(`    why: ${q.why}`);
      }
      break;
    case "pbq.topology":
      lines.push(`Scenario: ${item.scenario}`);
      for (const z of item.zones) {
        lines.push(`  Zone ${z.name}:`);
        for (const s of z.slots) {
          lines.push(`    - ${s.label}: [${s.accepted.join(" | ")}]`);
        }
      }
      break;
    case "pbq.terminal":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Prompt: ${item.promptLabel} | Commands: ${item.commands.map((c) => c.match).join(", ")}`);
      for (const q of item.questions) {
        lines.push(`  - ${q.prompt}: [${q.accepted.join(" | ")}]`);
      }
      break;
    case "pbq.hotspot":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Diagram: ${item.diagramTitle}`);
      for (const h of item.hotspots) {
        lines.push(`  - Pin ${h.marker}: [${h.accepted.join(" | ")}]`);
      }
      break;
  }

  lines.push(`Explanation: ${item.explanation}`);
  return lines.join("\n");
}
