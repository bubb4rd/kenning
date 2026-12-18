const PINS_KEY = "kenning.acronyms.pins.v1";

function pinBucketKey(packId: string, examCode: string): string {
  return `${packId}::${examCode}`;
}

function readAllPins(): Record<string, string[]> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PINS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((t): t is string => typeof t === "string").map((t) => t.toUpperCase());
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadPinnedAcronyms(packId: string, examCode: string): Set<string> {
  const all = readAllPins();
  return new Set(all[pinBucketKey(packId, examCode)] ?? []);
}

export function savePinnedAcronyms(packId: string, examCode: string, terms: ReadonlySet<string>): void {
  if (typeof window === "undefined") return;
  try {
    const all = readAllPins();
    all[pinBucketKey(packId, examCode)] = [...terms].map((t) => t.toUpperCase());
    window.localStorage.setItem(PINS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors
  }
}

export function togglePinnedAcronym(packId: string, examCode: string, term: string): Set<string> {
  const next = loadPinnedAcronyms(packId, examCode);
  const key = term.trim().toUpperCase();
  if (next.has(key)) next.delete(key);
  else next.add(key);
  savePinnedAcronyms(packId, examCode, next);
  return next;
}
