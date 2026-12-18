import { strFromU8, unzipSync } from "fflate";
import type { Item } from "./items.ts";
import { Pack } from "./pack.ts";
import type { RuleGenOptions, RuleGenResult } from "./rulegen.ts";

export interface ExtractedSection {
  /** 1-indexed page number (PDF/DOCX) or slide number (PPTX). */
  page: number;
  heading?: string;
  text: string;
}

export interface SourceChunk {
  id: string;
  sourceTitle: string;
  page: number;
  heading?: string;
  text: string;
}

export interface ExtractedDocument {
  format: "pdf" | "docx" | "pptx";
  sourceTitle: string;
  pageCount: number;
  /** Structured Markdown ready for `buildPackFromNotes()` or BYO-AI item generation. */
  markdown: string;
  sections: ExtractedSection[];
  chunks: SourceChunk[];
}

export interface AnkiNoteRow {
  id: number | string;
  deck: string;
  fields: string[];
  tags?: string[];
}

function slugify(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "personal-upload";
}

const MAX_UPLOAD_COMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_UPLOAD_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
const MAX_UPLOAD_ZIP_ENTRIES = 2_000;
const MAX_PDF_PAGES = 500;

function safeUnzip(bytes: Uint8Array, sourceTitle: string, label: string): Record<string, Uint8Array> {
  if (bytes.byteLength > MAX_UPLOAD_COMPRESSED_BYTES) {
    throw new Error(`"${sourceTitle}" exceeds the 50 MB upload size limit.`);
  }
  let entryCount = 0;
  let totalUncompressed = 0;
  try {
    return unzipSync(bytes, {
      filter(file) {
        entryCount++;
        if (entryCount > MAX_UPLOAD_ZIP_ENTRIES) {
          throw new Error(`"${sourceTitle}" contains too many archive entries (limit ${MAX_UPLOAD_ZIP_ENTRIES}).`);
        }
        totalUncompressed += file.originalSize;
        if (totalUncompressed > MAX_UPLOAD_UNCOMPRESSED_BYTES) {
          throw new Error(`"${sourceTitle}" exceeds the 100 MB decompressed size limit.`);
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof Error && /size limit|too many archive entries/i.test(err.message)) {
      throw err;
    }
    throw new Error(`Could not unzip "${sourceTitle}". Ensure it is a valid ${label}.`);
  }
}

function safeFromCodePoint(cp: number, fallback: string): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(cp);
  } catch {
    return fallback;
  }
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex: string) => safeFromCodePoint(parseInt(hex, 16), full))
    .replace(/&#(\d+);/g, (full, dec: string) => safeFromCodePoint(parseInt(dec, 10), full))
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function cleanLine(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim();
}

function stripAnkiHtml(raw: string): string {
  return decodeXmlEntities(
    raw
      .replace(/\[sound:[^\]]+\]/gi, "")
      .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<\/?[a-zA-Z][^>]*>/g, ""),
  )
    .split("\n")
    .map((line) => cleanLine(line))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/**
 * Split extracted pages/slides into deterministic, citation-ready chunks (~700 chars each).
 */
export function chunkSections(
  sections: ExtractedSection[],
  sourceTitle: string,
  maxChars = 700,
): SourceChunk[] {
  const prefix = slugify(sourceTitle.replace(/\.[^.]+$/, "")).slice(0, 28);
  const chunks: SourceChunk[] = [];

  for (const sec of sections) {
    const body = sec.text.trim();
    if (!body) continue;
    const paragraphs = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let buf = "";
    let chunkIndex = 0;

    const flush = () => {
      const trimmed = buf.trim();
      if (!trimmed) return;
      chunkIndex++;
      chunks.push({
        id: `${prefix}-p${sec.page}-c${chunkIndex}`,
        sourceTitle,
        page: sec.page,
        heading: sec.heading,
        text: trimmed,
      });
      buf = "";
    };

    for (const para of paragraphs) {
      if (buf && buf.length + para.length + 2 > maxChars) {
        flush();
      }
      if (para.length > maxChars) {
        // Hard-wrap very long paragraphs at word boundaries
        const words = para.split(/\s+/);
        for (const w of words) {
          if (buf && buf.length + w.length + 1 > maxChars) flush();
          buf = buf ? `${buf} ${w}` : w;
        }
        flush();
      } else {
        buf = buf ? `${buf}\n\n${para}` : para;
      }
    }
    flush();
  }

  return chunks;
}

const CHUNK_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "have",
  "will", "what", "when", "where", "which", "about", "using", "given", "scenario",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !CHUNK_STOPWORDS.has(t));
}

/**
 * Local BM25-style lexical retrieval over uploaded document chunks (zero network, offline).
 */
export function searchChunks(chunks: SourceChunk[], query: string, topK = 3): SourceChunk[] {
  if (chunks.length === 0) return [];
  const qTerms = [...new Set(tokenize(query))];
  if (qTerms.length === 0) return chunks.slice(0, topK);

  const docTokens = chunks.map((c) => tokenize(`${c.heading ?? ""} ${c.text}`));
  const avgLen = docTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, docTokens.length);
  const df = new Map<string, number>();
  for (const tokens of docTokens) {
    for (const term of new Set(tokens)) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const k1 = 1.2;
  const b = 0.75;
  const N = chunks.length;

  const scored = chunks.map((chunk, idx) => {
    const tokens = docTokens[idx]!;
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);

    let score = 0;
    for (const qt of qTerms) {
      const f = tf.get(qt) ?? 0;
      if (f === 0) continue;
      const n = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const denom = f + k1 * (1 - b + b * (tokens.length / Math.max(1, avgLen)));
      score += idf * ((f * (k1 + 1)) / denom);
    }
    // Small heading boost
    const headLower = (chunk.heading ?? "").toLowerCase();
    for (const qt of qTerms) {
      if (headLower.includes(qt)) score += 0.5;
    }
    return { chunk, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const positive = scored.filter((s) => s.score > 0);
  const chosen = positive.length > 0 ? positive.slice(0, topK) : scored.slice(0, topK);
  return chosen.map((s) => s.chunk);
}

/* ─────────────────────────── DOCX parser ─────────────────────────── */

function extractWordRunsText(xmlFragment: string): string {
  // Replace tabs and breaks before extracting <w:t> runs
  const withBreaks = xmlFragment
    .replace(/<w:tab\b[^>]*\/>/g, " ")
    .replace(/<w:br\b[^>]*\/>/g, "\n");
  const texts: string[] = [];
  const re = /<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(withBreaks)) !== null) {
    texts.push(decodeXmlEntities(m[1]!));
  }
  return cleanLine(texts.join(""));
}

function parseWordParagraph(pXml: string): {
  text: string;
  headingLevel: number | null;
  isList: boolean;
  hasPageBreak: boolean;
} {
  const hasPageBreak =
    /<w:br\b[^>]*w:type="page"[^>]*\/?>/i.test(pXml) || /<w:lastRenderedPageBreak\b[^>]*\/?>/i.test(pXml);
  const styleMatch = pXml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
  const styleVal = styleMatch?.[1] ?? "";
  let headingLevel: number | null = null;
  const headingMatch = styleVal.match(/^Heading([1-4])$/i);
  if (headingMatch) {
    headingLevel = Number(headingMatch[1]);
  } else if (/^(Title|Subtitle)$/i.test(styleVal)) {
    headingLevel = 1;
  }
  const isList = /<w:numPr\b/.test(pXml);
  const text = extractWordRunsText(pXml);
  return { text, headingLevel, isList, hasPageBreak };
}

function parseWordTable(tblXml: string): string[] {
  const rows: string[][] = [];
  const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const cells: string[] = [];
    const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
    let tcMatch: RegExpExecArray | null;
    while ((tcMatch = tcRe.exec(trMatch[0])) !== null) {
      const cellParas: string[] = [];
      const pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pRe.exec(tcMatch[0])) !== null) {
        const t = extractWordRunsText(pMatch[0]);
        if (t) cellParas.push(t);
      }
      cells.push(cellParas.join(" ").replace(/\|/g, "\\|"));
    }
    if (cells.some(Boolean)) rows.push(cells);
  }

  if (rows.length === 0) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => [...r, ...Array(Math.max(0, width - r.length)).fill("")]);
  const out: string[] = [];
  out.push(`| ${padded[0]!.join(" | ")} |`);
  out.push(`| ${padded[0]!.map(() => "---").join(" | ")} |`);
  for (const r of padded.slice(1)) {
    out.push(`| ${r.join(" | ")} |`);
  }
  return out;
}

/**
 * Extract structured Markdown (headings, tables, lists) and page-numbered chunks from a `.docx` file.
 */
export function extractDocxNotes(bytes: Uint8Array, sourceTitle: string): ExtractedDocument {
  const files = safeUnzip(bytes, sourceTitle, ".docx document");
  const docBytes = files["word/document.xml"];
  if (!docBytes) {
    throw new Error(`"${sourceTitle}" is missing word/document.xml and does not appear to be a valid .docx file.`);
  }
  const xml = strFromU8(docBytes);
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1]! : xml;

  // Walk top-level <w:p> and <w:tbl> elements in exact document order
  const tokenRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
  const pageLines = new Map<number, { heading?: string; lines: string[] }>();
  let currentPage = 1;
  let currentHeading: string | undefined;
  let listCounter = 0;

  const pushLine = (line: string, heading?: string) => {
    let bucket = pageLines.get(currentPage);
    if (!bucket) {
      bucket = { heading: heading ?? currentHeading, lines: [] };
      pageLines.set(currentPage, bucket);
    }
    if (heading && !bucket.heading) bucket.heading = heading;
    bucket.lines.push(line);
  };

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(bodyXml)) !== null) {
    const block = m[0];
    if (block.startsWith("<w:tbl")) {
      listCounter = 0;
      const tblLines = parseWordTable(block);
      if (tblLines.length > 0) {
        pushLine("");
        for (const l of tblLines) pushLine(l);
        pushLine("");
      }
      continue;
    }
    const p = parseWordParagraph(block);
    if (p.hasPageBreak && (pageLines.get(currentPage)?.lines.length ?? 0) > 0) {
      currentPage++;
      listCounter = 0;
    }
    if (!p.text) continue;
    if (p.headingLevel) {
      listCounter = 0;
      currentHeading = p.text;
      pushLine(`${"#".repeat(p.headingLevel)} ${p.text}`, p.text);
    } else if (p.isList) {
      listCounter++;
      pushLine(`${listCounter}. ${p.text}`);
    } else {
      listCounter = 0;
      pushLine(p.text);
    }
  }

  const sections: ExtractedSection[] = [];
  const mdBlocks: string[] = [];
  for (const [page, bucket] of [...pageLines.entries()].sort((a, b) => a[0] - b[0])) {
    const text = bucket.lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) continue;
    sections.push({ page, heading: bucket.heading, text });
    mdBlocks.push(`<!-- kenning:page=${page} -->\n${text}`);
  }

  if (sections.length === 0) {
    throw new Error(`No readable text was found in "${sourceTitle}".`);
  }

  return {
    format: "docx",
    sourceTitle,
    pageCount: Math.max(...sections.map((s) => s.page)),
    markdown: mdBlocks.join("\n\n"),
    sections,
    chunks: chunkSections(sections, sourceTitle),
  };
}

/* ─────────────────────────── PPTX parser ─────────────────────────── */

function extractDrawingTextParagraphs(xml: string): Array<{ text: string; numbered: boolean }> {
  const out: Array<{ text: string; numbered: boolean }> = [];
  const pRe = /<a:p\b[\s\S]*?<\/a:p>/g;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRe.exec(xml)) !== null) {
    const pXml = pMatch[0];
    const numbered = /<a:buAutoNum\b/.test(pXml);
    const parts: string[] = [];
    const tRe = /<a:t(?:\s+[^>]*)?>([\s\S]*?)<\/a:t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRe.exec(pXml)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]!));
    }
    const text = cleanLine(parts.join(""));
    if (text) out.push({ text, numbered });
  }
  return out;
}

function extractDrawingTable(tblXml: string): string[] {
  const rows: string[][] = [];
  const trRe = /<a:tr\b[\s\S]*?<\/a:tr>/g;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const cells: string[] = [];
    const tcRe = /<a:tc\b[\s\S]*?<\/a:tc>/g;
    let tcMatch: RegExpExecArray | null;
    while ((tcMatch = tcRe.exec(trMatch[0])) !== null) {
      const paras = extractDrawingTextParagraphs(tcMatch[0]).map((p) => p.text);
      cells.push(paras.join(" ").replace(/\|/g, "\\|"));
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  if (rows.length === 0) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => [...r, ...Array(Math.max(0, width - r.length)).fill("")]);
  return [
    `| ${padded[0]!.join(" | ")} |`,
    `| ${padded[0]!.map(() => "---").join(" | ")} |`,
    ...padded.slice(1).map((r) => `| ${r.join(" | ")} |`),
  ];
}

/**
 * Extract structured Markdown (slide titles as headings, bullet/numbered steps, tables, speaker notes)
 * and slide-numbered chunks from a `.pptx` deck.
 */
export function extractPptxNotes(bytes: Uint8Array, sourceTitle: string): ExtractedDocument {
  const files = safeUnzip(bytes, sourceTitle, ".pptx presentation");

  const slideEntries = Object.keys(files)
    .map((name) => {
      const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
      return m ? { name, slideNum: Number(m[1]) } : null;
    })
    .filter((x): x is { name: string; slideNum: number } => x !== null)
    .sort((a, b) => a.slideNum - b.slideNum);

  if (slideEntries.length === 0) {
    throw new Error(`No slides were found in "${sourceTitle}". Ensure it is a valid .pptx file.`);
  }

  const sections: ExtractedSection[] = [];
  const mdBlocks: string[] = [];

  for (const { name, slideNum } of slideEntries) {
    const xml = strFromU8(files[name]!);
    let title: string | undefined;
    const bodyLines: string[] = [];

    // Shapes (<p:sp>)
    const spRe = /<p:sp\b[\s\S]*?<\/p:sp>/g;
    let spMatch: RegExpExecArray | null;
    while ((spMatch = spRe.exec(xml)) !== null) {
      const spXml = spMatch[0];
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/i.test(spXml);
      const isSlideNum = /<p:ph\b[^>]*type="(?:sldNum|ftr|dt)"/i.test(spXml);
      if (isSlideNum) continue;
      const paras = extractDrawingTextParagraphs(spXml);
      if (paras.length === 0) continue;

      if (isTitle && !title) {
        title = paras.map((p) => p.text).join(" ");
        continue;
      }
      let numIdx = 0;
      for (const p of paras) {
        if (p.numbered) {
          numIdx++;
          bodyLines.push(`${numIdx}. ${p.text}`);
        } else {
          numIdx = 0;
          bodyLines.push(p.text);
        }
      }
    }

    // Tables (<a:tbl>)
    const tblRe = /<a:tbl\b[\s\S]*?<\/a:tbl>/g;
    let tblMatch: RegExpExecArray | null;
    while ((tblMatch = tblRe.exec(xml)) !== null) {
      const tblLines = extractDrawingTable(tblMatch[0]);
      if (tblLines.length > 0) {
        bodyLines.push("", ...tblLines, "");
      }
    }

    // Speaker notes (optional ppt/notesSlides/notesSlideN.xml)
    const notesBytes = files[`ppt/notesSlides/notesSlide${slideNum}.xml`];
    if (notesBytes) {
      const notesXml = strFromU8(notesBytes);
      const noteSpRe = /<p:sp\b[\s\S]*?<\/p:sp>/g;
      let nMatch: RegExpExecArray | null;
      while ((nMatch = noteSpRe.exec(notesXml)) !== null) {
        if (/<p:ph\b[^>]*type="sldNum"/i.test(nMatch[0])) continue;
        for (const p of extractDrawingTextParagraphs(nMatch[0])) {
          if (p.text && p.text !== String(slideNum) && !bodyLines.includes(p.text)) {
            bodyLines.push(p.text);
          }
        }
      }
    }

    const heading = title || `Slide ${slideNum}`;
    const cleanedBody = bodyLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const slideText = cleanedBody ? `# ${heading}\n${cleanedBody}` : `# ${heading}`;
    if (!cleanedBody && !title) continue;

    sections.push({ page: slideNum, heading, text: slideText });
    mdBlocks.push(`<!-- kenning:page=${slideNum} -->\n${slideText}`);
  }

  if (sections.length === 0) {
    throw new Error(`No readable slide text was found in "${sourceTitle}".`);
  }

  return {
    format: "pptx",
    sourceTitle,
    pageCount: slideEntries.length,
    markdown: mdBlocks.join("\n\n"),
    sections,
    chunks: chunkSections(sections, sourceTitle),
  };
}

/* ─────────────────────────── PDF parser ─────────────────────────── */

interface PdfTextRun {
  str: string;
  x: number;
  y: number;
  height: number;
}

/**
 * Extract structured Markdown (detecting headings via relative font height) and page-numbered chunks
 * from a `.pdf` file locally using `pdfjs-dist` (lazy-loaded).
 */
export async function extractPdfNotes(
  bytes: Uint8Array,
  sourceTitle: string,
  opts?: { workerSrc?: string },
): Promise<ExtractedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (opts?.workerSrc && pdfjs.GlobalWorkerOptions) {
    pdfjs.GlobalWorkerOptions.workerSrc = opts.workerSrc;
  }

  if (bytes.byteLength > MAX_UPLOAD_COMPRESSED_BYTES) {
    throw new Error(`"${sourceTitle}" exceeds the 50 MB upload size limit.`);
  }
  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    useSystemFonts: true,
    verbosity: 0,
  });
  let doc: Awaited<typeof loadingTask.promise>;
  try {
    doc = await loadingTask.promise;
  } catch (err) {
    const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
    if (/PasswordException/i.test(name)) {
      throw new Error(`"${sourceTitle}" is password-protected. Decrypt or unlock the PDF before importing.`);
    }
    throw new Error(`Could not read PDF "${sourceTitle}": ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const rawPages: Array<{ page: number; lines: Array<{ text: string; maxHeight: number }> }> = [];
    const allHeights: number[] = [];
    const pageLimit = Math.min(doc.numPages, MAX_PDF_PAGES);

    for (let pageNum = 1; pageNum <= pageLimit; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const runs: PdfTextRun[] = [];
      for (const item of content.items) {
        if (!("str" in item) || typeof item.str !== "string") continue;
        const text = item.str;
        if (!text.trim()) continue;
        const t = item.transform as number[] | undefined;
        const height = Math.abs(item.height || (t ? t[3] : 12) || 12);
        runs.push({
          str: text,
          x: t?.[4] ?? 0,
          y: t?.[5] ?? 0,
          height,
        });
        if (height > 0) allHeights.push(height);
      }

      // Group runs into visual lines by descending Y coordinate
      runs.sort((a, b) => b.y - a.y || a.x - b.x);
      const grouped: Array<{ y: number; maxHeight: number; runs: PdfTextRun[] }> = [];
      for (const r of runs) {
        const prev = grouped[grouped.length - 1];
        const tol = Math.max(2.5, (prev?.maxHeight ?? r.height) * 0.45);
        if (prev && Math.abs(prev.y - r.y) <= tol) {
          prev.runs.push(r);
          if (r.height > prev.maxHeight) prev.maxHeight = r.height;
        } else {
          grouped.push({ y: r.y, maxHeight: r.height, runs: [r] });
        }
      }

      const lines = grouped
        .map((g) => {
          g.runs.sort((a, b) => a.x - b.x);
          const text = cleanLine(g.runs.map((r) => r.str).join(" "));
          return { text, maxHeight: g.maxHeight };
        })
        .filter((l) => l.text.length > 0);

      rawPages.push({ page: pageNum, lines });
    }

    // Compute median body font height to detect headings reliably
    allHeights.sort((a, b) => a - b);
    const medianHeight = allHeights.length > 0 ? allHeights[Math.floor(allHeights.length / 2)]! : 12;
    const headingThreshold = medianHeight * 1.25;

    const sections: ExtractedSection[] = [];
    const mdBlocks: string[] = [];

    for (const p of rawPages) {
      if (p.lines.length === 0) continue;
      let pageHeading: string | undefined;
      const outLines: string[] = [];

      for (const line of p.lines) {
        const isLikelyHeading =
          line.maxHeight >= headingThreshold &&
          line.text.length >= 3 &&
          line.text.length <= 120 &&
          !/[.!?]$/.test(line.text) &&
          !/^\d+[.)]\s+/.test(line.text);
        if (isLikelyHeading) {
          if (!pageHeading) pageHeading = line.text;
          outLines.push(`# ${line.text}`);
        } else {
          outLines.push(line.text);
        }
      }

      const text = outLines.join("\n").trim();
      if (!text) continue;
      sections.push({ page: p.page, heading: pageHeading ?? `Page ${p.page}`, text });
      mdBlocks.push(`<!-- kenning:page=${p.page} -->\n${text}`);
    }

    if (sections.length === 0) {
      throw new Error(
        `No selectable text was found in "${sourceTitle}". Scanned image-only PDFs require OCR before import.`,
      );
    }

    return {
      format: "pdf",
      sourceTitle,
      pageCount: doc.numPages,
      markdown: mdBlocks.join("\n\n"),
      sections,
      chunks: chunkSections(sections, sourceTitle),
    };
  } finally {
    await doc.destroy();
  }
}

/** Route `.pdf`, `.docx`, or `.pptx` binary uploads to the matching local extractor. */
export async function extractUploadedDocument(
  fileName: string,
  bytes: Uint8Array,
  opts?: { workerSrc?: string },
): Promise<ExtractedDocument> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return extractPdfNotes(bytes, fileName, opts);
  if (lower.endsWith(".docx")) return extractDocxNotes(bytes, fileName);
  if (lower.endsWith(".pptx")) return extractPptxNotes(bytes, fileName);
  throw new Error(`Unsupported binary document format: "${fileName}". Supported: .pdf, .docx, .pptx, .apkg`);
}

/* ─────────────────────────── Anki .apkg parser ─────────────────────────── */

const ANKI_CLOZE_RE = /\{\{c\d+::([\s\S]+?)\}\}/g;

function splitAnkiClozeBody(body: string): { answer: string; hint?: string } {
  // Preserve IPv6 literals like `fe80::1` or `::1` as the answer rather than splitting on `::`.
  const trimmed = body.trim();
  if (/^[0-9a-fA-F:]+$/.test(trimmed)) {
    return { answer: trimmed };
  }
  const sepIdx = body.lastIndexOf("::");
  if (sepIdx >= 0) {
    const left = body.slice(0, sepIdx).trim();
    const right = body.slice(sepIdx + 2).trim();
    if (left) return { answer: left, hint: right || undefined };
  }
  return { answer: trimmed };
}

/**
 * Convert extracted Anki note rows (Basic front/back and Cloze deletions) into a No-AI Verified Kenning Pack.
 * Also synthesizes sibling-distractor MCQs for decks with ≥4 basic notes.
 */
export function buildPackFromAnkiRows(rows: AnkiNoteRow[], options: RuleGenOptions): RuleGenResult {
  const now = options.now ?? new Date().toISOString();
  const packTitle = options.packTitle ?? options.sourceTitle.replace(/\.apkg$/i, "");
  const packId = options.packId ?? `anki-${slugify(packTitle)}`;
  const packVersion = `${packId}@0.1.0`;

  const provenance = {
    origin: "personal_upload" as const,
    method: "rule_generated" as const,
    sourceRef: { title: options.sourceTitle },
    provider: null,
    packVersion,
    createdAt: now,
  };

  const deckNames: string[] = [];
  const ensureDeck = (raw: string) => {
    const clean = raw.trim() || "Default";
    if (!deckNames.includes(clean)) deckNames.push(clean);
    return clean;
  };

  const basicPairs: Array<{ front: string; back: string; deck: string; tags: string[] }> = [];
  const clozes: Array<{ prompt: string; answer: string; hint?: string; full: string; deck: string; tags: string[] }> = [];

  for (const row of rows) {
    const cleanedFields = row.fields.map((f) => stripAnkiHtml(f));
    const first = cleanedFields[0] ?? "";
    const second = cleanedFields[1] ?? "";
    const tags = (row.tags ?? []).map((t) => slugify(t)).filter(Boolean);
    if (!first) continue;

    // Cloze note detection: {{c1::answer}} or {{c1::answer::hint}} (supports colons in IPv6/MAC/IP:port)
    if (ANKI_CLOZE_RE.test(first)) {
      ANKI_CLOZE_RE.lastIndex = 0;
      const matches = [...first.matchAll(ANKI_CLOZE_RE)];
      const fullPlain = first.replace(ANKI_CLOZE_RE, (_, body: string) => splitAnkiClozeBody(body).answer);
      const deck = ensureDeck(row.deck);
      for (const m of matches) {
        const { answer, hint } = splitAnkiClozeBody(m[1]!);
        if (!answer) continue;
        const prompt = first
          .replace(m[0], hint ? `[${hint}]` : "_____")
          .replace(ANKI_CLOZE_RE, (_, body: string) => splitAnkiClozeBody(body).answer);
        clozes.push({ prompt, answer, hint, full: second ? `${fullPlain}\n\n${second}` : fullPlain, deck, tags });
      }
      continue;
    }

    if (second) {
      const deck = ensureDeck(row.deck);
      basicPairs.push({ front: first, back: second, deck, tags });
    }
  }

  if (basicPairs.length === 0 && clozes.length === 0) {
    throw new Error(`No importable notes were found in "${options.sourceTitle}".`);
  }

  const objectiveIdForDeck = new Map<string, string>();
  const objectives = deckNames.map((deck, i) => {
    const id = `1.${i + 1}`;
    objectiveIdForDeck.set(deck, id);
    return { id, domainId: "1", title: deck };
  });

  const items: Item[] = [];
  const stats = { matching: 0, ordering: 0, mcq: 0, tf: 0, flashcard: 0, cloze: 0 };

  // 1. Flashcards from Basic notes
  for (let i = 0; i < basicPairs.length; i++) {
    const pair = basicPairs[i]!;
    const objId = objectiveIdForDeck.get(pair.deck) ?? "1.1";
    items.push({
      id: `anki-card-${i + 1}`,
      type: "flashcard",
      objectives: [objId],
      concepts: pair.tags.length > 0 ? pair.tags.slice(0, 4) : [slugify(pair.deck)],
      difficulty: 0.3,
      provenance,
      front: pair.front,
      back: pair.back,
      explanation: `${pair.front} — ${pair.back}`,
    });
    stats.flashcard++;
  }

  // 2. Cloze items from Anki cloze deletions
  for (let i = 0; i < clozes.length; i++) {
    const c = clozes[i]!;
    const objId = objectiveIdForDeck.get(c.deck) ?? "1.1";
    items.push({
      id: `anki-cloze-${i + 1}`,
      type: "short_answer",
      objectives: [objId],
      concepts: c.tags.length > 0 ? c.tags.slice(0, 4) : [slugify(c.deck)],
      difficulty: 0.4,
      provenance,
      prompt: `Fill in the blank: ${c.prompt}`,
      accepted: [c.answer],
      placeholder: c.hint ? `Hint: ${c.hint}` : undefined,
      explanation: c.full,
    });
    stats.cloze++;
  }

  // 3. Sibling-distractor MCQs when a deck has >=4 distinct basic notes (capped at 40 MCQs so giant decks stay snappy)
  const byDeck = new Map<string, typeof basicPairs>();
  for (const p of basicPairs) {
    const list = byDeck.get(p.deck) ?? [];
    list.push(p);
    byDeck.set(p.deck, list);
  }
  const letters = ["a", "b", "c", "d"] as const;
  let mcqCount = 0;
  for (const [deck, group] of byDeck) {
    // Deduplicate backs so distractors are always distinct
    const uniqueByBack: typeof basicPairs = [];
    const seenBacks = new Set<string>();
    for (const p of group) {
      const key = p.back.toLowerCase();
      if (!seenBacks.has(key) && p.back.length <= 240) {
        seenBacks.add(key);
        uniqueByBack.push(p);
      }
    }
    if (uniqueByBack.length < 4) continue;

    const objId = objectiveIdForDeck.get(deck) ?? "1.1";
    const limit = Math.min(uniqueByBack.length, 40 - mcqCount);
    for (let i = 0; i < limit; i++) {
      const target = uniqueByBack[i]!;
      const distractors: typeof basicPairs = [];
      for (let off = 1; distractors.length < 3 && off < uniqueByBack.length; off++) {
        const cand = uniqueByBack[(i + off) % uniqueByBack.length]!;
        if (cand.front !== target.front) distractors.push(cand);
      }
      if (distractors.length < 3) continue;
      const correctPos = i % 4;
      const ordered = [...distractors];
      ordered.splice(correctPos, 0, target);
      mcqCount++;
      items.push({
        id: `anki-mcq-${mcqCount}`,
        type: "mcq.single",
        objectives: [objId],
        concepts: target.tags.length > 0 ? target.tags.slice(0, 4) : [slugify(deck)],
        difficulty: 0.4,
        provenance,
        stem: target.front,
        choices: ordered.map((opt, idx) => ({
          id: letters[idx]!,
          text: opt.back,
          why:
            opt === target
              ? `Correct. Matches "${target.front}" in ${options.sourceTitle}.`
              : `That answer belongs to "${opt.front}".`,
        })),
        answer: letters[correctPos]!,
        explanation: `${target.front} → ${target.back}`,
      });
      stats.mcq++;
    }
    if (mcqCount >= 40) break;
  }

  const pack = Pack.parse({
    id: packId,
    version: "0.1.0",
    title: packTitle,
    license: "Personal",
    certification: { name: packTitle, vendor: "Anki Import" },
    exams: [
      {
        code: "ANKI",
        title: `${packTitle} (Anki Deck)`,
        blueprint: {
          maxQuestions: Math.min(90, Math.max(10, items.length)),
          minutes: Math.max(15, Math.min(90, Math.ceil(items.length * 1.2))),
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: true,
          domains: [{ id: "1", title: packTitle, weight: 1 }],
        },
        objectives,
      },
    ],
    items,
  });

  return { pack, stats };
}

/**
 * Unzip and read an Anki `.apkg` archive locally (zero network, No-AI Verified).
 * Supports standard `collection.anki21` and `collection.anki2` SQLite databases.
 */
export async function buildPackFromApkg(bytes: Uint8Array, options: RuleGenOptions): Promise<RuleGenResult> {
  const files = safeUnzip(bytes, options.sourceTitle, "Anki .apkg archive");

  const dbBytes = files["collection.anki21"] ?? files["collection.anki2"];
  if (!dbBytes) {
    if (files["collection.anki21b"]) {
      throw new Error(
        `"${options.sourceTitle}" uses Anki's zstd-compressed collection.anki21b format. Re-export from Anki with "Support older Anki versions (2.1.49-)" enabled so Kenning can read it offline.`,
      );
    }
    throw new Error(`"${options.sourceTitle}" does not contain a collection.anki21 or collection.anki2 database.`);
  }

  // Use the pure-JS asm build so it works identically in Node, browser, and strict-CSP Tauri webviews without WASM fetch.
  const sqlMod = (await import("sql.js/dist/sql-asm.js")) as unknown as {
    default?: () => Promise<{ Database: new (data?: Uint8Array) => { exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>; close(): void } }>;
  };
  const initSqlJs = sqlMod.default ?? (sqlMod as unknown as () => Promise<{ Database: new (data?: Uint8Array) => { exec(sql: string): Array<{ columns: string[]; values: unknown[][] }>; close(): void } }>);
  const SQL = await initSqlJs();
  const db = new SQL.Database(dbBytes);

  try {
    const deckNamesById = new Map<string, string>();
    try {
      const colRes = db.exec("SELECT decks FROM col LIMIT 1");
      const rawDecks = colRes[0]?.values[0]?.[0];
      if (typeof rawDecks === "string") {
        const parsed = JSON.parse(rawDecks) as Record<string, { name?: string }>;
        for (const [id, info] of Object.entries(parsed)) {
          if (info?.name) deckNamesById.set(id, info.name);
        }
      }
    } catch {
      // Newer schemas store decks in a separate `decks` table
      try {
        const decksRes = db.exec("SELECT id, name FROM decks");
        for (const row of decksRes[0]?.values ?? []) {
          deckNamesById.set(String(row[0]), String(row[1]));
        }
      } catch {
        // Fallback to Default deck
      }
    }

    let noteRows: unknown[][] = [];
    try {
      const res = db.exec(
        "SELECT n.id, n.flds, n.tags, MIN(c.did) AS did FROM notes n LEFT JOIN cards c ON c.nid = n.id GROUP BY n.id ORDER BY n.id",
      );
      noteRows = res[0]?.values ?? [];
    } catch {
      const res = db.exec("SELECT id, flds, tags, 1 AS did FROM notes ORDER BY id");
      noteRows = res[0]?.values ?? [];
    }

    const parsedRows: AnkiNoteRow[] = [];
    for (const row of noteRows) {
      const id = String(row[0] ?? parsedRows.length + 1);
      const fldsRaw = String(row[1] ?? "");
      const tagsRaw = String(row[2] ?? "");
      const did = row[3] != null ? String(row[3]) : "1";
      const deck = deckNamesById.get(did) ?? "Default";
      const fields = fldsRaw.split("\x1f");
      const tags = tagsRaw.trim().split(/\s+/).filter(Boolean);
      parsedRows.push({ id, deck, fields, tags });
    }

    return buildPackFromAnkiRows(parsedRows, options);
  } finally {
    db.close();
  }
}
