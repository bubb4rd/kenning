export type InlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "em"; children: InlineNode[] }
  | { type: "del"; children: InlineNode[] }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "break" };

export interface MarkdownListItem {
  inlines: InlineNode[];
  children?: MarkdownBlock[];
}

export type MarkdownTableAlignment = "left" | "center" | "right" | null;

export interface ParseMarkdownOptions {
  /** Convert single newlines inside paragraphs into hard `<br>` breaks (chat/tutor style). */
  breaks?: boolean;
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineNode[] }
  | { type: "paragraph"; inlines: InlineNode[] }
  | { type: "list"; ordered: boolean; start?: number; items: MarkdownListItem[] }
  | {
      type: "table";
      headers: InlineNode[][];
      alignments: MarkdownTableAlignment[];
      rows: InlineNode[][][];
    }
  | { type: "code"; language?: string; content: string }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "hr" };

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/;
const UNORDERED_ITEM_RE = /^([ \t]*)([-*+])[ \t]+(.*)$/;
const ORDERED_ITEM_RE = /^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/;
const TABLE_DELIM_CELL_RE = /^:?-{1,}:?$/;
const ESCAPABLE_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORD_CHAR_RE = /^[A-Za-z0-9]$/;
const SAFE_URL_RE = /^(?:https?:\/\/|mailto:)/i;

function indentWidth(ws: string): number {
  let width = 0;
  for (const ch of ws) {
    width += ch === "\t" ? 2 : 1;
  }
  return width;
}

function stripIndent(line: string, count: number): string {
  let removed = 0;
  let i = 0;
  while (i < line.length && removed < count) {
    const ch = line.charAt(i);
    if (ch === "\t") {
      removed += 2;
      i += 1;
    } else if (ch === " ") {
      removed += 1;
      i += 1;
    } else {
      break;
    }
  }
  return line.slice(i);
}

function isFenceOpen(line: string): { marker: string; char: string; language?: string } | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match) return null;
  const marker = match[1] ?? "";
  const info = (match[2] ?? "").trim();
  const char = marker.charAt(0);
  if (!char) return null;
  // CommonMark: backtick fence info strings cannot contain backticks (prevents ```code``` inline spans from matching).
  if (char === "`" && info.includes("`")) return null;
  const language = info.split(/\s+/)[0] || undefined;
  return { marker, char, language };
}

/**
 * Split a GFM table row into raw cell strings, respecting backslash-escaped pipes (`\|`)
 * and inline code spans (`` `a | b` ``). Returns null when the line has no unescaped pipe.
 */
function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const cells: string[] = [];
  let current = "";
  let pipeCount = 0;
  let leadingPipe = false;
  let trailingPipe = false;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed.charAt(i);

    if (ch === "\\" && i + 1 < trimmed.length) {
      const next = trimmed.charAt(i + 1);
      if (next === "|") {
        // Unescape `\|` into a literal pipe inside the cell without splitting.
        current += "|";
      } else {
        current += ch + next;
      }
      i += 2;
      continue;
    }

    if (ch === "`") {
      const tickEnd = skipCodeSpan(trimmed, i);
      if (tickEnd !== -1) {
        current += trimmed.slice(i, tickEnd);
        i = tickEnd;
        continue;
      }
    }

    if (ch === "|") {
      if (i === 0) {
        leadingPipe = true;
      }
      if (i === trimmed.length - 1) {
        trailingPipe = true;
      }
      pipeCount += 1;
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (pipeCount === 0) return null;
  cells.push(current.trim());

  if (leadingPipe) cells.shift();
  if (trailingPipe) cells.pop();
  return cells.length > 0 ? cells : null;
}

function parseTableDelimiterRow(line: string): MarkdownTableAlignment[] | null {
  const cells = splitTableRow(line);
  if (!cells || cells.length === 0) return null;

  const alignments: MarkdownTableAlignment[] = [];
  for (const cell of cells) {
    if (!TABLE_DELIM_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) alignments.push("center");
    else if (left) alignments.push("left");
    else if (right) alignments.push("right");
    else alignments.push(null);
  }
  return alignments;
}

function parseTableStart(
  lines: string[],
  index: number,
): { headers: string[]; alignments: MarkdownTableAlignment[] } | null {
  if (index + 1 >= lines.length) return null;
  const headerLine = lines[index] ?? "";
  const delimLine = lines[index + 1] ?? "";
  if (isSingleLineBlockStart(headerLine)) return null;
  const alignments = parseTableDelimiterRow(delimLine);
  if (!alignments) return null;
  const headers = splitTableRow(headerLine);
  if (!headers || headers.length !== alignments.length) return null;
  return { headers, alignments };
}

function isSingleLineBlockStart(line: string): boolean {
  return (
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    isFenceOpen(line) !== null ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_ITEM_RE.test(line) ||
    ORDERED_ITEM_RE.test(line)
  );
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  return isSingleLineBlockStart(line) || parseTableStart(lines, index) !== null;
}

function parseListItemLine(
  line: string,
): { indent: number; ordered: boolean; start: number; text: string; contentIndent: number } | null {
  const ul = UNORDERED_ITEM_RE.exec(line);
  if (ul) {
    const indent = indentWidth(ul[1] ?? "");
    return {
      indent,
      ordered: false,
      start: 1,
      text: ul[3] ?? "",
      contentIndent: indent + 2,
    };
  }
  const ol = ORDERED_ITEM_RE.exec(line);
  if (ol) {
    const indent = indentWidth(ol[1] ?? "");
    const num = ol[2] ?? "1";
    return {
      indent,
      ordered: true,
      start: Number.parseInt(num, 10),
      text: ol[4] ?? "",
      contentIndent: indent + num.length + 2,
    };
  }
  return null;
}

/**
 * Parse a practical subset of GitHub-flavored Markdown (headings, paragraphs, nested
 * ordered/unordered lists, pipe tables, fenced code blocks, blockquotes, horizontal rules,
 * and inline code, emphasis, strikethrough, and safe links) into a renderable AST.
 */
export function parseMarkdown(source: string, options?: ParseMarkdownOptions): MarkdownBlock[] {
  if (!source) return [];
  const breaks = options?.breaks ?? false;
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Skip blank lines.
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block.
    const fence = isFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^ {0,3}${fence.char}{${fence.marker.length},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({
        type: "code",
        language: fence.language,
        content: codeLines.join("\n"),
      });
      continue;
    }

    // ATX heading.
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const hashes = heading[1] ?? "#";
      const content = heading[2] ?? "";
      const level = hashes.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: "heading", level, inlines: parseInline(content.trim()) });
      i += 1;
      continue;
    }

    // Horizontal rule (checked before list so `---` or `* * *` isn't parsed as a bullet).
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // Blockquote.
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = BLOCKQUOTE_RE.exec(lines[i] ?? "");
        if (!qm) break;
        quoteLines.push(qm[1] ?? "");
        i += 1;
      }
      blocks.push({ type: "blockquote", blocks: parseMarkdown(quoteLines.join("\n"), options) });
      continue;
    }

    // Ordered or unordered list.
    const firstItem = parseListItemLine(line);
    if (firstItem) {
      const ordered = firstItem.ordered;
      const baseIndent = firstItem.indent;
      const start = ordered && firstItem.start !== 1 ? firstItem.start : undefined;
      const items: MarkdownListItem[] = [];

      while (i < lines.length) {
        const parsed = parseListItemLine(lines[i] ?? "");
        if (!parsed || parsed.ordered !== ordered || parsed.indent !== baseIndent) break;

        const textLines: string[] = [parsed.text];
        const nestedLines: string[] = [];
        let collectingNested = false;
        i += 1;

        while (i < lines.length) {
          const next = lines[i] ?? "";

          if (next.trim() === "") {
            // Look ahead past blank lines to see if the list or nested content continues.
            let peek = i + 1;
            while (peek < lines.length && (lines[peek] ?? "").trim() === "") peek += 1;
            if (peek >= lines.length) {
              i = peek;
              break;
            }
            const nextNonBlank = lines[peek] ?? "";
            const nextItem = parseListItemLine(nextNonBlank);
            if (nextItem && nextItem.ordered === ordered && nextItem.indent === baseIndent) {
              i = peek;
              break;
            }
            const nextIndent = indentWidth(/^[ \t]*/.exec(nextNonBlank)?.[0] ?? "");
            if (nextIndent > baseIndent) {
              collectingNested = true;
              nestedLines.push("");
              i += 1;
              continue;
            }
            i = peek;
            break;
          }

          const sibling = parseListItemLine(next);
          if (sibling && sibling.indent <= baseIndent) {
            break;
          }

          const nextIndent = indentWidth(/^[ \t]*/.exec(next)?.[0] ?? "");
          if (nextIndent > baseIndent) {
            const unindented = stripIndent(next, parsed.contentIndent);
            const nextUnindented = i + 1 < lines.length ? stripIndent(lines[i + 1] ?? "", parsed.contentIndent) : "";
            const startsNestedTable = parseTableStart([unindented, nextUnindented], 0) !== null;
            if (collectingNested || sibling || isSingleLineBlockStart(unindented) || startsNestedTable) {
              collectingNested = true;
              nestedLines.push(stripIndent(next, Math.min(nextIndent, parsed.contentIndent)));
            } else {
              textLines.push(next.trim());
            }
            i += 1;
            continue;
          }

          // Non-indented non-list block ends the list; plain wrapped text continues this item.
          if (isBlockStart(lines, i)) break;
          textLines.push(next.trim());
          i += 1;
        }

        const item: MarkdownListItem = {
          inlines: parseParagraphLines(textLines, breaks),
        };
        const nestedSource = nestedLines.join("\n").trim();
        if (nestedSource) {
          item.children = parseMarkdown(nestedSource, options);
        }
        items.push(item);
      }

      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    // GFM pipe table.
    const tableStart = parseTableStart(lines, i);
    if (tableStart) {
      const colCount = tableStart.alignments.length;
      const rows: InlineNode[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (rowLine.trim() === "" || isSingleLineBlockStart(rowLine)) break;
        const rawCells = splitTableRow(rowLine);
        if (!rawCells) break;
        const normalized: InlineNode[][] = [];
        for (let col = 0; col < colCount; col += 1) {
          const cellText = rawCells[col] ?? "";
          normalized.push(cellText ? parseInline(cellText) : []);
        }
        rows.push(normalized);
        i += 1;
      }
      blocks.push({
        type: "table",
        headers: tableStart.headers.map((h) => (h ? parseInline(h) : [])),
        alignments: tableStart.alignments,
        rows,
      });
      continue;
    }

    // Paragraph.
    const paraLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      if (current.trim() === "" || (paraLines.length > 0 && isBlockStart(lines, i))) break;
      paraLines.push(current);
      i += 1;
    }
    blocks.push({ type: "paragraph", inlines: parseParagraphLines(paraLines, breaks) });
  }

  return blocks;
}

function parseParagraphLines(lines: string[], breaks: boolean): InlineNode[] {
  const nodes: InlineNode[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? "";
    const hasTrailingSpacesBreak = / {2,}$/.test(raw);
    const hasBackslashBreak = /\\$/.test(raw) && !/\\\\$/.test(raw);
    const isLast = i === lines.length - 1;
    const cleaned = hasTrailingSpacesBreak
      ? raw.replace(/ +$/, "")
      : hasBackslashBreak && !isLast
        ? raw.slice(0, -1)
        : raw.trim();

    if (cleaned) {
      pushInlines(nodes, parseInline(cleaned));
    }

    if (!isLast) {
      if (breaks || hasTrailingSpacesBreak || hasBackslashBreak) {
        nodes.push({ type: "break" });
      } else {
        pushText(nodes, " ");
      }
    }
  }
  return nodes;
}

function pushText(nodes: InlineNode[], value: string): void {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === "text") {
    last.value += value;
  } else {
    nodes.push({ type: "text", value });
  }
}

function pushInlines(target: InlineNode[], additions: InlineNode[]): void {
  for (const node of additions) {
    if (node.type === "text") {
      pushText(target, node.value);
    } else {
      target.push(node);
    }
  }
}

function sanitizeHref(raw: string): string | null {
  let href = raw.trim();
  if (href.startsWith("<")) {
    const closeAngle = href.indexOf(">");
    if (closeAngle !== -1) {
      href = href.slice(1, closeAngle).trim();
    }
  } else {
    // Strip optional link title after whitespace: [label](https://example.com "Title").
    const spaceIdx = href.search(/\s/);
    if (spaceIdx !== -1) {
      href = href.slice(0, spaceIdx);
    }
  }
  if (!SAFE_URL_RE.test(href)) return null;
  return href;
}

/** Find matching closing delimiter outside of inline code spans and escapes. */
function findClosingDelimiter(text: string, start: number, delim: string, isUnderscore: boolean): number {
  const len = delim.length;
  let i = start;
  while (i <= text.length - len) {
    const ch = text.charAt(i);
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_RE.test(text.charAt(i + 1))) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const tickEnd = skipCodeSpan(text, i);
      if (tickEnd !== -1) {
        i = tickEnd;
        continue;
      }
    }
    if (text.startsWith(delim, i)) {
      const prev = i > 0 ? text.charAt(i - 1) : "";
      const next = i + len < text.length ? text.charAt(i + len) : "";
      // Closing delimiter cannot follow whitespace, and cannot sit intraword for underscores.
      const prevIsSpace = /\s/.test(prev);
      const nextIsWord = isUnderscore && WORD_CHAR_RE.test(next);
      // Avoid matching the start of a longer identical run when looking for a shorter delimiter (e.g., `*` inside `**`).
      const partOfLongerRun = len === 1 && (prev === delim || next === delim);
      if (!prevIsSpace && !nextIsWord && !partOfLongerRun && i > start) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

function skipCodeSpan(text: string, start: number): number {
  let ticks = 0;
  while (start + ticks < text.length && text.charAt(start + ticks) === "`") ticks += 1;
  let i = start + ticks;
  while (i < text.length) {
    if (text.charAt(i) === "`") {
      let run = 0;
      while (i + run < text.length && text.charAt(i + run) === "`") run += 1;
      if (run === ticks) return i + run;
      i += run;
    } else {
      i += 1;
    }
  }
  return -1;
}

function parseLink(text: string, start: number): { node: InlineNode; end: number } | null {
  // Scan label inside [...], respecting nested brackets and inline code spans.
  let depth = 0;
  let i = start;
  let labelEnd = -1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_RE.test(text.charAt(i + 1))) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      const tickEnd = skipCodeSpan(text, i);
      if (tickEnd !== -1) {
        i = tickEnd;
        continue;
      }
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        labelEnd = i;
        break;
      }
    }
    i += 1;
  }

  if (labelEnd === -1 || text.charAt(labelEnd + 1) !== "(") return null;

  // Scan destination inside (...), allowing balanced parentheses in URLs.
  let parenDepth = 0;
  let urlEnd = -1;
  for (let j = labelEnd + 1; j < text.length; j += 1) {
    const ch = text.charAt(j);
    if (ch === "\\" && j + 1 < text.length) {
      j += 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        urlEnd = j;
        break;
      }
    }
  }

  if (urlEnd === -1) return null;
  const label = text.slice(start + 1, labelEnd);
  const rawUrl = text.slice(labelEnd + 2, urlEnd);
  const href = sanitizeHref(rawUrl);
  if (!href) return null;

  return {
    node: { type: "link", href, children: parseInline(label) },
    end: urlEnd + 1,
  };
}

/** Parse inline Markdown spans (code, bold, italic, strikethrough, links, escapes). */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text.charAt(i);

    // Backslash escape for ASCII punctuation.
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_RE.test(text.charAt(i + 1))) {
      pushText(nodes, text.charAt(i + 1));
      i += 2;
      continue;
    }

    // Inline code span (single or multi-backtick).
    if (ch === "`") {
      let ticks = 0;
      while (i + ticks < text.length && text.charAt(i + ticks) === "`") ticks += 1;
      const closeEnd = skipCodeSpan(text, i);
      if (closeEnd !== -1) {
        let content = text.slice(i + ticks, closeEnd - ticks);
        if (content.length >= 2 && content.startsWith(" ") && content.endsWith(" ") && !/^ +$/.test(content)) {
          content = content.slice(1, -1);
        }
        nodes.push({ type: "code", value: content });
        i = closeEnd;
        continue;
      }
      pushText(nodes, text.slice(i, i + ticks));
      i += ticks;
      continue;
    }

    // Autolink <https://...> / <mailto:...>.
    if (ch === "<") {
      const close = text.indexOf(">", i + 1);
      if (close !== -1) {
        const inner = text.slice(i + 1, close);
        if (!/\s/.test(inner) && !inner.includes("<")) {
          const href = sanitizeHref(inner);
          if (href) {
            const display = href.toLowerCase().startsWith("mailto:") ? href.slice(7) : href;
            nodes.push({ type: "link", href, children: [{ type: "text", value: display }] });
            i = close + 1;
            continue;
          }
        }
      }
    }

    // Markdown link [label](url).
    if (ch === "[") {
      const link = parseLink(text, i);
      if (link) {
        nodes.push(link.node);
        i = link.end;
        continue;
      }
    }

    // Strikethrough ~~text~~.
    if (ch === "~" && text.charAt(i + 1) === "~" && i + 2 < text.length && !/\s/.test(text.charAt(i + 2))) {
      const close = findClosingDelimiter(text, i + 2, "~~", false);
      if (close !== -1) {
        nodes.push({ type: "del", children: parseInline(text.slice(i + 2, close)) });
        i = close + 2;
        continue;
      }
    }

    // Strong + emphasis (*** / ___), strong (** / __), emphasis (* / _).
    if (ch === "*" || ch === "_") {
      const isUnderscore = ch === "_";
      const prev = i > 0 ? text.charAt(i - 1) : "";
      const blockedByWord = isUnderscore && WORD_CHAR_RE.test(prev);

      if (!blockedByWord) {
        let run = 0;
        while (i + run < text.length && text.charAt(i + run) === ch && run < 3) run += 1;

        let matched = false;
        for (let len = run; len >= 1; len -= 1) {
          const delim = ch.repeat(len);
          if (i + len >= text.length || /\s/.test(text.charAt(i + len))) continue;
          const close = findClosingDelimiter(text, i + len, delim, isUnderscore);
          if (close !== -1) {
            const inner = parseInline(text.slice(i + len, close));
            if (len === 3) {
              nodes.push({ type: "strong", children: [{ type: "em", children: inner }] });
            } else if (len === 2) {
              nodes.push({ type: "strong", children: inner });
            } else {
              nodes.push({ type: "em", children: inner });
            }
            i = close + len;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
    }

    pushText(nodes, ch);
    i += 1;
  }

  return nodes;
}
