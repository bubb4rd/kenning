import { useEffect, useRef, useState } from "react";
import type { ItemReportInput, Repository } from "@kenning/storage";
import { Button, FlagIcon, Select } from "@kenning/ui";

const REPORT_REASONS: Array<{ value: ItemReportInput["reason"]; label: string }> = [
  { value: "wrong_answer", label: "Wrong answer key" },
  { value: "ambiguous", label: "Ambiguous wording" },
  { value: "outdated", label: "Outdated content" },
  { value: "typo", label: "Typo" },
  { value: "other", label: "Other" },
];

/**
 * Reusable inline item-reporting bar shared across Review, Drill, Learn, and Exam Report.
 * Logs reports locally to SQLite/MemoryRepository so learners can review or retire items in Packs.
 */
export function ReportItemBar({
  repo,
  packId,
  itemId,
}: {
  repo: Repository | null | undefined;
  packId: string;
  itemId: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ItemReportInput["reason"]>("ambiguous");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; isError: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    setOpen(false);
    setNote("");
    setSaving(false);
    setStatus(null);
  }, [packId, itemId]);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>("button, select, input")?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  if (!repo) return null;

  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const handleSubmit = async () => {
    const trimmed = note.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setStatus(null);
    try {
      await repo.reportItem({
        packId,
        itemId,
        reason,
        note: trimmed,
      });
      setNote("");
      setOpen(false);
      setStatus({ text: "Issue logged locally.", isError: false });
      requestAnimationFrame(() => triggerRef.current?.focus());
    } catch {
      setStatus({ text: "Could not save report. Please try again.", isError: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="report-bar">
      {!open ? (
        <Button
          ref={triggerRef}
          variant="quiet"
          size="sm"
          icon={<FlagIcon size={13} />}
          onClick={() => setOpen(true)}
        >
          Report an issue with this item
        </Button>
      ) : (
        <form
          ref={formRef}
          className="report-form sheet-compact"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSubmit();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        >
          <Select
            aria-label="Issue reason"
            className="report-reason"
            value={reason}
            options={REPORT_REASONS}
            onChange={setReason}
          />
          <input
            aria-label="Issue details"
            placeholder="Briefly describe the issue…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" variant="primary" size="sm" disabled={!note.trim() || saving}>
            {saving ? "Saving…" : "Save report"}
          </Button>
          <Button variant="quiet" size="sm" disabled={saving} onClick={close}>
            Cancel
          </Button>
        </form>
      )}
      <span
        className={status?.isError ? "k-error-text" : "k-muted-text"}
        role={status?.isError ? "alert" : "status"}
        aria-live={status?.isError ? "assertive" : "polite"}
      >
        {status?.text ?? ""}
      </span>
    </div>
  );
}
