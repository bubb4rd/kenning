import { extractAcronymsFromNotes } from "./acronyms.ts";
import type { Item } from "./items.ts";
import { Pack } from "./pack.ts";

export interface RuleGenOptions {
  /** Source file name or title shown on the Personal Upload provenance badge. */
  sourceTitle: string;
  /** Optional pack title (defaults to sourceTitle). */
  packTitle?: string;
  /** Optional pack id slug. */
  packId?: string;
  /** Optional user-edited topic outline overriding raw Markdown heading names (plan §10b). */
  outlineOverrides?: Record<string, string>;
  now?: string;
}

export interface RuleGenResult {
  pack: Pack;
  stats: {
    matching: number;
    ordering: number;
    mcq: number;
    tf: number;
    flashcard: number;
    cloze: number;
    acronyms?: number;
  };
}

interface ClozeFact {
  prompt: string;
  answer: string;
  hint?: string;
  fullText: string;
  topic: string;
  page?: number;
}

/** Extract the proposed topic outline from Markdown headings for user editing before generation (plan §10b). */
export function extractNoteOutline(markdown: string): string[] {
  const topics: string[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const m = rawLine.trim().match(/^#{1,4}\s+(.+)$/);
    if (m) {
      const title = m[1]!.trim();
      if (title && !topics.includes(title)) topics.push(title);
    }
  }
  return topics.length > 0 ? topics : ["General"];
}

interface TermPair {
  term: string;
  def: string;
  topic: string;
  page?: number;
}

interface StepList {
  prompt: string;
  steps: string[];
  topic: string;
  page?: number;
}

interface TfFact {
  statement: string;
  answer: boolean;
  topic: string;
  page?: number;
}

function slugify(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "personal-notes";
}

/** Deterministic rotation so authored ordering steps aren't already in correctOrder. */
function rotateSteps<T>(items: T[]): T[] {
  if (items.length <= 1) return [...items];
  const shift = Math.max(1, Math.floor(items.length / 2));
  return [...items.slice(shift), ...items.slice(0, shift)];
}

/**
 * Deterministic No-AI generator for Markdown study notes (plan §10b):
 * - Headings (`#`, `##`) become objectives
 * - Markdown tables (`| Term | Definition |`) and `Term - Definition` / `Term: Definition` lines become Matching PBQs + MCQs with sibling distractors
 * - Numbered lists (`1. ... 2. ... 3. ...`) become Ordering PBQs
 * - `True:` / `False:` lines become True/False items
 * Every generated item carries provenance `origin: "personal_upload"`, `method: "rule_generated"`.
 */
export function buildPackFromNotes(markdown: string, options: RuleGenOptions): RuleGenResult {
  const lines = markdown.split(/\r?\n/);
  const topics: string[] = [];
  let currentTopic = "General";
  const ensureTopic = (name: string) => {
    const raw = name.trim() || "General";
    const clean = (options.outlineOverrides?.[raw] ?? raw).trim() || raw;
    if (!topics.includes(clean)) topics.push(clean);
    return clean;
  };

  const pairs: TermPair[] = [];
  const lists: StepList[] = [];
  const tfs: TfFact[] = [];
  const clozes: ClozeFact[] = [];

  let activeList: string[] = [];
  let activeListPrompt = "";
  let activeListPage: number | undefined;
  let currentPage: number | undefined;

  const flushList = () => {
    if (activeList.length >= 3) {
      lists.push({
        prompt: activeListPrompt || `Put the steps for ${currentTopic} in order.`,
        steps: [...activeList],
        topic: ensureTopic(currentTopic),
        page: activeListPage,
      });
    }
    activeList = [];
    activeListPrompt = "";
    activeListPage = undefined;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    // Page/slide marker emitted by PDF/DOCX/PPTX extractors
    const pageMarker = line.match(/^<!--\s*kenning:page=(\d+)\s*-->$/i);
    if (pageMarker) {
      flushList();
      const num = Number(pageMarker[1]);
      if (Number.isInteger(num) && num > 0) currentPage = num;
      continue;
    }

    // Heading
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    if (heading) {
      flushList();
      currentTopic = ensureTopic(heading[1]!);
      continue;
    }

    // Numbered list item -> ordering PBQ candidate
    const numbered = line.match(/^\d+[.)]\s+(.+)$/);
    if (numbered) {
      if (activeList.length === 0) {
        activeListPrompt = `Put the steps for "${currentTopic}" in the right order.`;
        activeListPage = currentPage;
      }
      activeList.push(numbered[1]!.trim());
      continue;
    }
    flushList();

    // True / False explicit markers
    const tfMatch = line.match(/^(?:[-*]\s+)?(true|false)\s*[:\-–]\s*(.+)$/i);
    if (tfMatch) {
      tfs.push({
        answer: tfMatch[1]!.toLowerCase() === "true",
        statement: tfMatch[2]!.trim(),
        topic: ensureTopic(currentTopic),
        page: currentPage,
      });
      continue;
    }

    // Highlighted cloze text: `==answer==` or Anki `{{c1::answer}}` / `{{c1::answer::hint}}` (plan §10b)
    // Supports colons inside IPv6/MAC/IP:port answers.
    const clozeRe = /\{\{c\d+::([\s\S]+?)\}\}|==([^=]{2,80})==/gi;
    const splitCloze = (body: string): { answer: string; hint?: string } => {
      const trimmed = body.trim();
      if (/^[0-9a-fA-F:]+$/.test(trimmed)) return { answer: trimmed };
      const sepIdx = body.lastIndexOf("::");
      if (sepIdx >= 0) {
        const left = body.slice(0, sepIdx).trim();
        const right = body.slice(sepIdx + 2).trim();
        if (left) return { answer: left, hint: right || undefined };
      }
      return { answer: trimmed };
    };
    const stripClozes = (s: string) =>
      s
        .replace(/\{\{c\d+::([\s\S]+?)\}\}/gi, (_, body: string) => splitCloze(body).answer)
        .replace(/==([^=]+)==/g, "$1");
    const clozeMatches = [...line.matchAll(clozeRe)];
    if (clozeMatches.length > 0) {
      const cleaned = line.replace(/^(?:[-*]\s+)?/, "");
      const offset = line.length - cleaned.length;
      const fullText = stripClozes(cleaned);
      for (const m of clozeMatches) {
        const isAnki = m[1] !== undefined;
        const parsed = isAnki ? splitCloze(m[1]!) : { answer: m[2]!.trim(), hint: undefined };
        const answer = parsed.answer;
        if (answer.length < 2) continue;
        const hint = parsed.hint;
        const matchStart = (m.index ?? 0) - offset;
        const matchEnd = matchStart + m[0].length;
        const before = stripClozes(cleaned.slice(0, Math.max(0, matchStart)));
        const after = stripClozes(cleaned.slice(Math.max(0, matchEnd)));
        const blank = hint ? `[${hint}]` : "[_____]";
        clozes.push({
          prompt: `${before}${blank}${after}`,
          answer,
          hint,
          fullText,
          topic: ensureTopic(currentTopic),
          page: currentPage,
        });
      }
      continue;
    }

    // Markdown table row: | Term | Definition | (supports escaped `\|` inside cells)
    if (line.startsWith("|") && line.endsWith("|")) {
      const cells = line
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((c) => c.replace(/\\\|/g, "|").trim());
      if (cells.length >= 2) {
        const [a, b] = cells;
        const isSeparator = /^[-:\s]+$/.test(a!) && /^[-:\s]+$/.test(b!);
        const isHeader =
          /^(term|concept|protocol|item|name|port|service|command|layer|attack|control|acronym|tool|category|metric|field|device)$/i.test(
            a!,
          );
        if (!isSeparator && !isHeader && a && b) {
          pairs.push({ term: a, def: b, topic: ensureTopic(currentTopic), page: currentPage });
        }
      }
      continue;
    }

    // Bullet or bare "Term - Definition", "**Term:** Definition", "**Term**: Definition", or "Term: Definition"
    // (allows hyphens inside terms like Wi-Fi / SHA-256 / Man-in-the-Middle)
    const kv = line.match(
      /^(?:[-*]\s+)?(?:\*\*([^*\n]{2,60}?):\*\*|(?:\*\*([^*\n]{2,60}?)\*\*|([^:*–—\n]{2,60}?))\s*(?::|–|—|\s-\s))\s+(.{4,})$/,
    );
    if (kv) {
      const term = (kv[1] ?? kv[2] ?? kv[3] ?? "").trim();
      const def = kv[4]!.trim();
      if (term.length >= 2 && def.length >= 4) {
        pairs.push({ term, def, topic: ensureTopic(currentTopic), page: currentPage });
      }
    }
  }
  flushList();

  return assemblePersonalPack(topics, pairs, lists, tfs, clozes, options, markdown);
}

/** RFC 4180 single-line delimiter parser supporting quoted fields and escaped `""`. */
function parseDelimitedLine(line: string, sep: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"' && current.length === 0) {
      inQuotes = true;
    } else if (ch === sep) {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Parse CSV or Quizlet-style TSV (`term,definition` or `term\tdefinition`) into a No-AI personal pack. */
export function buildPackFromCsv(text: string, options: RuleGenOptions): RuleGenResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const pairs: TermPair[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const sep = line.includes("\t") ? "\t" : ",";
    const cols = parseDelimitedLine(line, sep);
    if (cols.length < 2) continue;
    const term = cols[0]!;
    const def = cols.slice(1).join(sep === "," ? ", " : " ").trim();
    if (!term || !def) continue;
    if (i === 0 && /^(term|front|question)$/i.test(term) && /^(definition|back|answer)$/i.test(def)) continue;
    pairs.push({ term, def, topic: "Imported Terms" });
  }

  return assemblePersonalPack(["Imported Terms"], pairs, [], [], [], options);
}

function assemblePersonalPack(
  rawTopics: string[],
  pairs: TermPair[],
  lists: StepList[],
  tfs: TfFact[],
  clozes: ClozeFact[],
  options: RuleGenOptions,
  rawSourceText = "",
): RuleGenResult {
  const topics = rawTopics.length > 0 ? rawTopics : ["General"];
  const packId = options.packId ?? `upload-${slugify(options.sourceTitle)}`.slice(0, 48);
  const packTitle = options.packTitle ?? options.sourceTitle;
  const now = options.now ?? new Date().toISOString();

  const objectiveByTopic = new Map<string, string>();
  const objectives = topics.map((title, idx) => {
    const id = `1.${idx + 1}`;
    objectiveByTopic.set(title, id);
    return { id, domainId: "1", title };
  });

  const provFor = (page?: number) => ({
    origin: "personal_upload" as const,
    method: "rule_generated" as const,
    sourceRef: page ? { title: options.sourceTitle, page } : { title: options.sourceTitle },
    provider: null,
    packVersion: `${packId}@0.1.0`,
    createdAt: now,
  });

  const items: Item[] = [];
  let matchingCount = 0;
  let orderingCount = 0;
  let mcqCount = 0;
  let tfCount = 0;
  let flashcardCount = 0;
  let clozeCount = 0;

  // Group pairs by topic to build Matching PBQs (up to 5 pairs per matching item) + MCQs with sibling distractors.
  const pairsByTopic = new Map<string, TermPair[]>();
  for (const p of pairs) {
    const arr = pairsByTopic.get(p.topic) ?? [];
    // Deduplicate terms within a topic
    if (!arr.some((x) => x.term.toLowerCase() === p.term.toLowerCase())) {
      arr.push(p);
    }
    pairsByTopic.set(p.topic, arr);
  }

  for (const [topic, topicPairs] of pairsByTopic) {
    const objId = objectiveByTopic.get(topic) ?? "1.1";

    // Recall flashcards for quick spaced repetition
    for (const p of topicPairs) {
      flashcardCount++;
      items.push({
        id: `card-${slugify(topic)}-${flashcardCount}`,
        type: "flashcard",
        objectives: [objId],
        concepts: [slugify(p.term)],
        difficulty: 0.25,
        provenance: provFor(p.page),
        front: p.term,
        back: p.def,
        explanation: `${p.term}: ${p.def}`,
      });
    }

    // Matching PBQs in chunks of 4 (min 2 pairs)
    for (let i = 0; i < topicPairs.length; i += 4) {
      const chunk = topicPairs.slice(i, i + 4);
      if (chunk.length < 2) continue;
      matchingCount++;
      const left = chunk.map((p, idx) => ({ id: `l${idx + 1}`, text: p.term }));
      const rotated = rotateSteps(chunk.map((p, idx) => ({ id: `r${idx + 1}`, text: p.def })));
      const pairsMap: Record<string, string> = {};
      chunk.forEach((_, idx) => {
        pairsMap[`l${idx + 1}`] = `r${idx + 1}`;
      });
      items.push({
        id: `match-${slugify(topic)}-${matchingCount}`,
        type: "matching",
        objectives: [objId],
        concepts: [slugify(topic)],
        difficulty: 0.4,
        provenance: provFor(chunk[0]?.page),
        prompt: `Match each term from "${topic}" to its definition.`,
        left,
        right: rotated,
        pairs: pairsMap,
        explanation: chunk.map((p) => `${p.term}: ${p.def}`).join(" · "),
      });
    }

    // MCQs using sibling definitions as distractors (plan §10b)
    const distractorPool = topicPairs.length >= 3 ? topicPairs : pairs;
    if (distractorPool.length >= 3) {
      topicPairs.forEach((target, idx) => {
        const distractors = distractorPool
          .filter((p) => p.term !== target.term && p.def !== target.def)
          .slice(0, 3);
        if (distractors.length < 2) return;
        mcqCount++;
        const rawChoices = [
          {
            id: "a",
            text: target.def,
            why: `Correct. Matches "${target.term}" in ${options.sourceTitle}.`,
            isRight: true,
          },
          ...distractors.map((d, j) => ({
            id: String.fromCharCode(98 + j),
            text: d.def,
            why: `That describes "${d.term}", not "${target.term}".`,
            isRight: false,
          })),
        ];
        // Deterministically rotate choices so the correct answer isn't always "a".
        const shift = idx % rawChoices.length;
        const rotated = [...rawChoices.slice(shift), ...rawChoices.slice(0, shift)];
        const choices = rotated.map((c, pos) => ({
          id: String.fromCharCode(97 + pos),
          text: c.text,
          why: c.why,
        }));
        const answerId = choices[rotated.findIndex((c) => c.isRight)]!.id;
        items.push({
          id: `mcq-${slugify(topic)}-${mcqCount}`,
          type: "mcq.single",
          objectives: [objId],
          concepts: [slugify(target.term)],
          difficulty: 0.35,
          provenance: provFor(target.page),
          stem: `Based on ${options.sourceTitle} (${topic}), which description BEST matches "${target.term}"?`,
          choices,
          answer: answerId,
          explanation: `${target.term}: ${target.def}`,
        });
      });
    }
  }

  // Ordering PBQs from numbered lists
  for (const list of lists) {
    const objId = objectiveByTopic.get(list.topic) ?? "1.1";
    orderingCount++;
    const orderedSteps = list.steps.map((text, idx) => ({ id: `s${idx + 1}`, text }));
    const correctOrder = orderedSteps.map((s) => s.id);
    const shuffledSteps = rotateSteps(orderedSteps);
    items.push({
      id: `ord-${slugify(list.topic)}-${orderingCount}`,
      type: "ordering",
      objectives: [objId],
      concepts: [slugify(list.topic)],
      difficulty: 0.45,
      provenance: provFor(list.page),
      prompt: list.prompt,
      steps: shuffledSteps,
      correctOrder,
      explanation: `Correct order: ${list.steps.map((s, i) => `${i + 1}. ${s}`).join(" → ")}`,
    });
  }

  // True/False items
  for (const fact of tfs) {
    const objId = objectiveByTopic.get(fact.topic) ?? "1.1";
    tfCount++;
    items.push({
      id: `tf-${slugify(fact.topic)}-${tfCount}`,
      type: "tf",
      objectives: [objId],
      concepts: [slugify(fact.topic)],
      difficulty: 0.25,
      provenance: provFor(fact.page),
      statement: fact.statement,
      answer: fact.answer,
      explanation: `Marked ${fact.answer ? "True" : "False"} in ${options.sourceTitle}.`,
    });
  }

  // Cloze cards from ==highlighted== text or Anki {{c1::...}} syntax (plan §10b)
  for (const c of clozes) {
    const objId = objectiveByTopic.get(c.topic) ?? "1.1";
    clozeCount++;
    items.push({
      id: `cloze-${slugify(c.topic)}-${clozeCount}`,
      type: "short_answer",
      objectives: [objId],
      concepts: [slugify(c.answer)],
      difficulty: 0.3,
      provenance: provFor(c.page),
      prompt: `Fill in the blank: ${c.prompt}`,
      accepted: [c.answer],
      placeholder: c.hint ? `Hint: ${c.hint}` : undefined,
      explanation: c.fullText,
    });
  }

  if (items.length === 0) {
    throw new Error(
      "Could not extract any study items. Add 'Term: Definition' lines, ==highlighted cloze== text, a Markdown table, a numbered list (3+ steps), or CSV rows.",
    );
  }

  const extractedAcronyms = rawSourceText
    ? extractAcronymsFromNotes(rawSourceText, objectiveByTopic, options.outlineOverrides)
    : [];

  const pack = Pack.parse({
    id: packId,
    version: "0.1.0",
    title: packTitle,
    license: "Personal Upload (private)",
    certification: { name: packTitle, vendor: "Personal Notes (No-AI)" },
    exams: [
      {
        code: "NOTES",
        title: `${packTitle} Practice`,
        blueprint: {
          maxQuestions: Math.max(10, items.length),
          minutes: Math.max(15, Math.min(90, items.length * 2)),
          scale: { min: 0, max: 100 },
          passingScore: 75,
          pbqFirst: true,
          domains: [{ id: "1", title: "Notes Outline", weight: 1 }],
        },
        objectives,
        ...(extractedAcronyms.length > 0 ? { acronyms: extractedAcronyms } : {}),
      },
    ],
    items,
  });

  return {
    pack,
    stats: {
      matching: matchingCount,
      ordering: orderingCount,
      mcq: mcqCount,
      tf: tfCount,
      flashcard: flashcardCount,
      cloze: clozeCount,
      acronyms: extractedAcronyms.length,
    },
  };
}
