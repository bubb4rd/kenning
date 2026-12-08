import {
  checkPack,
  EXAM_ELIGIBLE,
  normalizeObjectiveId,
  Pack,
  primaryDomainForItem,
  type Item,
} from "@kenning/core";
import type { EvalFinding, EvalItemScore, EvalOptions, EvalReport } from "./types.ts";

/** Authoritative primary-source hosts allowed for Kenning curated citations. */
export const PRIMARY_SOURCE_ALLOWLIST = new Set([
  "csrc.nist.gov",
  "pages.nist.gov",
  "nvlpubs.nist.gov",
  "nist.gov",
  "datatracker.ietf.org",
  "rfc-editor.org",
  "owasp.org",
  "cheatsheetseries.owasp.org",
  "attack.mitre.org",
  "cwe.mitre.org",
  "cve.mitre.org",
  "cisa.gov",
  "comptia.org",
  "ieee.org",
  "standards.ieee.org",
  "wi-fi.org",
  "cisecurity.org",
  "pcisecuritystandards.org",
  "eur-lex.europa.eu",
  "docs.oasis-open.org",
  "aicpa-cima.com",
  "first.org",
  "iso.org",
  "iana.org",
  "learn.microsoft.com",
  "support.apple.com",
  "developer.android.com",
  "man7.org",
  "usb.org",
  "uefi.org",
  "nvmexpress.org",
  "pcisig.com",
  "bluetooth.com",
  "nfc-forum.org",
  "vesa.org",
  "snia.org",
]);

/** Known untrusted, crowd-edited, blog, or brain-dump hosts that must hard-fail. */
const BLOCKED_SOURCE_HOSTS = new Set([
  "wikipedia.org",
  "en.wikipedia.org",
  "medium.com",
  "reddit.com",
  "quora.com",
  "quizlet.com",
  "examtopics.com",
  "passleader.com",
  "pass4sure.com",
  "braindump.com",
  "blogspot.com",
  "wordpress.com",
  "substack.com",
  "youtube.com",
  "youtu.be",
]);

const STOPWORDS = new Set([
  "about", "above", "access", "account", "accounts", "action", "actions", "activity", "admin",
  "administrator", "after", "against", "alerts", "allow", "allows", "also", "always", "among",
  "analyst", "application", "applications", "apply", "approach", "attack", "attacker", "attackers",
  "attacks", "based", "because", "before", "being", "below", "best", "between", "block", "both",
  "business", "cannot", "change", "check", "choose", "client", "clients", "cloud", "common",
  "company", "component", "configuration", "configure", "control", "controls", "corporate", "could",
  "critical", "customer", "data", "default", "deploy", "described", "describes", "detect", "device",
  "devices", "different", "directly", "does", "domain", "during", "each", "employee", "employees",
  "enable", "endpoint", "endpoints", "enforce", "engineer", "ensure", "enterprise", "environment",
  "every", "example", "external", "failed", "false", "file", "files", "first", "following", "from",
  "full", "give", "given", "group", "have", "help", "high", "host", "hosts", "identify", "impact",
  "implement", "incident", "include", "including", "information", "infrastructure", "internal",
  "internet", "into", "issue", "just", "keep", "keys", "known", "last", "layer", "least", "less",
  "level", "likely", "local", "logs", "make", "manage", "management", "many", "method", "might",
  "mode", "model", "more", "most", "multiple", "must", "need", "needs", "network", "networks",
  "never", "next", "none", "only", "open", "operating", "organization", "organizational", "other",
  "over", "packet", "packets", "password", "passwords", "perform", "physical", "plan", "point",
  "policies", "policy", "port", "ports", "practice", "prevent", "primary", "private", "process",
  "production", "program", "protect", "protocol", "protocols", "provide", "provides", "public",
  "reduce", "remote", "report", "require", "required", "requires", "resource", "resources",
  "response", "review", "risk", "role", "rule", "rules", "running", "same", "scenario", "secure",
  "security", "select", "send", "sensitive", "server", "servers", "service", "services", "session",
  "setting", "settings", "should", "single", "site", "software", "some", "source", "specific",
  "staff", "standard", "state", "step", "steps", "still", "stop", "storage", "such", "support",
  "system", "systems", "target", "team", "technique", "technology", "test", "testing", "than",
  "that", "their", "them", "then", "there", "these", "they", "this", "threat", "through", "time",
  "tool", "tools", "traffic", "true", "type", "types", "unauthorized", "under", "update", "used",
  "user", "users", "using", "valid", "vendor", "verify", "vulnerability", "want", "wants", "what",
  "when", "where", "which", "while", "will", "with", "within", "without", "work", "workstation",
  "would", "your",
]);

const GENERIC_ACRONYMS = new Set([
  "BEST", "MOST", "ONLY", "TWO", "THREE", "NOT", "EXCEPT", "LEAST", "ALL", "NONE", "AND", "FOR",
  "THE", "TCP", "UDP", "HTTP", "HTTPS", "DNS", "SSH", "URL", "URI", "API", "SQL", "LAN", "WAN",
  "SOC", "CLI", "PDF", "USB", "CPU", "RAM", "CEO", "CFO", "CISO", "CIO", "IT", "IP", "OS", "ID",
  "HR", "VP", "QA", "US", "EU", "UK", "PM", "AM", "KB", "MB", "GB", "TB", "SLA", "NDA",
]);

const ABSOLUTE_RE = /\b(always|never|completely|exclusively|guaranteed|every single|eliminates all|100%)\b/i;
const ABOVE_NONE_RE = /\b(all|none)\s+of\s+the\s+above\b/i;
const WEAK_WHY_BOILERPLATE_RE =
  /^(incorrect|wrong|not correct|false|no|invalid|wrong answer|not the right answer|this is wrong|this is incorrect)[.!?\s]*$/i;
const NEGATIVE_STEM_RE = /\b(NOT|EXCEPT|LEAST)\b|all of the following except/i;
const FINITE_VERB_RE = /\b(is|are|was|were|provides|prevents|allows|blocks|enforces|requires|ensures|uses|replaces|eliminates|reduces|stops|protects|validates|detects|runs|sends|creates|encrypts|authenticates|inspects|isolates|maps|tracks)\b/i;

export function promptTextOf(item: Item): string {
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return item.stem;
    case "tf":
      return item.statement;
    case "flashcard":
      return item.front;
    case "short_answer":
    case "matching":
    case "ordering":
      return item.prompt;
    case "pbq.firewall":
    case "pbq.config":
    case "pbq.log":
    case "pbq.topology":
    case "pbq.terminal":
    case "pbq.hotspot":
      return item.scenario;
  }
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function extractRareTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const tok of tokenizeWords(text)) {
    if (tok.length >= 4 && !STOPWORDS.has(tok) && !/^\d+$/.test(tok)) {
      out.add(tok);
    }
  }
  return out;
}

function extractRareAcronyms(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.match(/\b[A-Z][A-Z0-9-]{2,}\b/g) ?? [];
  for (const m of matches) {
    if (!GENERIC_ACRONYMS.has(m)) out.add(m);
  }
  return out;
}

function wordTrigrams(text: string): Set<string> {
  const words = tokenizeWords(text);
  const set = new Set<string>();
  for (let i = 0; i <= words.length - 3; i++) {
    set.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  return set;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

function isSentenceChoice(text: string): boolean {
  const t = text.trim();
  const words = t.split(/\s+/).length;
  return /[.!?]$/.test(t) || (words >= 10 && FINITE_VERB_RE.test(t));
}

function isShortNounPhrase(text: string): boolean {
  const t = text.trim();
  const words = t.split(/\s+/).length;
  return words <= 4 && !/[.!?]$/.test(t) && !FINITE_VERB_RE.test(t);
}

function startsWithVowelSound(text: string): boolean {
  const cleaned = text.trim().replace(/^["'`(]+/, "");
  if (/^(user|use|uni|one|once|eu)/i.test(cleaned)) return false;
  if (/^(hour|honest|honor|heir|hsm|sql|ssh|ssl|sftp|smtp|snmp|siem|soar|sbom|sla|sdr|fido|mfa|mdm|mttr|mtbf|ndp|ndr|ntp|xdr|edr|ldap|ldaps)/i.test(cleaned)) {
    return true;
  }
  return /^[aeiou]/i.test(cleaned);
}

function hostMatchesSet(hostname: string, set: Set<string>): boolean {
  const lower = hostname.toLowerCase().replace(/^www\./, "");
  if (set.has(lower)) return true;
  for (const allowed of set) {
    if (lower.endsWith(`.${allowed}`)) return true;
  }
  return false;
}

function matchesFilter(pack: Pack, item: Item, filter?: string): boolean {
  if (!filter || !filter.trim()) return true;
  const f = filter.trim().toLowerCase();
  if (item.id.toLowerCase() === f) return true;
  if (item.objectives.some((o) => o.toLowerCase() === f || o.toLowerCase().startsWith(`${f}.`))) return true;
  const domainTarget = f.replace(/\.0$/, "");
  for (const exam of pack.exams) {
    const dom = primaryDomainForItem(exam, item);
    if (dom && dom.toLowerCase() === domainTarget) return true;
  }
  return false;
}

function lintMcqChoices(item: Extract<Item, { type: "mcq.single" | "mcq.multi" }>): EvalFinding[] {
  const findings: EvalFinding[] = [];
  const add = (ruleId: string, severity: "error" | "warning", message: string, detail?: string) =>
    findings.push({ ruleId, severity, tier: "tier1", itemId: item.id, message, detail });

  const isCorrect = (id: string) => (item.type === "mcq.single" ? item.answer === id : item.answers.includes(id));
  const correctChoices = item.choices.filter((c) => isCorrect(c.id));
  const distractors = item.choices.filter((c) => !isCorrect(c.id));

  // 1. mcq/length-bias (single-choice)
  if (item.type === "mcq.single" && correctChoices[0] && distractors.length > 0) {
    const avgOther = distractors.reduce((s, c) => s + c.text.length, 0) / distractors.length;
    const diff = correctChoices[0].text.length - avgOther;
    if (avgOther > 0 && diff >= 12 && correctChoices[0].text.length > avgOther * 1.35) {
      add(
        "mcq/length-bias",
        "warning",
        `correct choice (${correctChoices[0].text.length} chars) is ${(correctChoices[0].text.length / avgOther).toFixed(2)}x longer than distractor avg (${Math.round(avgOther)} chars)`,
      );
    }
  }

  // 2. mcq/lexical-giveaway
  const stemTokens = extractRareTokens(item.stem);
  const stemAcronyms = extractRareAcronyms(item.stem);
  const distractorTokens = new Set(distractors.flatMap((d) => [...extractRareTokens(d.text)]));
  const distractorAcronyms = new Set(distractors.flatMap((d) => [...extractRareAcronyms(d.text)]));

  if (item.type === "mcq.single" && correctChoices[0]) {
    const cTokens = extractRareTokens(correctChoices[0].text);
    const cAcronyms = extractRareAcronyms(correctChoices[0].text);
    const leakedAcronyms = [...cAcronyms].filter((a) => stemAcronyms.has(a) && !distractorAcronyms.has(a));
    const acroLower = new Set(leakedAcronyms.map((a) => a.toLowerCase()));
    const leakedTokens = [...cTokens].filter(
      (t) => !acroLower.has(t) && stemTokens.has(t) && !distractorTokens.has(t),
    );
    if (leakedTokens.length >= 2 || leakedAcronyms.length >= 1) {
      const cues = [...leakedAcronyms, ...leakedTokens].slice(0, 4).join(", ");
      add(
        "mcq/lexical-giveaway",
        "warning",
        `correct choice shares rare stem token(s)/acronym(s) absent from all distractors: ${cues}`,
      );
    }
  }

  // 3. mcq/absolute-words
  const hasAboveNone = item.choices.find((c) => ABOVE_NONE_RE.test(c.text));
  if (hasAboveNone) {
    add("mcq/absolute-words", "warning", `uses disallowed "${hasAboveNone.text.trim()}" option`);
  } else {
    const distAbs = distractors.filter((d) => ABSOLUTE_RE.test(d.text)).length;
    const corrAbs = correctChoices.filter((c) => ABSOLUTE_RE.test(c.text)).length;
    if (distAbs >= 2 && corrAbs === 0) {
      add(
        "mcq/absolute-words",
        "warning",
        `${distAbs} distractors use absolute qualifiers (always/never/completely/exclusively) while correct choice does not`,
      );
    } else if (corrAbs > 0 && distAbs === 0) {
      add(
        "mcq/absolute-words",
        "warning",
        `correct choice uses absolute qualifier (always/never/completely/exclusively) while distractors do not`,
      );
    }
  }

  // 4. mcq/non-parallel (indefinite article cueing + sentence vs short noun-phrase outlier)
  const articleMatch = item.stem.trim().match(/\b(an?)\s*[?:._-]*$/i);
  if (articleMatch) {
    const expectsVowel = articleMatch[1]!.toLowerCase() === "an";
    const matching = item.choices.filter((c) => startsWithVowelSound(c.text) === expectsVowel);
    if (matching.length > 0 && matching.length < item.choices.length) {
      add(
        "mcq/non-parallel",
        "warning",
        `stem ends with "${articleMatch[1]}" which grammatically cues vowel/consonant starting choices`,
      );
    }
  }
  const sentenceCount = item.choices.filter((c) => isSentenceChoice(c.text)).length;
  const shortPhraseCount = item.choices.filter((c) => isShortNounPhrase(c.text)).length;
  if (
    item.choices.length >= 4 &&
    ((sentenceCount === 1 && shortPhraseCount === item.choices.length - 1) ||
      (shortPhraseCount === 1 && sentenceCount === item.choices.length - 1))
  ) {
    add(
      "mcq/non-parallel",
      "warning",
      "choices mix 1 full sentence with short noun phrases (or vice versa); make choice grammar parallel",
    );
  }

  // 5. mcq/weak-why
  for (const d of distractors) {
    const why = (d.why ?? "").trim();
    if (!why || why.length < 20 || WEAK_WHY_BOILERPLATE_RE.test(why)) {
      add(
        "mcq/weak-why",
        "warning",
        `distractor "${d.id}" has boilerplate or overly brief explanation (${why.length} chars)`,
      );
    }
  }

  return findings;
}

function lintSourceGrounding(item: Item): EvalFinding[] {
  const findings: EvalFinding[] = [];
  if (item.provenance.origin !== "kenning_curated") return findings;

  const ref = item.provenance.sourceRef;
  if (!ref) {
    findings.push({
      ruleId: "source/missing-ref",
      severity: "warning",
      tier: "tier1",
      itemId: item.id,
      message: "curated item is missing authoritative provenance.sourceRef citation",
    });
    return findings;
  }

  if (ref.url) {
    try {
      const parsed = new URL(ref.url);
      if (hostMatchesSet(parsed.hostname, BLOCKED_SOURCE_HOSTS)) {
        findings.push({
          ruleId: "source/untrusted-domain",
          severity: "error",
          tier: "tier1",
          itemId: item.id,
          message: `disallowed source domain "${parsed.hostname}" — cite an official primary standard instead`,
        });
      } else if (!hostMatchesSet(parsed.hostname, PRIMARY_SOURCE_ALLOWLIST)) {
        findings.push({
          ruleId: "source/untrusted-domain",
          severity: "warning",
          tier: "tier1",
          itemId: item.id,
          message: `source host "${parsed.hostname}" is not on the primary-standards allowlist`,
        });
      }
      if (parsed.pathname === "" || parsed.pathname === "/") {
        findings.push({
          ruleId: "source/bare-homepage",
          severity: "warning",
          tier: "tier1",
          itemId: item.id,
          message: `sourceRef.url "${ref.url}" points to a bare homepage; link to the specific standard/document`,
        });
      }
    } catch {
      findings.push({
        ruleId: "source/invalid-url",
        severity: "error",
        tier: "tier1",
        itemId: item.id,
        message: `invalid sourceRef.url: "${ref.url}"`,
      });
    }
  }

  return findings;
}

/**
 * Run all Tier 1 deterministic checks (zero network, zero LLM cost) over a parsed or raw pack.
 */
export function evaluatePackStatic(raw: unknown, options: EvalOptions = {}): EvalReport {
  const evaluatedAt = new Date().toISOString();
  const parsed = Pack.safeParse(raw);

  if (!parsed.success) {
    const findings: EvalFinding[] = parsed.error.issues.map((iss) => ({
      ruleId: "pack/schema-invalid",
      severity: "error",
      tier: "tier1",
      itemId: null,
      message: `${iss.path.join(".") || "(root)"}: ${iss.message}`,
    }));
    return finalizeReport(
      {
        id: "(invalid)",
        version: "0.0.0",
        title: "Invalid Pack",
        items: [],
      },
      findings,
      0,
      0,
      options,
      evaluatedAt,
    );
  }

  const pack = parsed.data;
  const targetItems = pack.items.filter((i) => matchesFilter(pack, i, options.filter));
  const targetIdSet = new Set(targetItems.map((i) => i.id));
  const findings: EvalFinding[] = [];

  // 1. Core PBQ solvability, empty-submission, and mutation checks (pure @kenning/core)
  for (const iss of checkPack(pack)) {
    if (!targetIdSet.has(iss.itemId)) continue;
    findings.push({
      ruleId: iss.ruleId,
      severity: iss.severity,
      tier: "tier1",
      itemId: iss.itemId,
      message: iss.message,
    });
  }

  // 2. Per-item MCQ tells + source grounding
  for (const item of targetItems) {
    if (item.type === "mcq.single" || item.type === "mcq.multi") {
      findings.push(...lintMcqChoices(item));
    }
    findings.push(...lintSourceGrounding(item));
  }

  // 3. Exact & near-duplicate prompt detection (token 3-gram Jaccard >= 0.45)
  const seenPrompts = new Map<string, string>();
  const shinglesById = new Map<string, Set<string>>();
  for (const item of pack.items) {
    const prompt = promptTextOf(item);
    const norm = prompt.trim().toLowerCase();
    const prev = seenPrompts.get(norm);
    if (prev) {
      if (targetIdSet.has(item.id) || targetIdSet.has(prev)) {
        findings.push({
          ruleId: "pack/duplicate-prompt",
          severity: "error",
          tier: "tier1",
          itemId: item.id,
          message: `exact duplicate prompt shared with "${prev}"`,
        });
      }
    } else {
      seenPrompts.set(norm, item.id);
    }

    const words = tokenizeWords(prompt);
    if (words.length >= 6) {
      shinglesById.set(item.id, wordTrigrams(prompt));
    }
  }

  const shingleEntries = [...shinglesById.entries()];
  for (let i = 0; i < shingleEntries.length; i++) {
    const [idA, setA] = shingleEntries[i]!;
    for (let j = i + 1; j < shingleEntries.length; j++) {
      const [idB, setB] = shingleEntries[j]!;
      if (!targetIdSet.has(idA) && !targetIdSet.has(idB)) continue;
      if (seenPrompts.get(promptTextOf(pack.items.find((x) => x.id === idA)!).trim().toLowerCase()) === idB) {
        continue;
      }
      const sim = jaccardSimilarity(setA, setB);
      if (sim >= 0.45 && sim < 1) {
        findings.push({
          ruleId: "pack/near-duplicate",
          severity: "warning",
          tier: "tier1",
          itemId: idB,
          message: `near-duplicate stem/scenario with "${idA}" (3-gram Jaccard ${sim.toFixed(2)})`,
        });
      }
    }
  }

  // 4. Pack-wide statistical checks (run only when not filtered to a single item)
  if (!options.filter) {
    const singleMcqs = pack.items.filter((i) => i.type === "mcq.single");
    if (singleMcqs.length >= 12) {
      const counts = new Map<string, number>();
      let strictlyLongestCorrect = 0;
      for (const m of singleMcqs) {
        counts.set(m.answer, (counts.get(m.answer) ?? 0) + 1);
        const correct = m.choices.find((c) => c.id === m.answer);
        const others = m.choices.filter((c) => c.id !== m.answer);
        if (correct && others.length > 0) {
          const maxOther = Math.max(...others.map((o) => o.text.length));
          if (correct.text.length > maxOther) strictlyLongestCorrect++;
        }
      }
      for (const [letter, count] of counts) {
        const pct = Math.round((count / singleMcqs.length) * 100);
        if (pct > 40) {
          findings.push({
            ruleId: "mcq/answer-skew",
            severity: "warning",
            tier: "tier1",
            itemId: null,
            message: `choice "${letter}" is correct on ${count}/${singleMcqs.length} (${pct}%) of single-choice MCQs (>40%)`,
          });
        }
      }
      const longestShare = strictlyLongestCorrect / singleMcqs.length;
      if (longestShare > 0.32) {
        const pct = Math.round(longestShare * 100);
        findings.push({
          ruleId: "mcq/longest-choice-skew",
          severity: "warning",
          tier: "tier1",
          itemId: null,
          message: `strictly longest choice is correct on ${strictlyLongestCorrect}/${singleMcqs.length} (${pct}%) of single-choice MCQs (>32% target; ~25% chance baseline)`,
        });
      }
    }

    const allMcqs = pack.items.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi");
    if (allMcqs.length >= 10) {
      const negativeCount = allMcqs.filter((m) => NEGATIVE_STEM_RE.test(m.stem)).length;
      if (negativeCount / allMcqs.length > 0.1) {
        findings.push({
          ruleId: "mcq/negative-overuse",
          severity: "warning",
          tier: "tier1",
          itemId: null,
          message: `${negativeCount}/${allMcqs.length} (${Math.round((negativeCount / allMcqs.length) * 100)}%) MCQs use negative stems (NOT/EXCEPT/LEAST; limit <=10%)`,
        });
      }
    }

    // Domain drift & objective coverage
    const minPerObj = options.minItemsPerObjective ?? 2;
    for (const exam of pack.exams) {
      const eligible = pack.items.filter(
        (i) => EXAM_ELIGIBLE[i.type] && primaryDomainForItem(exam, i) !== null,
      );
      const coveredAll = new Set<string>();
      const eligibleByObj = new Map<string, number>();
      for (const item of pack.items) {
        for (const ref of item.objectives) {
          const id = normalizeObjectiveId(exam, ref);
          if (!id) continue;
          coveredAll.add(id);
          if (EXAM_ELIGIBLE[item.type]) {
            eligibleByObj.set(id, (eligibleByObj.get(id) ?? 0) + 1);
          }
        }
      }
      const uncovered = exam.objectives.filter((o) => !coveredAll.has(o.id)).map((o) => o.id);
      if (uncovered.length > 0) {
        findings.push({
          ruleId: "pack/uncovered-objective",
          severity: "warning",
          tier: "tier1",
          itemId: null,
          message: `${exam.code}: ${uncovered.length} objective(s) have zero items: ${uncovered.join(", ")}`,
        });
      }
      if (eligible.length >= 20) {
        for (const d of exam.blueprint.domains) {
          const count = eligible.filter((i) => primaryDomainForItem(exam, i) === d.id).length;
          const share = count / eligible.length;
          const drift = share - d.weight;
          if (Math.abs(drift) > 0.05) {
            findings.push({
              ruleId: "pack/domain-drift",
              severity: "warning",
              tier: "tier1",
              itemId: null,
              message: `${exam.code} Domain ${d.id}.0 (${d.title}) is ${Math.round(share * 100)}% vs ${Math.round(d.weight * 100)}% target (drift ${drift > 0 ? "+" : ""}${Math.round(drift * 100)}%)`,
            });
          }
        }
        const thin = exam.objectives
          .filter((o) => (eligibleByObj.get(o.id) ?? 0) > 0 && (eligibleByObj.get(o.id) ?? 0) < minPerObj)
          .map((o) => `${o.id} (${eligibleByObj.get(o.id)})`);
        if (thin.length > 0) {
          findings.push({
            ruleId: "pack/domain-drift",
            severity: "warning",
            tier: "tier1",
            itemId: null,
            message: `${exam.code}: ${thin.length} objective(s) below ${minPerObj} exam-eligible items: ${thin.join(", ")}`,
          });
        }
      }
    }

    // Difficulty spread & recall-trivia balance
    if (pack.items.length >= 15) {
      const easy = pack.items.filter((i) => i.difficulty <= 0.35).length;
      const med = pack.items.filter((i) => i.difficulty > 0.35 && i.difficulty <= 0.6).length;
      const hard = pack.items.filter((i) => i.difficulty > 0.6).length;
      const n = pack.items.length;
      if (easy / n < 0.1 || med / n < 0.1 || hard / n < 0.1 || Math.max(easy, med, hard) / n > 0.7) {
        findings.push({
          ruleId: "pack/difficulty-skew",
          severity: "warning",
          tier: "tier1",
          itemId: null,
          message: `difficulty distribution skewed — easy(<=0.35)=${Math.round((easy / n) * 100)}%, medium=${Math.round((med / n) * 100)}%, hard(>0.60)=${Math.round((hard / n) * 100)}%`,
        });
      }
      const trivia = pack.items.filter(
        (i) => i.type === "tf" || i.type === "flashcard" || i.type === "short_answer",
      ).length;
      if (trivia / n > 0.35) {
        findings.push({
          ruleId: "pack/difficulty-skew",
          severity: "warning",
          tier: "tier1",
          itemId: null,
          message: `recall/trivia items (tf/flashcard/short_answer) make up ${Math.round((trivia / n) * 100)}% of pack (>35%)`,
        });
      }
    }
  }

  const unreviewedAiCount = targetItems.filter((i) => i.provenance.method === "ai_generated").length;

  return finalizeReport(pack, findings, pack.items.length, targetItems.length, options, evaluatedAt, unreviewedAiCount);
}

function finalizeReport(
  pack: Pick<Pack, "id" | "version" | "title" | "items">,
  findings: EvalFinding[],
  totalItems: number,
  evaluatedItems: number,
  options: EvalOptions,
  evaluatedAt: string,
  unreviewedAiCount = 0,
): EvalReport {
  const byRule: Record<string, { severity: "error" | "warning"; count: number }> = {};
  let errorCount = 0;
  let warningCount = 0;

  for (const f of findings) {
    if (f.severity === "error") errorCount++;
    else warningCount++;
    const cur = byRule[f.ruleId];
    if (!cur) {
      byRule[f.ruleId] = { severity: f.severity, count: 1 };
    } else {
      cur.count++;
      if (f.severity === "error") cur.severity = "error";
    }
  }

  const itemsById = new Map(pack.items.map((i) => [i.id, i]));
  const perItem = new Map<string, EvalItemScore>();
  for (const f of findings) {
    if (!f.itemId) continue;
    let entry = perItem.get(f.itemId);
    if (!entry) {
      const it = itemsById.get(f.itemId);
      entry = {
        itemId: f.itemId,
        type: it?.type ?? "unknown",
        objectives: it?.objectives ?? [],
        errors: 0,
        warnings: 0,
        findings: [],
      };
      perItem.set(f.itemId, entry);
    }
    if (f.severity === "error") entry.errors++;
    else entry.warnings++;
    entry.findings.push(f);
  }

  const worstItems = [...perItem.values()].sort(
    (a, b) => b.errors - a.errors || b.warnings - a.warnings || a.itemId.localeCompare(b.itemId),
  );

  const exitCode: 0 | 1 | 2 = errorCount > 0 ? 1 : options.strict && warningCount > 0 ? 2 : 0;

  return {
    packId: pack.id,
    packVersion: pack.version,
    packTitle: pack.title,
    evaluatedAt,
    mode: "static-only",
    totalItems,
    evaluatedItems,
    unreviewedAiCount,
    errorCount,
    warningCount,
    passed: exitCode === 0,
    exitCode,
    byRule,
    findings,
    worstItems,
  };
}
