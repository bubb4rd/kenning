import { useState, type ChangeEvent } from "react";
import { buildPackFromCsv, buildPackFromNotes, checkPack, Pack } from "@kenning/core";
import type { Repository } from "@kenning/storage";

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
`;

export function LibraryView({
  packs,
  activePackId,
  repo,
  onSelectPack,
  onPackInstalled,
}: {
  packs: Pack[];
  activePackId: string;
  repo: Repository;
  onSelectPack: (packId: string) => void;
  onPackInstalled: (pack: Pack) => Promise<void>;
}) {
  const [sourceTitle, setSourceTitle] = useState("My Study Notes.md");
  const [notesText, setNotesText] = useState("");
  const [format, setFormat] = useState<"markdown" | "csv">("markdown");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleGenerateNoAi = async () => {
    setError(null);
    setStatus(null);
    try {
      const title = sourceTitle.trim() || "Personal Notes";
      const res =
        format === "csv"
          ? buildPackFromCsv(notesText, { sourceTitle: title })
          : buildPackFromNotes(notesText, { sourceTitle: title });
      await repo.upsertPack(res.pack);
      await onPackInstalled(res.pack);
      setStatus(
        `Created "${res.pack.title}" (${res.pack.items.length} items: ${res.stats.matching} matching, ${res.stats.ordering} ordering, ${res.stats.mcq} MCQ, ${res.stats.tf} T/F) — badged Personal Upload · Rule-generated.`,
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
        const candidate = raw.format === "kenning.kpack.v1" && raw.pack ? raw.pack : raw;
        const parsed = Pack.safeParse(candidate);
        if (!parsed.success) {
          throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
        }
        const issues = checkPack(parsed.data);
        if (issues.length > 0) {
          throw new Error(`Pack failed semantic checks: ${issues[0]!.itemId}: ${issues[0]!.message}`);
        }
        await repo.upsertPack(parsed.data);
        await onPackInstalled(parsed.data);
        setStatus(`Imported pack "${parsed.data.title}" v${parsed.data.version} (${parsed.data.items.length} items).`);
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
          <label className="file-upload-btn">
            Import .kpack / .json / .md / .csv
            <input type="file" accept=".kpack,.json,.md,.txt,.csv,.tsv" onChange={(e) => void handleFileUpload(e)} />
          </label>
        </div>
        <div className="pack-cards">
          {packs.map((p) => {
            const active = p.id === activePackId;
            return (
              <article key={p.id} className={`pack-card ${active ? "pack-card-active" : ""}`}>
                <div className="pack-card-head">
                  <strong>{p.title}</strong>
                  <span className="k-muted-text">v{p.version}</span>
                </div>
                <p className="k-muted-text">
                  {p.certification.vendor} · {p.exams.length} exam{p.exams.length === 1 ? "" : "s"} (
                  {p.exams.map((e) => e.code).join(", ")}) · {p.items.length} items
                </p>
                <div className="pack-card-foot">
                  <span className="k-muted-text">{p.license}</span>
                  <button
                    type="button"
                    className={active ? undefined : "k-primary k-inline-btn"}
                    disabled={active}
                    onClick={() => onSelectPack(p.id)}
                  >
                    {active ? "Active" : "Open pack"}
                  </button>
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
            Paste notes or CSV
            <textarea
              rows={9}
              value={notesText}
              onChange={(e) => setNotesText(e.target.value)}
              placeholder="# Topic&#10;Term: Definition&#10;1. First step&#10;2. Second step&#10;3. Third step"
            />
          </label>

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
    </div>
  );
}
