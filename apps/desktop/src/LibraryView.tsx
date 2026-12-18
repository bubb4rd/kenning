import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import {
  generateItemFromNotes,
  PROVIDER_CATALOG,
  type AIConfig,
  type RuntimeGeneratableType,
} from "@kenning/ai";
import {
  buildPackFromApkg,
  buildPackFromCsv,
  buildPackFromNotes,
  checkPack,
  extractNoteOutline,
  extractUploadedDocument,
  isNoAiPack,
  Pack,
  type SourceChunk,
} from "@kenning/core";
import type { ItemReport, Repository } from "@kenning/storage";
import {
  Button,
  CheckCircleIcon,
  CpuIcon,
  DownloadIcon,
  emblemForPack,
  EmblemName,
  FileTextIcon,
  GearIcon,
  StatusBadge,
  Select,
  Switch,
  UploadIcon,
  useToast,
} from "@kenning/ui";
import { buildProvider } from "./aiRuntime.ts";
import { objectiveGroups } from "./pickerOptions.tsx";

const NOTE_FORMATS: Array<{ value: "markdown" | "csv"; title: string; description: string }> = [
  {
    value: "markdown",
    title: "Markdown or document notes",
    description: "Headings, term: definition lines, numbered steps and ==cloze==",
  },
  {
    value: "csv",
    title: "CSV or Quizlet TSV",
    description: "One term,definition pair per line",
  },
];

const AI_TYPE_OPTIONS: Array<{ label: string; options: Array<{ value: RuntimeGeneratableType; label: string }> }> = [
  {
    label: "Questions",
    options: [
      { value: "mcq.single", label: "Multiple choice" },
      { value: "mcq.multi", label: "Multiple response" },
      { value: "tf", label: "True / False" },
    ],
  },
  {
    label: "Performance-based",
    options: [
      { value: "matching", label: "Matching" },
      { value: "ordering", label: "Ordering" },
      { value: "pbq.config", label: "Configuration" },
    ],
  },
];

const SAMPLE_NOTES = `# Network Fundamentals
| Term | Definition |
| --- | --- |
| DNS | Resolves human-readable hostnames into IP addresses |
| DHCP | Automatically leases IPv4 configuration to network hosts |
| ARP | Maps an IPv4 address to a local Layer 2 MAC address |
| NTP | Keeps system clocks synchronized for accurate log correlation |

# Incident Containment
1. Isolate affected hosts from the production VLAN
2. Preserve volatile memory and active network connections
3. Revoke compromised credentials and active SSO sessions
4. Block attacker indicators at the perimeter firewall

True: Implicit deny blocks any packet that does not match an explicit allow rule.
Firewalls evaluate rules top-down and enforce ==implicit deny== when no rule matches.
`;

export function LibraryView({
  packs,
  activePackId,
  activeExamCode,
  bundledPackIds = [],
  aiConfig,
  repo,
  onSelectPack,
  onPackInstalled,
  onPackUpdated,
  onPackDeleted,
  onOpenItem,
  onOpenSettings,
}: {
  packs: Pack[];
  activePackId: string;
  activeExamCode: string;
  bundledPackIds?: string[];
  aiConfig: AIConfig;
  repo: Repository;
  onSelectPack: (packId: string) => void;
  onPackInstalled: (pack: Pack) => Promise<void>;
  onPackUpdated: (pack: Pack) => void;
  onPackDeleted?: (packId: string) => Promise<void>;
  onOpenItem: (itemId: string) => void;
  onOpenSettings: () => void;
}) {
  const activePack = packs.find((p) => p.id === activePackId) ?? packs[0]!;
  const activePackRef = useRef(activePack);
  activePackRef.current = activePack;
  const activeExam = activePack.exams.find((e) => e.code === activeExamCode) ?? activePack.exams[0]!;
  const { pushError } = useToast();

  const [sourceTitle, setSourceTitle] = useState("My Study Notes.md");
  const [notesText, setNotesText] = useState("");
  const [sourceChunks, setSourceChunks] = useState<SourceChunk[]>([]);
  const [format, setFormat] = useState<"markdown" | "csv">("markdown");
  const [outlineOverrides, setOutlineOverrides] = useState<Record<string, string>>({});
  const [reports, setReports] = useState<ItemReport[]>([]);
  const [aiType, setAiType] = useState<RuntimeGeneratableType>("mcq.single");
  const [aiObjective, setAiObjective] = useState(activeExam.objectives[0]?.id ?? "");
  const [aiVerify, setAiVerify] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [noAiBusy, setNoAiBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [sharedBy, setSharedBy] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [statusPackId, setStatusPackId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeletePackId, setConfirmDeletePackId] = useState<string | null>(null);
  const [confirmRetireReportId, setConfirmRetireReportId] = useState<string | null>(null);

  const detectedOutline = useMemo(
    () => (format === "markdown" && notesText.trim() ? extractNoteOutline(notesText) : []),
    [format, notesText],
  );

  useEffect(() => {
    let cancelled = false;
    void repo
      .listItemReports(activePack.id)
      .then((rows) => {
        if (!cancelled) setReports(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          pushError(err, { id: "library-reports-error", action: "Loading flagged questions" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repo, activePack.id, pushError]);

  const handleDeletePack = async (packToDelete: Pack) => {
    if (actionBusy) return;
    setError(null);
    setConfirmDeletePackId(null);
    setActionBusy(`delete:${packToDelete.id}`);
    try {
      await repo.deletePack(packToDelete.id);
      if (onPackDeleted) await onPackDeleted(packToDelete.id);
      setStatusPackId(null);
      setStatus(`Deleted pack "${packToDelete.title}" and its study history.`);
    } catch (err) {
      pushError(err, { id: "library-delete-error", action: "Deleting pack" });
    } finally {
      setActionBusy(null);
    }
  };

  const handleDismissReport = async (reportId: string) => {
    if (actionBusy) return;
    setError(null);
    setActionBusy(`dismiss:${reportId}`);
    try {
      await repo.deleteItemReport(reportId);
      setReports((prev) => prev.filter((r) => r.id !== reportId));
      setConfirmRetireReportId(null);
    } catch (err) {
      pushError(err, { id: "library-report-error", action: "Dismissing report" });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRetireItem = async (itemId: string) => {
    if (actionBusy) return;
    setError(null);
    setConfirmRetireReportId(null);
    const currentPack = activePackRef.current;
    const remaining = currentPack.items.filter((i) => i.id !== itemId);
    if (remaining.length === currentPack.items.length) return;
    setActionBusy(`retire:${itemId}`);
    try {
      const updated: Pack = { ...currentPack, items: remaining };
      await repo.upsertPack(updated);
      const matchingReports = reports.filter((r) => r.itemId === itemId);
      for (const rep of matchingReports) {
        await repo.deleteItemReport(rep.id);
      }
      setReports((prev) => prev.filter((r) => r.itemId !== itemId));
      onPackUpdated(updated);
      setStatusPackId(null);
      setStatus(`Retired reported item "${itemId}" from ${currentPack.title}.`);
    } catch (err) {
      pushError(err, { id: "library-retire-error", action: "Retiring item" });
    } finally {
      setActionBusy(null);
    }
  };

  const handleExportKpack = async (packToExport: Pack) => {
    if (actionBusy) return;
    setError(null);
    setActionBusy(`export:${packToExport.id}`);
    try {
      const payload = JSON.stringify(packToExport);
      const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
      const sha256 = [...new Uint8Array(digestBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const bundle = {
        format: "kenning.kpack.v1",
        manifest: {
          id: packToExport.id,
          version: packToExport.version,
          title: packToExport.title,
          license: packToExport.license,
          itemCount: packToExport.items.length,
          sha256,
          builtAt: new Date().toISOString(),
        },
        pack: packToExport,
      };
      const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${packToExport.id}-${packToExport.version}.kpack`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      setStatus(`Exported ${packToExport.id}-${packToExport.version}.kpack (sha256 ${sha256.slice(0, 12)}…).`);
    } catch (err) {
      pushError(err, { id: "library-export-error", action: "Exporting pack" });
    } finally {
      setActionBusy(null);
    }
  };

  const canUseAi =
    !aiConfig.noAiMode &&
    aiConfig.activeProviderId !== null &&
    !aiConfig.disabledProviders?.[aiConfig.activeProviderId];
  const providerDisplayName =
    (aiConfig.activeProviderId
      ? PROVIDER_CATALOG.find((p) => p.id === aiConfig.activeProviderId)?.shortName
      : null) ?? aiConfig.activeProviderId ?? "AI";

  const handleGenerateWithAi = async () => {
    if (!canUseAi || !aiConfig.activeProviderId || !notesText.trim() || !aiObjective || aiBusy) return;
    setError(null);
    setStatus(null);
    setStatusPackId(null);
    setAiBusy(true);
    try {
      const targetPackAtStart = activePackRef.current;
      const provider = buildProvider(aiConfig.activeProviderId, aiConfig);
      const { item, verified } = await generateItemFromNotes({
        provider,
        pack: targetPackAtStart,
        examCode: activeExam.code,
        objectiveId: aiObjective,
        type: aiType,
        sourceTitle: sourceTitle.trim() || "Personal Notes",
        notes: notesText,
        chunks: sourceChunks.length > 0 ? sourceChunks : undefined,
        verify: aiVerify,
      });
      const latestPack = activePackRef.current.id === targetPackAtStart.id ? activePackRef.current : targetPackAtStart;
      const updated: Pack = { ...latestPack, items: [...latestPack.items, item] };
      await repo.upsertPack(updated);
      onPackUpdated(updated);
      const pageTag = item.provenance.sourceRef?.page ? ` · p. ${item.provenance.sourceRef.page}` : "";
      setStatus(
        `Generated "${item.id}" via ${provider.name}${verified ? " (passed independent-solve check)" : ""}. Badged Personal Upload${pageTag} · AI-generated.`,
      );
    } catch (err) {
      const toastId = pushError(err, {
        id: "library-ai-error",
        action: "Generating question",
        providerName: providerDisplayName,
        actions: [{ label: "AI settings", onClick: onOpenSettings }],
      });
      if (!toastId) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setAiBusy(false);
    }
  };

  const handleGenerateNoAi = async () => {
    if (noAiBusy) return;
    setError(null);
    setStatus(null);
    setStatusPackId(null);
    setNoAiBusy(true);
    try {
      const title = sourceTitle.trim() || "Personal Notes";
      const res =
        format === "csv"
          ? buildPackFromCsv(notesText, { sourceTitle: title })
          : buildPackFromNotes(notesText, { sourceTitle: title, outlineOverrides });
      await repo.upsertPack(res.pack);
      await onPackInstalled(res.pack);
      setStatusPackId(res.pack.id);
      setStatus(
        `Created "${res.pack.title}" (${res.pack.items.length} items: ${res.stats.flashcard} cards, ${res.stats.cloze} cloze, ${res.stats.matching} matching, ${res.stats.ordering} ordering, ${res.stats.mcq} MCQ, ${res.stats.tf} T/F). Badged No-AI Verified · Rule-generated.`,
      );
    } catch (err) {
      const toastId = pushError(err, { id: "library-noai-error", action: "Generating pack" });
      if (!toastId) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setNoAiBusy(false);
    }
  };

  const processUploadedFile = async (file: File) => {
    setError(null);
    setStatus(null);
    setStatusPackId(null);
    setUploadBusy(true);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".apkg")) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await buildPackFromApkg(bytes, { sourceTitle: file.name });
        await repo.upsertPack(res.pack);
        await onPackInstalled(res.pack);
        setStatusPackId(res.pack.id);
        setStatus(
          `Imported Anki deck "${res.pack.title}" (${res.pack.items.length} items: ${res.stats.flashcard} cards, ${res.stats.cloze} cloze, ${res.stats.mcq} MCQs) — badged No-AI Verified.`,
        );
      } else if (lower.endsWith(".pdf") || lower.endsWith(".docx") || lower.endsWith(".pptx")) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const workerSrc = lower.endsWith(".pdf")
          ? (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")).default
          : undefined;
        const doc = await extractUploadedDocument(file.name, bytes, { workerSrc });
        setSourceTitle(file.name);
        setFormat("markdown");
        setOutlineOverrides({});
        setNotesText(doc.markdown);
        setSourceChunks(doc.chunks);
        const unit = doc.format === "pptx" ? "slide" : "page";
        setStatus(
          `Extracted "${file.name}" (${doc.pageCount} ${unit}${doc.pageCount === 1 ? "" : "s"}, ${doc.chunks.length} searchable chunks) into the generator below. Review the outline and click Generate.`,
        );
      } else if (lower.endsWith(".kpack") || lower.endsWith(".json")) {
        const text = await file.text();
        const raw = JSON.parse(text) as Record<string, unknown>;
        const isKpack = raw.format === "kenning.kpack.v1" && raw.pack;
        if (isKpack) {
          const manifest = raw.manifest as { sha256?: string } | undefined;
          if (!manifest?.sha256 || typeof manifest.sha256 !== "string") {
            throw new Error("Bundle integrity check failed: missing manifest SHA-256 digest.");
          }
          const payload = JSON.stringify(raw.pack);
          const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
          const actual = [...new Uint8Array(digestBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
          if (actual !== manifest.sha256) {
            throw new Error(
              `Bundle integrity check failed: expected SHA-256 ${manifest.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}….`,
            );
          }
        }
        const candidate = isKpack ? raw.pack : raw;
        const parsed = Pack.safeParse(candidate);
        if (!parsed.success) {
          throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
        }
        const issues = checkPack(parsed.data);
        if (issues.length > 0) {
          throw new Error(`Pack failed semantic checks: ${issues[0]!.itemId}: ${issues[0]!.message}`);
        }
        const friend = sharedBy.trim();
        const finalPack: Pack = friend
          ? {
              ...parsed.data,
              items: parsed.data.items.map((it) => ({
                ...it,
                provenance: {
                  ...it.provenance,
                  origin: "shared" as const,
                  sourceRef: { title: `${friend} · ${parsed.data.title}` },
                },
              })),
            }
          : parsed.data;
        await repo.upsertPack(finalPack);
        await onPackInstalled(finalPack);
        setStatusPackId(finalPack.id);
        setStatus(
          `Imported pack "${finalPack.title}" v${finalPack.version} (${finalPack.items.length} items)${friend ? ` · badged Shared · ${friend}` : ""}.`,
        );
      } else {
        const text = await file.text();
        setSourceTitle(file.name);
        setFormat(lower.endsWith(".csv") || lower.endsWith(".tsv") ? "csv" : "markdown");
        setOutlineOverrides({});
        setSourceChunks([]);
        setNotesText(text);
        setStatus(`Loaded "${file.name}" into the No-AI generator below.`);
      }
    } catch (err) {
      const toastId = pushError(err, { id: "library-upload-error", action: "Importing file" });
      if (!toastId) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setUploadBusy(false);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processUploadedFile(file);
    e.target.value = "";
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (uploadBusy) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void processUploadedFile(file);
  };

  const bundledSet = useMemo(() => new Set(bundledPackIds), [bundledPackIds]);

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Packs</h1>
          <p className="screen-sub">
            {packs.length} installed. Studying {activePack.title}.
          </p>
        </div>
      </header>

      {error && (
        <div className="pack-issues" role="alert">
          {error}
        </div>
      )}
      {status && (
        <div className="library-status" role="status">
          <CheckCircleIcon size={15} />
          <span style={{ flex: 1 }}>{status}</span>
          {statusPackId && (
            <Button variant="secondary" size="sm" onClick={() => onSelectPack(statusPackId)}>
              Study now
            </Button>
          )}
        </div>
      )}

      <section className="sheet">
        <h2 className="sheet-title">Installed</h2>
        <ul className="pack-rows">
          {packs.map((p) => {
            const active = p.id === activePackId;
            const noAiVerified = isNoAiPack(p);
            const emblem = emblemForPack(p.id, {
              officialPackIds: bundledSet,
              vendor: p.certification.vendor,
            });
            const canDelete = Boolean(onPackDeleted) && !bundledSet.has(p.id) && packs.length > 1;
            const confirmingDelete = confirmDeletePackId === p.id;
            return (
              <li key={p.id} className={`pack-row ${active ? "is-active" : ""}`}>
                <EmblemName kind={emblem} name={p.title} code={`v${p.version}`} />
                <span className="pack-row-meta tabular">
                  {p.exams.map((e) => e.code).join(" + ")}, {p.items.length} questions
                </span>
                <span className="pack-row-badges">
                  {noAiVerified && (
                    <StatusBadge status="noai" label="No-AI" title="Zero AI-generated items in this pack" />
                  )}
                </span>
                <span className="pack-row-actions">
                  {canDelete &&
                    (confirmingDelete ? (
                      <>
                        <Button variant="quiet" size="sm" onClick={() => setConfirmDeletePackId(null)}>
                          Cancel
                        </Button>
                        <Button variant="danger" size="sm" onClick={() => void handleDeletePack(p)}>
                          Confirm delete
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="quiet"
                        size="sm"
                        onClick={() => setConfirmDeletePackId(p.id)}
                        title="Remove this pack and its local study history"
                      >
                        Delete
                      </Button>
                    ))}
                  <Button
                    variant="quiet"
                    size="sm"
                    icon={<DownloadIcon size={13} />}
                    onClick={() => void handleExportKpack(p)}
                    title="Export as a verified .kpack file"
                  >
                    Export
                  </Button>
                  {active ? (
                    <span className="pack-row-current">
                      <CheckCircleIcon size={14} /> Studying
                    </span>
                  ) : (
                    <Button variant="secondary" size="sm" onClick={() => onSelectPack(p.id)}>
                      Study this pack
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        <div
          className="pack-import"
          style={dragActive ? { borderColor: "var(--accent)", background: "var(--accent-soft)" } : undefined}
          onDragOver={(e) => {
            e.preventDefault();
            if (!dragActive) setDragActive(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={handleDrop}
        >
          <label className="file-upload-btn">
            <UploadIcon size={14} />
            <span>
              {uploadBusy
                ? "Reading file…"
                : dragActive
                  ? "Drop file to import"
                  : "Import or drop pack, PDF, slides, or Anki"}
            </span>
            <input
              type="file"
              accept=".kpack,.json,.md,.txt,.csv,.tsv,.pdf,.docx,.pptx,.apkg"
              disabled={uploadBusy}
              onChange={(e) => void handleFileUpload(e)}
            />
          </label>
          <label className="pack-import-from">
            <span>Shared by</span>
            <input
              placeholder="Name (optional)"
              value={sharedBy}
              onChange={(e) => setSharedBy(e.target.value)}
            />
          </label>
          <span className="k-muted-text">
            .kpack files are checked by SHA-256; PDF, DOCX, PPTX, Markdown, CSV, and Anki .apkg are parsed locally.
          </span>
        </div>
      </section>

      <section className="sheet">
        <div className="k-section-head">
          <div>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              Make a pack from your notes
            </h2>
            <p className="k-muted-text">
              PDFs, DOCX/PPTX decks, Markdown notes, and CSV decks become questions on this machine. No AI involved.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            icon={<FileTextIcon size={14} />}
            onClick={() => {
              setFormat("markdown");
              setSourceTitle("Sample Lecture Notes.md");
              setOutlineOverrides({});
              setSourceChunks([]);
              setNotesText(SAMPLE_NOTES);
            }}
          >
            Load example notes
          </Button>
        </div>

        <div className="form-stack">
          <div className="form-grid-2">
            <label className="field-label">
              <span>Source title (shown on provenance badge)</span>
              <input value={sourceTitle} onChange={(e) => setSourceTitle(e.target.value)} placeholder="Ch. 4 Notes.md" />
            </label>
          </div>

          <fieldset className="radio-field">
            <legend>Input format</legend>
            <div className="radio-rows">
              {NOTE_FORMATS.map((f) => (
                <label key={f.value} className={`check-row ${format === f.value ? "is-on" : ""}`}>
                  <input
                    type="radio"
                    name="noteFormat"
                    checked={format === f.value}
                    onChange={() => setFormat(f.value)}
                  />
                  <span className="check-row-copy">
                    <span className="check-row-title">{f.title}</span>
                    <span className="check-row-desc">{f.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="field-label">
            <span>
              Paste notes or CSV (supports <code>==cloze==</code> and Anki <code>{`{{c1::answer}}`}</code>)
            </span>
            <textarea
              className="notes-textarea"
              rows={9}
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              placeholder={"# Topic\nTerm: Definition\n1. First step\n2. Second step\n3. Third step\nKey fact with ==highlighted cloze=="}
            />
          </label>

          {detectedOutline.length > 0 && (
            <div className="outline-editor">
              <strong>Proposed topic outline (edit headings before generating)</strong>
              <div className="form-grid-2">
                {detectedOutline.map((heading, idx) => (
                  <label key={heading} className="field-label">
                    <span className="tabular">Topic 1.{idx + 1}</span>
                    <input
                      aria-label={`Outline topic ${idx + 1}`}
                      value={outlineOverrides[heading] ?? heading}
                      onChange={(e) =>
                        setOutlineOverrides((prev) => ({ ...prev, [heading]: e.target.value }))
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="form-actions">
            <Button variant="primary" disabled={!notesText.trim() || noAiBusy} onClick={() => void handleGenerateNoAi()}>
              {noAiBusy ? "Generating pack…" : "Generate No-AI pack"}
            </Button>
            {sourceChunks.length > 0 && (
              <span className="k-muted-text">
                {sourceChunks.length} indexed chunks ready with page/slide citations for AI generation.
              </span>
            )}
          </div>
        </div>
      </section>

      <section className="sheet">
        <div className="k-section-head">
          <div>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              Reported questions ({reports.length})
            </h2>
            <p className="k-muted-text">
              Questions you flagged in {activePack.title}. Open one to check it, dismiss the note, or retire the item.
            </p>
          </div>
        </div>
        {reports.length === 0 ? (
          <p className="k-muted-text">None flagged.</p>
        ) : (
          <div className="k-table-frame">
          <table className="k-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Reason</th>
                <th scope="col">Note</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => {
                const exists = activePack.items.some((i) => i.id === r.itemId);
                const confirmingRetire = confirmRetireReportId === r.id;
                return (
                  <tr key={r.id}>
                    <td>
                      <code>{r.itemId}</code>
                    </td>
                    <td>{r.reason.replace("_", " ")}</td>
                    <td>{r.note}</td>
                    <td>
                      <div className="row-actions">
                        <Button variant="secondary" size="sm" disabled={!exists} onClick={() => onOpenItem(r.itemId)}>
                          Open
                        </Button>
                        <Button variant="quiet" size="sm" onClick={() => void handleDismissReport(r.id)}>
                          Dismiss
                        </Button>
                        {confirmingRetire ? (
                          <>
                            <Button variant="quiet" size="sm" onClick={() => setConfirmRetireReportId(null)}>
                              Cancel
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => void handleRetireItem(r.itemId)}>
                              Confirm retire
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={!exists}
                            onClick={() => setConfirmRetireReportId(r.id)}
                          >
                            {exists ? "Retire" : "Retired"}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <section className="sheet">
        <div className="k-section-head">
          <div>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              Generate a question with AI
            </h2>
            <p className="k-muted-text">
              Writes one question into <strong>{activePack.title}</strong> from the notes above, checked against the item
              schema.
            </p>
          </div>
          {!canUseAi && (
            <Button variant="secondary" size="sm" icon={<GearIcon size={14} />} onClick={onOpenSettings}>
              {aiConfig.noAiMode ? "No-AI mode on" : "Connect AI provider"}
            </Button>
          )}
        </div>
        <div className="form-stack">
          <div className="form-grid-2">
            <label className="field-label">
              <span>Target objective ({activeExam.code})</span>
              <Select
                aria-label={`Target objective (${activeExam.code})`}
                value={aiObjective}
                onChange={setAiObjective}
                disabled={!canUseAi}
                options={objectiveGroups(activeExam)}
              />
            </label>
            <label className="field-label">
              <span>Item type</span>
              <Select
                aria-label="Item type"
                value={aiType}
                onChange={setAiType}
                disabled={!canUseAi}
                options={AI_TYPE_OPTIONS}
              />
            </label>
          </div>
          <div className={`switch-row ${canUseAi ? "" : "is-disabled"}`} onClick={() => canUseAi && setAiVerify((v) => !v)}>
            <Switch checked={aiVerify} onChange={setAiVerify} disabled={!canUseAi} label="Cold-solve verification" />
            <span>Solve it again without the answer key before saving</span>
          </div>
          <div className="form-actions">
            <Button
              variant="primary"
              icon={<CpuIcon size={14} />}
              disabled={!canUseAi || !notesText.trim() || !aiObjective || aiBusy}
              onClick={() => void handleGenerateWithAi()}
            >
              {aiBusy
                ? "Generating & validating…"
                : canUseAi
                  ? `Generate AI item (${providerDisplayName})`
                  : "Connect AI provider to enable"}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
