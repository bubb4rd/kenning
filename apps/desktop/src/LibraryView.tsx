import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  generateItemFromNotes,
  type AIConfig,
  type RuntimeGeneratableType,
} from "@kenning/ai";
import { buildPackFromCsv, buildPackFromNotes, checkPack, extractNoteOutline, isNoAiPack, Pack } from "@kenning/core";
import type { ItemReport, Repository } from "@kenning/storage";
import { buildProvider } from "./aiRuntime.ts";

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
  aiConfig,
  repo,
  onSelectPack,
  onPackInstalled,
  onPackUpdated,
  onOpenItem,
  onOpenSettings,
}: {
  packs: Pack[];
  activePackId: string;
  activeExamCode: string;
  aiConfig: AIConfig;
  repo: Repository;
  onSelectPack: (packId: string) => void;
  onPackInstalled: (pack: Pack) => Promise<void>;
  onPackUpdated: (pack: Pack) => void;
  onOpenItem: (itemId: string) => void;
  onOpenSettings: () => void;
}) {
  const activePack = packs.find((p) => p.id === activePackId) ?? packs[0]!;
  const activeExam = activePack.exams.find((e) => e.code === activeExamCode) ?? activePack.exams[0]!;

  const [sourceTitle, setSourceTitle] = useState("My Study Notes.md");
  const [notesText, setNotesText] = useState("");
  const [format, setFormat] = useState<"markdown" | "csv">("markdown");
  const [outlineOverrides, setOutlineOverrides] = useState<Record<string, string>>({});
  const [reports, setReports] = useState<ItemReport[]>([]);
  const [aiType, setAiType] = useState<RuntimeGeneratableType>("mcq.single");
  const [aiObjective, setAiObjective] = useState(activeExam.objectives[0]!.id);
  const [aiVerify, setAiVerify] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [sharedBy, setSharedBy] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const detectedOutline = useMemo(
    () => (format === "markdown" && notesText.trim() ? extractNoteOutline(notesText) : []),
    [format, notesText],
  );

  useEffect(() => {
    let cancelled = false;
    void repo.listItemReports(activePack.id).then((rows) => {
      if (!cancelled) setReports(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [repo, activePack.id]);

  const handleRetireItem = async (itemId: string) => {
    setError(null);
    const remaining = activePack.items.filter((i) => i.id !== itemId);
    if (remaining.length === activePack.items.length) return;
    const updated: Pack = { ...activePack, items: remaining };
    await repo.upsertPack(updated);
    onPackUpdated(updated);
    setStatus(`Retired reported item "${itemId}" from ${activePack.title}.`);
  };

  const handleExportKpack = async (packToExport: Pack) => {
    setError(null);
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
    a.click();
    URL.revokeObjectURL(url);
    setStatus(`Exported ${packToExport.id}-${packToExport.version}.kpack (sha256 ${sha256.slice(0, 12)}…).`);
  };

  const canUseAi = !aiConfig.noAiMode && aiConfig.activeProviderId !== null;

  const handleGenerateWithAi = async () => {
    if (!canUseAi || !aiConfig.activeProviderId || !notesText.trim()) return;
    setError(null);
    setStatus(null);
    setAiBusy(true);
    try {
      const provider = buildProvider(aiConfig.activeProviderId, aiConfig);
      const { item, verified } = await generateItemFromNotes({
        provider,
        pack: activePack,
        examCode: activeExam.code,
        objectiveId: aiObjective,
        type: aiType,
        sourceTitle: sourceTitle.trim() || "Personal Notes",
        notes: notesText,
        verify: aiVerify,
      });
      const updated: Pack = { ...activePack, items: [...activePack.items, item] };
      await repo.upsertPack(updated);
      await onPackInstalled(updated);
      setStatus(
        `Generated "${item.id}" via ${provider.name}${verified ? " (passed independent-solve check)" : ""} — badged Personal Upload · AI-generated.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  const handleGenerateNoAi = async () => {
    setError(null);
    setStatus(null);
    try {
      const title = sourceTitle.trim() || "Personal Notes";
      const res =
        format === "csv"
          ? buildPackFromCsv(notesText, { sourceTitle: title })
          : buildPackFromNotes(notesText, { sourceTitle: title, outlineOverrides });
      await repo.upsertPack(res.pack);
      await onPackInstalled(res.pack);
      setStatus(
        `Created "${res.pack.title}" (${res.pack.items.length} items: ${res.stats.flashcard} cards, ${res.stats.cloze} cloze, ${res.stats.matching} matching, ${res.stats.ordering} ordering, ${res.stats.mcq} MCQ, ${res.stats.tf} T/F) — badged No-AI Verified · Rule-generated.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setStatus(null);
    try {
      const text = await file.text();
      if (file.name.endsWith(".kpack") || file.name.endsWith(".json")) {
        const raw = JSON.parse(text) as Record<string, unknown>;
        const isKpack = raw.format === "kenning.kpack.v1" && raw.pack;
        if (isKpack) {
          const manifest = raw.manifest as { sha256?: string } | undefined;
          if (manifest?.sha256) {
            const payload = JSON.stringify(raw.pack);
            const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
            const actual = [...new Uint8Array(digestBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
            if (actual !== manifest.sha256) {
              throw new Error(
                `Bundle integrity check failed: expected SHA-256 ${manifest.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}….`,
              );
            }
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
        setStatus(
          `Imported pack "${finalPack.title}" v${finalPack.version} (${finalPack.items.length} items)${friend ? ` · badged Shared · ${friend}` : ""}.`,
        );
      } else {
        setSourceTitle(file.name);
        setFormat(file.name.endsWith(".csv") || file.name.endsWith(".tsv") ? "csv" : "markdown");
        setNotesText(text);
        setStatus(`Loaded "${file.name}" into the No-AI generator below.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="library-page">
      <header className="mastery-head">
        <div>
          <h2>Course Packs & No-AI Importer</h2>
          <p className="k-muted-text">
            Switch between certifications, import verified <code>.kpack</code> bundles, or turn your own Markdown notes and
            CSV/Quizlet decks into practice items completely offline with zero AI.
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
          {status}
        </div>
      )}

      <section className="exam-card">
        <div className="k-section-head">
          <h3>Installed Packs ({packs.length})</h3>
          <div className="library-import-row">
            <input
              aria-label="Shared by friend (optional)"
              placeholder="Shared by friend (optional)"
              value={sharedBy}
              onChange={(e) => setSharedBy(e.target.value)}
            />
            <label className="file-upload-btn">
              Import .kpack / .json / .md / .csv
              <input type="file" accept=".kpack,.json,.md,.txt,.csv,.tsv" onChange={(e) => void handleFileUpload(e)} />
            </label>
          </div>
        </div>
        <div className="pack-cards">
          {packs.map((p) => {
            const active = p.id === activePackId;
            const noAiVerified = isNoAiPack(p);
            return (
              <article key={p.id} className={`pack-card ${active ? "pack-card-active" : ""}`}>
                <div className="pack-card-head">
                  <strong>{p.title}</strong>
                  <div className="brand-pills">
                    {noAiVerified && (
                      <span className="storage-pill pill-noai" title="Zero AI-generated items in this pack">
                        No-AI Verified
                      </span>
                    )}
                    <span className="k-muted-text">v{p.version}</span>
                  </div>
                </div>
                <p className="k-muted-text">
                  {p.certification.vendor} · {p.exams.length} exam{p.exams.length === 1 ? "" : "s"} (
                  {p.exams.map((e) => e.code).join(", ")}) · {p.items.length} items
                </p>
                <div className="pack-card-foot">
                  <span className="k-muted-text">{p.license}</span>
                  <div className="pack-card-actions">
                    <button type="button" onClick={() => void handleExportKpack(p)} title="Export verified .kpack bundle">
                      Export .kpack
                    </button>
                    <button
                      type="button"
                      className={active ? undefined : "k-primary k-inline-btn"}
                      disabled={active}
                      onClick={() => onSelectPack(p.id)}
                    >
                      {active ? "Active" : "Open pack"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="exam-card">
        <div className="k-section-head">
          <div>
            <h3>No-AI Personal Notes Generator</h3>
            <p className="k-muted-text">
              Deterministic rules convert Markdown headings, tables, <code>Term: Definition</code> lists, numbered steps, and
              CSV/TSV flashcards into Matching, Ordering, MCQ, and T/F items — stored privately on this machine.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setFormat("markdown");
              setSourceTitle("Sample Lecture Notes.md");
              setNotesText(SAMPLE_NOTES);
            }}
          >
            Load example notes
          </button>
        </div>

        <div className="noai-form">
          <div className="noai-row">
            <label>
              Source title (shown on provenance badge)
              <input value={sourceTitle} onChange={(e) => setSourceTitle(e.target.value)} placeholder="Ch. 4 Notes.md" />
            </label>
            <label>
              Input format
              <select value={format} onChange={(e) => setFormat(e.target.value as "markdown" | "csv")}>
                <option value="markdown">Markdown notes (tables, lists, headings)</option>
                <option value="csv">CSV / Quizlet TSV (term,definition)</option>
              </select>
            </label>
          </div>

          <label>
            Paste notes or CSV (supports <code>==cloze==</code> and Anki <code>{`{{c1::answer}}`}</code>)
            <textarea
              rows={9}
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              placeholder="# Topic&#10;Term: Definition&#10;1. First step&#10;2. Second step&#10;3. Third step&#10;Key fact with ==highlighted cloze=="
            />
          </label>

          {detectedOutline.length > 0 && (
            <div className="outline-editor">
              <strong>Proposed Topic Outline (edit headings before generating):</strong>
              <div className="noai-row">
                {detectedOutline.map((heading, idx) => (
                  <label key={heading}>
                    Topic 1.{idx + 1}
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

          <div>
            <button
              type="button"
              className="k-primary k-inline-btn"
              disabled={!notesText.trim()}
              onClick={() => void handleGenerateNoAi()}
            >
              Generate No-AI pack
            </button>
          </div>
        </div>
      </section>

      <section className="exam-card">
        <div className="k-section-head">
          <div>
            <h3>Reported Items · {activePack.title} ({reports.length})</h3>
            <p className="k-muted-text">
              Issues flagged during Practice appear here so you can inspect or retire bad questions locally.
            </p>
          </div>
        </div>
        {reports.length === 0 ? (
          <p className="k-muted-text">No issues reported in this pack.</p>
        ) : (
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
                return (
                  <tr key={r.id}>
                    <td>
                      <code>{r.itemId}</code>
                    </td>
                    <td>{r.reason.replace("_", " ")}</td>
                    <td>{r.note}</td>
                    <td>
                      <div className="pack-card-actions">
                        <button type="button" disabled={!exists} onClick={() => onOpenItem(r.itemId)}>
                          Open
                        </button>
                        <button type="button" disabled={!exists} onClick={() => void handleRetireItem(r.itemId)}>
                          {exists ? "Retire" : "Retired"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="exam-card">
        <div className="k-section-head">
          <div>
            <h3>AI Item Generator (from Notes above)</h3>
            <p className="k-muted-text">
              Generates a schema-validated item into <strong>{activePack.title}</strong> grounded in your pasted notes, with
              optional cold independent-solve verification.
            </p>
          </div>
          {!canUseAi && (
            <button type="button" onClick={onOpenSettings}>
              {aiConfig.noAiMode ? "No-AI Mode ON" : "Connect AI provider"}
            </button>
          )}
        </div>
        <div className="noai-form">
          <div className="noai-row">
            <label>
              Target objective ({activeExam.code})
              <select value={aiObjective} onChange={(e) => setAiObjective(e.target.value)} disabled={!canUseAi}>
                {activeExam.objectives.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.id} · {o.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Item type
              <select
                value={aiType}
                onChange={(e) => setAiType(e.target.value as RuntimeGeneratableType)}
                disabled={!canUseAi}
              >
                <option value="mcq.single">Multiple choice</option>
                <option value="mcq.multi">Multiple response</option>
                <option value="tf">True / False</option>
                <option value="matching">PBQ · Matching</option>
                <option value="ordering">PBQ · Ordering</option>
                <option value="pbq.config">PBQ · Configuration</option>
              </select>
            </label>
          </div>
          <label className="exam-checkbox">
            <input type="checkbox" checked={aiVerify} onChange={(e) => setAiVerify(e.target.checked)} disabled={!canUseAi} />
            <span>Run independent cold-solve check before saving</span>
          </label>
          <div>
            <button
              type="button"
              className="k-primary k-inline-btn"
              disabled={!canUseAi || !notesText.trim() || aiBusy}
              onClick={() => void handleGenerateWithAi()}
            >
              {aiBusy
                ? "Generating & validating…"
                : canUseAi
                  ? `Generate AI item (${aiConfig.activeProviderId})`
                  : "Connect AI provider to enable"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
