export interface VideoMark {
  packId: string;
  examCode: string;
  objectiveId: string;
  resourceId: string;
  clip: string;
  saved: boolean;
  watched: boolean;
}

export function sameResource(a: VideoMark, b: VideoMark): boolean {
  return (
    a.packId === b.packId &&
    a.examCode === b.examCode &&
    a.objectiveId === b.objectiveId &&
    a.resourceId === b.resourceId
  );
}

export function validMarks(raw: unknown): VideoMark[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (m) =>
      m &&
      [m.packId, m.examCode, m.objectiveId, m.resourceId, m.clip].every(
        (v) => typeof v === "string" && v.length > 0,
      ) &&
      typeof m.saved === "boolean" &&
      typeof m.watched === "boolean" &&
      (m.saved || m.watched),
  );
}
