import { useEffect, useMemo, useState } from "react";
import { extractRecognizedAcronyms, type AcronymEntry, type Item, type Pack } from "@kenning/core";
import { Button, FlagIcon } from "@kenning/ui";
import { loadPinnedAcronyms, togglePinnedAcronym } from "./acronymPins.ts";

function collectSearchableItemText(item: Item): string {
  const parts: string[] = [item.explanation];
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      parts.push(item.stem, ...item.choices.map((c) => `${c.text} ${c.why}`));
      break;
    case "tf":
      parts.push(item.statement);
      break;
    case "flashcard":
      parts.push(item.front, item.back);
      break;
    case "short_answer":
      parts.push(item.prompt, ...item.accepted);
      break;
    case "matching":
      parts.push(item.prompt, ...item.left.map((x) => x.text), ...item.right.map((x) => x.text));
      break;
    case "ordering":
      parts.push(item.prompt, ...item.steps.map((s) => s.text));
      break;
    case "pbq.firewall":
      parts.push(item.scenario);
      break;
    case "pbq.config":
      parts.push(item.scenario, ...item.fields.map((f) => `${f.label} ${f.options.join(" ")} ${f.why}`));
      break;
    case "pbq.log":
    case "pbq.terminal":
      parts.push(item.scenario, ...item.questions.map((q) => `${q.prompt} ${q.why}`));
      break;
    case "pbq.topology":
      parts.push(item.scenario, ...item.devices.map((d) => d.text));
      break;
    case "pbq.hotspot":
      parts.push(item.scenario, ...item.labels.map((l) => l.text));
      break;
  }
  return parts.join(" ");
}

/**
 * Spoiler-safe acronym chip strip for Learn walkthroughs and post-answer study views
 * (never rendered before submission or inside ExamMode).
 */
export function AcronymChipsBar({
  pack,
  examCode,
  item,
  explicitAcronyms,
  heading = "Acronyms in this question",
  onOpenAcronym,
}: {
  pack: Pack;
  examCode: string;
  item?: Item | null;
  explicitAcronyms?: AcronymEntry[];
  heading?: string;
  onOpenAcronym?: (term: string) => void;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const entries = useMemo(() => {
    if (explicitAcronyms) return explicitAcronyms;
    const pool = exam.acronyms ?? [];
    if (!item || pool.length === 0) return [];
    return extractRecognizedAcronyms(collectSearchableItemText(item), pool, 8);
  }, [explicitAcronyms, exam.acronyms, item]);

  const [selectedTerm, setSelectedTerm] = useState<string | null>(null);
  const [pinned, setPinned] = useState<Set<string>>(() => loadPinnedAcronyms(pack.id, exam.code));

  useEffect(() => {
    setSelectedTerm(null);
    setPinned(loadPinnedAcronyms(pack.id, exam.code));
  }, [pack.id, exam.code, item?.id, explicitAcronyms]);

  if (entries.length === 0) return null;

  const selected = selectedTerm ? entries.find((a) => a.term === selectedTerm) ?? null : null;

  return (
    <div className="acr-inline-bar" role="region" aria-label={heading}>
      <div className="acr-inline-head">
        <span className="acr-inline-label">{heading}</span>
        <div className="acr-inline-chips">
          {entries.map((entry) => {
            const isOpen = selectedTerm === entry.term;
            const isPinned = pinned.has(entry.term.toUpperCase());
            return (
              <button
                key={entry.term}
                type="button"
                className={`acr-chip mono ${isOpen ? "is-open" : ""} ${isPinned ? "is-pinned" : ""}`}
                onClick={() => setSelectedTerm(isOpen ? null : entry.term)}
                aria-expanded={isOpen}
              >
                {entry.term}
              </button>
            );
          })}
        </div>
      </div>

      {selected && (
        <div className="acr-inline-popover">
          <div className="acr-inline-pop-main">
            <div className="acr-inline-pop-title">
              <strong className="mono">{selected.term}</strong>
              <span>{selected.expansion}</span>
            </div>
            <p className="acr-inline-pop-sum">{selected.summary}</p>
          </div>
          <div className="acr-inline-pop-actions">
            <Button
              variant={pinned.has(selected.term.toUpperCase()) ? "secondary" : "quiet"}
              size="sm"
              icon={<FlagIcon size={12} />}
              onClick={() => setPinned(togglePinnedAcronym(pack.id, exam.code, selected.term))}
            >
              {pinned.has(selected.term.toUpperCase()) ? "Pinned" : "Pin to drill"}
            </Button>
            {onOpenAcronym && (
              <Button variant="secondary" size="sm" onClick={() => onOpenAcronym(selected.term)}>
                Drill acronym
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
