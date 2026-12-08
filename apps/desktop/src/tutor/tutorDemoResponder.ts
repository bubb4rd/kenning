import type { TutorReply } from "@kenning/ai";
import { TYPE_LABEL, type ResponseFor } from "@kenning/core";
import { choiceLetter, getTutorMode, itemStemPreview, type TutorStudyContext } from "./tutorPrompts.ts";

/**
 * Grounded interactive preview responder used in `?demo` mode or when the user opts into
 * interactive preview without a live API key. Reads the real active item / exam report data
 * so every prototype flow (spoiler-safe, MCQ miss comparison, PBQ breakdown, exam debrief)
 * responds naturally in chat with structured takeaways and exam-trap callouts.
 */
export async function generatePreviewTutorReply(
  ctx: TutorStudyContext,
  question: string,
): Promise<TutorReply> {
  await new Promise((resolve) => setTimeout(resolve, 360));
  const q = question.toLowerCase();
  const mode = getTutorMode(ctx);

  if (ctx.kind === "exam") {
    const { report } = ctx;
    const missed = report.items.filter((r) => !r.grade.correct);
    const weakestObjs = [...report.byObjective].sort((a, b) => a.scorePct - b.scorePct).slice(0, 3);
    const weakestDomains = [...report.byDomain].sort((a, b) => a.scorePct - b.scorePct).slice(0, 2);

    if (q.includes("drill") || q.includes("plan") || q.includes("schedule") || q.startsWith("/plan")) {
      return {
        reply: `Focus your next 20 minutes on the three lowest objectives below. Drill one objective at a time and pause after every miss to name the deciding clue in the stem.`,
        examTrap: weakestObjs[0]
          ? `Objective ${weakestObjs[0].objectiveId} (${weakestObjs[0].scorePct}%) is dragging down your scaled score more than any single random miss.`
          : undefined,
        keyTakeaway: weakestObjs[0]
          ? `Closing Objective ${weakestObjs[0].objectiveId} yields the fastest score lift on your next mock exam.`
          : "Short targeted drills on weak objectives lock in recall fastest.",
        followUps: [
          weakestObjs[0] ? `Explain Objective ${weakestObjs[0].objectiveId} core rules` : "Review my missed questions",
          "Which missed domain carries the most exam weight?",
        ],
      };
    }

    return {
      reply: `You missed **${missed.length} of ${report.totalItems}** questions (${Math.round(report.rawScore * 100)}% raw, scaled **${report.estimatedScaledScore}** vs passing **${report.passingScore}**). Most of your lost points clustered in the domains below. Switch to any **Q#** tab above or click a red chip in Question review and we can unpack each miss side-by-side.`,
      examTrap: weakestDomains[0]
        ? `Domain ${weakestDomains[0].domainId} (${weakestDomains[0].title}) is at ${weakestDomains[0].scorePct}% and carries ${Math.round(weakestDomains[0].weight * 100)}% of the exam weight.`
        : undefined,
      keyTakeaway: weakestObjs[0]
        ? `Target Objective ${weakestObjs[0].objectiveId} (${weakestObjs[0].title}) first to close the ${Math.max(0, report.passingScore - report.estimatedScaledScore)}-point gap.`
        : "Reviewing your missed questions one by one will shore up remaining edge cases.",
      followUps: [
        "Build a 20-minute drill plan",
        weakestObjs[0] ? `Break down Objective ${weakestObjs[0].objectiveId}` : "Give me a study checklist",
      ],
    };
  }

  const { item, lastGrade, lastResponse } = ctx;
  const itemExplanation = item.type === "flashcard" ? item.back : item.explanation;

  // 1. Spoiler-safe pre-answer guidance
  if (mode === "pre_answer") {
    const concepts = item.concepts.length > 0 ? item.concepts.join(", ") : `Objective ${item.objectives.join(", ")}`;
    if (q.includes("term") || q.includes("define") || q.includes("jargon") || q.startsWith("/terms")) {
      return {
        reply: `Focus on how **${concepts}** apply to this ${TYPE_LABEL[item.type].toLowerCase()}. Watch for operational qualifiers like *first*, *after closure*, *least privilege*, or *minimum impact* — they usually narrow the answer down to one choice.`,
        examTrap: "Exam distractors are almost always real security practices that belong to a different phase or layer.",
        keyTakeaway: `Match the exact constraint in the prompt against ${concepts} before locking in your choice.`,
        followUps: ["Clarify the scenario constraints", "Give me a Socratic nudge"],
      };
    }
    if (q.includes("nudge") || q.includes("hint") || q.includes("socratic") || q.startsWith("/nudge")) {
      return {
        reply: `Re-read the timing and goal inside:\n> "${itemStemPreview(item, 140)}"\n\nAsk yourself: what exact outcome is the team trying to produce *right now*, and which option directly matches **${item.concepts[0] ?? `Objective ${item.objectives[0] ?? "that constraint"}`}**?`,
        keyTakeaway: "Identify the exact phase or operational constraint first, then eliminate choices built for a different stage.",
        followUps: ["Define key terms", "Clarify what the prompt is asking"],
      };
    }
    return {
      reply: `Separate the **scenario setup** from the **actual requirement** in Objective ${item.objectives.join(", ")} (${concepts}). Pin down *when* this action happens and *what* it needs to accomplish before comparing the options.`,
      examTrap: "Don't pick an option just because it sounds security-relevant — verify it fits the exact timing and scope asked.",
      keyTakeaway: "Isolate the single deciding constraint in the stem before reading the choices.",
      followUps: ["Define key terms", "Give me a Socratic nudge"],
    };
  }

  // 2. Post-miss detailed breakdown
  if (mode === "post_miss") {
    if (item.type === "mcq.single") {
      const r = lastResponse as ResponseFor<"mcq.single"> | null | undefined;
      const pickedChoice = item.choices.find((c) => c.id === r?.choice);
      const rightChoice = item.choices.find((c) => c.id === item.answer);
      const pickedL = pickedChoice ? choiceLetter(item.choices, pickedChoice.id) : null;
      const rightL = rightChoice ? choiceLetter(item.choices, rightChoice.id) : "?";

      if (q.includes("hook") || q.includes("memory") || q.includes("rule of thumb") || q.startsWith("/mnemonic")) {
        return {
          reply: `When a scenario tests **${item.concepts[0] ?? `Objective ${item.objectives[0] ?? "this concept"}`}**, anchor straight on **${rightL} (${rightChoice?.text ?? ""})**.\n\n${item.explanation}`,
          keyTakeaway: `Link "${item.concepts[0] ?? item.objectives[0] ?? "this clue"}" directly to "${rightChoice?.text ?? rightL}".`,
          followUps: [pickedL ? `Compare ${pickedL} vs ${rightL}` : "Walk through all choices", "Give me a real-world analogy"],
        };
      }

      return {
        reply: pickedChoice
          ? `**Choice ${pickedL}** solves a different problem than what the prompt is asking for. Here is how your pick stacks up against **Choice ${rightL}**:`
          : `Here is how the correct choice (**${rightL}**) satisfies the prompt's deciding requirement:`,
        examTrap: pickedChoice
          ? `Why ${pickedL} is tempting: ${pickedChoice.text} sounds closely related, but ${
              pickedChoice.why
                ? /^[A-Z][a-z]+(?:\s|$)/.test(pickedChoice.why)
                  ? pickedChoice.why.charAt(0).toLowerCase() + pickedChoice.why.slice(1)
                  : pickedChoice.why
                : "it belongs to a different phase or scope."
            }`
          : undefined,
        keyTakeaway: `${rightL} directly satisfies the prompt's core constraint: ${item.explanation}`,
        followUps: ["Give me a memory hook", "Walk through the remaining options"],
      };
    }

    if (item.type === "pbq.firewall" && lastGrade?.type === "pbq.firewall") {
      return {
        reply: `A few packet tests matched the wrong rule or fell through to the default action. Check the failed flows below against your rule order:\n\n${item.explanation}`,
        examTrap: "Firewall ACLs stop at the first matching rule top-to-bottom — a broad deny above a specific allow shadows the allow.",
        keyTakeaway: "Order specific allow rules before broader deny rules and verify port/protocol direction.",
        followUps: ["Walk me through step by step", "Give me a firewall PBQ checklist"],
      };
    }

    return {
      reply: `Your submission missed a key requirement on **Objective ${item.objectives.join(", ")}**.\n\n${itemExplanation}`,
      examTrap: `Most misses on ${TYPE_LABEL[item.type]} items come from skipping one placement constraint or ordering qualifier in the scenario.`,
      keyTakeaway: `Anchor on ${item.concepts[0] ?? `Objective ${item.objectives[0] ?? "the core rule"}`} before locking in your answer.`,
      followUps: ["Give me a memory hook", "Show a real-world example"],
    };
  }

  // 3. Post-correct deep dive
  if (item.type === "mcq.single") {
    const distractors = item.choices
      .map((c) => ({ c, letter: choiceLetter(item.choices, c.id) }))
      .filter(({ c }) => c.id !== item.answer)
      .slice(0, 3)
      .map(
        ({ c, letter }) =>
          `- **${letter} (${c.text})**: ${c.why ?? "Valid concept in another context, but misses the deciding constraint here."}`,
      )
      .join("\n");

    return {
      reply: `Clean solve. Here is why the other choices were planted as exam distractors:\n\n${distractors}\n\n${item.explanation}`,
      keyTakeaway: "Knowing why the wrong answers fail makes you immune to reworded versions of this question.",
      followUps: ["Test me with a quick twist", "Give a real-world example"],
    };
  }

  return {
    reply: `Solid answer. Why it holds up in practice:\n\n${itemExplanation}`,
    keyTakeaway: `You have the core rule for Objective ${item.objectives.join(", ")} — watch for edge cases where constraints invert.`,
    followUps: ["Test me with a quick twist", "Summarize this in one sentence"],
  };
}
