import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  buildPackFromAnkiRows,
  buildPackFromApkg,
  buildPackFromNotes,
  checkPack,
  extractDocxNotes,
  extractPdfNotes,
  extractPptxNotes,
  extractUploadedDocument,
  isNoAiPack,
  provenanceLabel,
  searchChunks,
} from "../src/index.ts";

/**
 * Build a minimal, spec-compliant PDF with exact xref byte offsets and Helvetica text runs.
 */
function buildMinimalPdf(
  pages: Array<Array<{ text: string; size: number; x: number; y: number }>>,
): Uint8Array {
  const enc = new TextEncoder();
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

  // Objects:
  // 1: Catalog, 2: Pages, 3: Font (Helvetica)
  // For each page i: (4 + 2*i) = Page, (5 + 2*i) = Contents stream
  const objects: string[] = [];
  const pageRefs = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>\nendobj\n`);
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  for (let i = 0; i < pages.length; i++) {
    const pageObjId = 4 + i * 2;
    const streamObjId = 5 + i * 2;
    const ops = pages[i]!
      .map((run) => `BT /F1 ${run.size} Tf 1 0 0 1 ${run.x} ${run.y} Tm (${esc(run.text)}) Tj ET`)
      .join("\n");
    const streamBytesLen = enc.encode(ops).length;
    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${streamObjId} 0 obj\n<< /Length ${streamBytesLen} >>\nstream\n${ops}\nendstream\nendobj\n`,
    );
  }

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(enc.encode(pdf).length);
    pdf += obj;
  }
  const xrefOffset = enc.encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return enc.encode(pdf);
}

describe("Personal upload parsers (PDF, DOCX, PPTX, Anki .apkg) and local retrieval", () => {
  it("extracts headings, tables, numbered lists, and page breaks from real DOCX archives", () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Network Security Controls</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Protocol</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Purpose</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>SSH</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Encrypted remote administration over TCP 22</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>LDAPS</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Directory queries over TLS on TCP 636</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>SNMPv3</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Authenticated and encrypted device monitoring</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Syslog TLS</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Encrypted centralized log forwarding on TCP 6514</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Incident Response</w:t></w:r>
    </w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Preparation</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Detection and analysis</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Containment and eradication</w:t></w:r></w:p>
    <w:p><w:r><w:t>Always isolate affected hosts before ==forensic imaging== is finalized.</w:t></w:r></w:p>
  </w:body>
</w:document>`;

    const docxBytes = zipSync({ "word/document.xml": strToU8(documentXml) });
    const extracted = extractDocxNotes(docxBytes, "Ch4-Handout.docx");

    expect(extracted.format).toBe("docx");
    expect(extracted.pageCount).toBe(2);
    expect(extracted.markdown).toContain("<!-- kenning:page=1 -->");
    expect(extracted.markdown).toContain("<!-- kenning:page=2 -->");
    expect(extracted.markdown).toContain("# Network Security Controls");
    expect(extracted.markdown).toContain("| SSH | Encrypted remote administration over TCP 22 |");
    expect(extracted.markdown).toContain("1. Preparation");

    const { pack, stats } = buildPackFromNotes(extracted.markdown, { sourceTitle: "Ch4-Handout.docx" });
    expect(isNoAiPack(pack)).toBe(true);
    expect(checkPack(pack)).toEqual([]);
    expect(stats.matching).toBeGreaterThanOrEqual(1);
    expect(stats.ordering).toBeGreaterThanOrEqual(1);
    expect(stats.cloze).toBeGreaterThanOrEqual(1);

    const page1Item = pack.items.find((i) => i.provenance.sourceRef?.page === 1);
    const page2Item = pack.items.find((i) => i.provenance.sourceRef?.page === 2);
    expect(page1Item).toBeDefined();
    expect(page2Item).toBeDefined();
    expect(provenanceLabel(page2Item!.provenance)).toEqual({
      badge: "Personal Upload · Ch4-Handout.docx · p. 2",
      method: "Rule-generated",
    });
  });

  it("extracts slides, tables, and speaker notes from real PPTX archives", () => {
    const slide1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Zero Trust Architecture</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody>
        <a:p><a:r><a:t>Policy Engine: Decides whether to grant access to a resource</a:t></a:r></a:p>
        <a:p><a:r><a:t>Policy Enforcement Point: Enables, monitors, and terminates connections</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

    const notes1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody>
        <a:p><a:r><a:t>Control Plane: Coordinates policy decisions across the enterprise</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:notes>`;

    const slide2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>TLS Handshake Order</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
      <p:txBody>
        <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>ClientHello with supported cipher suites</a:t></a:r></a:p>
        <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>ServerHello and X.509 certificate</a:t></a:r></a:p>
        <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Key exchange and Finished verification</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

    const pptxBytes = zipSync({
      "ppt/slides/slide1.xml": strToU8(slide1),
      "ppt/notesSlides/notesSlide1.xml": strToU8(notes1),
      "ppt/slides/slide2.xml": strToU8(slide2),
    });

    const extracted = extractPptxNotes(pptxBytes, "Lecture-Slides.pptx");
    expect(extracted.format).toBe("pptx");
    expect(extracted.pageCount).toBe(2);
    expect(extracted.markdown).toContain("# Zero Trust Architecture");
    expect(extracted.markdown).toContain("Control Plane: Coordinates policy decisions");
    expect(extracted.markdown).toContain("# TLS Handshake Order");
    expect(extracted.chunks.some((c) => c.page === 2 && c.heading === "TLS Handshake Order")).toBe(true);

    const { pack, stats } = buildPackFromNotes(extracted.markdown, { sourceTitle: "Lecture-Slides.pptx" });
    expect(isNoAiPack(pack)).toBe(true);
    expect(checkPack(pack)).toEqual([]);
    expect(stats.flashcard).toBeGreaterThanOrEqual(3);
    expect(stats.ordering).toBe(1);
    expect(pack.items.find((i) => i.type === "ordering")?.provenance.sourceRef?.page).toBe(2);
  });

  it("extracts multi-page PDFs with font-size heading detection and page-level provenance", async () => {
    const pdfBytes = buildMinimalPdf([
      [
        { text: "Symmetric Cryptography", size: 20, x: 72, y: 720 },
        { text: "AES: Block cipher operating on 128-bit blocks with 128, 192, or 256-bit keys", size: 11, x: 72, y: 690 },
        { text: "ChaCha20: High-speed stream cipher paired with Poly1305 for AEAD", size: 11, x: 72, y: 670 },
        { text: "GCM: Galois Counter Mode providing both confidentiality and integrity", size: 11, x: 72, y: 650 },
        { text: "CBC: Cipher Block Chaining mode requiring an initialization vector", size: 11, x: 72, y: 630 },
      ],
      [
        { text: "Public Key Infrastructure", size: 20, x: 72, y: 720 },
        { text: "OCSP: Real-time certificate revocation status protocol", size: 11, x: 72, y: 690 },
        { text: "CRL: Signed list of revoked certificates published by a CA", size: 11, x: 72, y: 670 },
      ],
    ]);

    const extracted = await extractPdfNotes(pdfBytes, "Crypto-Chapter.pdf");
    expect(extracted.format).toBe("pdf");
    expect(extracted.pageCount).toBe(2);
    expect(extracted.markdown).toContain("# Symmetric Cryptography");
    expect(extracted.markdown).toContain("# Public Key Infrastructure");
    expect(extracted.markdown).toContain("<!-- kenning:page=1 -->");
    expect(extracted.markdown).toContain("<!-- kenning:page=2 -->");

    const { pack, stats } = buildPackFromNotes(extracted.markdown, { sourceTitle: "Crypto-Chapter.pdf" });
    expect(isNoAiPack(pack)).toBe(true);
    expect(checkPack(pack)).toEqual([]);
    expect(stats.flashcard).toBeGreaterThanOrEqual(6);
    expect(stats.mcq).toBeGreaterThanOrEqual(4);
    expect(pack.items.some((i) => i.provenance.sourceRef?.page === 1)).toBe(true);
    expect(pack.items.some((i) => i.provenance.sourceRef?.page === 2)).toBe(true);

    // Local BM25 retrieval picks page 2 for revocation queries and page 1 for block cipher queries
    const revHits = searchChunks(extracted.chunks, "certificate revocation OCSP CRL", 2);
    expect(revHits[0]?.page).toBe(2);
    const aesHits = searchChunks(extracted.chunks, "AES Galois Counter Mode block cipher", 2);
    expect(aesHits[0]?.page).toBe(1);
  });

  it("dispatches by filename extension in extractUploadedDocument and rejects unsupported types", async () => {
    const docxBytes = zipSync({
      "word/document.xml": strToU8(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Kerberos: Ticket-based authentication protocol using UDP/TCP 88</w:t></w:r></w:p></w:body></w:document>`,
      ),
    });
    const doc = await extractUploadedDocument("Notes.DOCX", docxBytes);
    expect(doc.format).toBe("docx");
    expect(doc.markdown).toContain("Kerberos");

    await expect(extractUploadedDocument("archive.zip", new Uint8Array([1, 2, 3]))).rejects.toThrow(
      /Unsupported binary document format/i,
    );
  });

  it("imports real Anki .apkg SQLite archives into verified No-AI packs with Basic, Cloze, and sibling MCQs", async () => {
    const sqlMod = (await import("sql.js/dist/sql-asm.js")) as unknown as {
      default?: () => Promise<{ Database: new () => { run(sql: string): void; export(): Uint8Array; close(): void } }>;
    };
    const initSqlJs = sqlMod.default!;
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run("CREATE TABLE col (id integer primary key, decks text)");
    db.run("CREATE TABLE notes (id integer primary key, flds text, tags text)");
    db.run("CREATE TABLE cards (id integer primary key, nid integer, did integer)");

    const decksJson = JSON.stringify({
      "10": { id: 10, name: "Ports & Protocols" },
      "20": { id: 20, name: "Cryptography" },
    });
    db.run(`INSERT INTO col VALUES (1, '${decksJson.replace(/'/g, "''")}')`);

    const basicNotes = [
      [1, "<b>Port 443</b>\x1fHTTPS encrypted web traffic[sound:443.mp3]", "networking tls"],
      [2, "Port 53\x1fDNS name resolution", "networking dns"],
      [3, "Port 161\x1fSNMP agent queries", "networking monitoring"],
      [4, "Port 3389\x1fRemote Desktop Protocol (RDP)", "networking remote"],
      [5, "TLS 1.3 requires {{c1::Perfect Forward Secrecy::ephemeral key exchange}} for all handshakes.\x1fExtra", "crypto"],
      [6, "SHA-256 produces a {{c1::256-bit}} message digest.\x1f", "crypto"],
    ] as const;

    for (const [id, flds, tags] of basicNotes) {
      db.run(`INSERT INTO notes VALUES (${id}, '${flds.replace(/'/g, "''")}', '${tags}')`);
      const did = id <= 4 ? 10 : 20;
      db.run(`INSERT INTO cards VALUES (${id * 10}, ${id}, ${did})`);
    }

    const dbBytes = db.export();
    db.close();

    const apkgBytes = zipSync({ "collection.anki21": dbBytes });
    const res = await buildPackFromApkg(apkgBytes, { sourceTitle: "SecPlus-Deck.apkg" });

    expect(isNoAiPack(res.pack)).toBe(true);
    expect(checkPack(res.pack)).toEqual([]);
    expect(res.stats.flashcard).toBe(4);
    expect(res.stats.cloze).toBe(2);
    expect(res.stats.mcq).toBe(4);
    expect(res.pack.exams[0]!.objectives.map((o) => o.title)).toEqual(["Ports & Protocols", "Cryptography"]);

    // HTML tags & [sound:...] stripped cleanly
    const firstCard = res.pack.items.find((i) => i.type === "flashcard");
    expect(firstCard?.type === "flashcard" && firstCard.front).toBe("Port 443");
    expect(firstCard?.type === "flashcard" && firstCard.back).toBe("HTTPS encrypted web traffic");

    // Cloze hint mapped to placeholder
    const clozeWithHint = res.pack.items.find((i) => i.type === "short_answer" && i.placeholder);
    expect(clozeWithHint?.type === "short_answer" && clozeWithHint.placeholder).toBe("Hint: ephemeral key exchange");
    expect(clozeWithHint?.type === "short_answer" && clozeWithHint.accepted).toEqual(["Perfect Forward Secrecy"]);

    // Helpful guidance error for zstd-only collection.anki21b archives
    const modernApkg = zipSync({ "collection.anki21b": new Uint8Array([0x28, 0xb5, 0x2f, 0xfd]) });
    await expect(buildPackFromApkg(modernApkg, { sourceTitle: "Modern.apkg" })).rejects.toThrow(
      /Support older Anki versions/i,
    );
  });

  it("handles IPv6/MAC clozes, hyphenated IT terms, escaped table pipes, and invalid XML entities safely", () => {
    const anki = buildPackFromAnkiRows(
      [
        {
          id: "n1",
          deck: "IPv6 & L2",
          fields: ["Link-local IPv6 prefix starts with {{c1::fe80::1}} on the host.", ""],
        },
        {
          id: "n2",
          deck: "IPv6 & L2",
          fields: ["Example MAC address: {{c1::00:1A:2B:3C:4D:5E::hardware addr}}", ""],
        },
        {
          id: "n3",
          deck: "Safety",
          fields: ["Entity test &#99999999;", "Plain answer &#x110000;"],
        },
      ],
      { sourceTitle: "Networking.apkg" },
    );
    const shortAnswers = anki.pack.items.filter((i) => i.type === "short_answer");
    expect(shortAnswers.some((i) => i.accepted.includes("fe80::1"))).toBe(true);
    expect(shortAnswers.some((i) => i.accepted.includes("00:1A:2B:3C:4D:5E"))).toBe(true);

    const md = [
      "# Network Security",
      "- **Man-in-the-Middle:** Intercepting traffic between two parties",
      "- Wi-Fi: Wireless local area networking using IEEE 802.11",
      "- SHA-256: Cryptographic hash producing a 256-bit digest",
      "",
      "| Port | Service |",
      "| --- | --- |",
      "| 443 | HTTPS \\| TLS encrypted web |",
      "| 636 | LDAPS directory traffic |",
    ].join("\n");
    const fromMd = buildPackFromNotes(md, { sourceTitle: "IT-Notes.md" });
    const cards = fromMd.pack.items.filter((i) => i.type === "flashcard");
    expect(cards.some((c) => c.front === "Man-in-the-Middle")).toBe(true);
    expect(cards.some((c) => c.front === "Wi-Fi")).toBe(true);
    expect(cards.some((c) => c.front === "SHA-256")).toBe(true);
    expect(cards.some((c) => c.front === "443" && c.back === "HTTPS | TLS encrypted web")).toBe(true);
    expect(cards.some((c) => c.front === "Port")).toBe(false);
  });
});
