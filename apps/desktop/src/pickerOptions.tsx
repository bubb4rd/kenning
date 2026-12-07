import type React from "react";
import type { Exam, Origin } from "@kenning/core";
import type { SelectGroup } from "@kenning/ui";

/** Short origin names that fit a source switch in a rail or form column. */
export const ORIGIN_SHORT: Record<Origin, string> = {
  kenning_curated: "Curated",
  personal_upload: "Uploads",
  shared: "Shared",
  comptia_objectives: "Objectives",
};

/**
 * Objective picker options grouped under their exam domains, with the objective ID in the
 * mono code slot so typing "2.3" jumps straight to it.
 */
export function objectiveGroups(
  exam: Exam,
  slots: {
    include?: (objectiveId: string) => boolean;
    leading?: (objectiveId: string) => React.ReactNode;
    meta?: (objectiveId: string) => React.ReactNode;
  } = {},
): Array<SelectGroup<string>> {
  const toOption = (o: Exam["objectives"][number]) => ({
    value: o.id,
    code: o.id,
    label: o.title,
    textValue: o.title,
    leading: slots.leading?.(o.id),
    meta: slots.meta?.(o.id),
  });
  const shown = exam.objectives.filter((o) => slots.include?.(o.id) ?? true);
  const domainIds = new Set(exam.blueprint.domains.map((d) => d.id));
  const groups = exam.blueprint.domains.map((d) => ({
    label: `${d.id}.0 ${d.title}`,
    options: shown.filter((o) => o.domainId === d.id).map(toOption),
  }));
  // Objectives filed under a domain the blueprint doesn't list still stay pickable.
  const orphans = shown.filter((o) => !domainIds.has(o.domainId)).map(toOption);
  if (orphans.length > 0) groups.push({ label: "Other objectives", options: orphans });
  return groups.filter((g) => g.options.length > 0);
}
