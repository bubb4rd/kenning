import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "../src/markdown.ts";

const V021_RELEASE_NOTES = `## Kenning v0.2.1

### Highlights
- **Custom picker primitives** (#16): adds shared \`Select\`, \`Floating\`, and \`Tooltip\` primitives with keyboard navigation and typeahead, replacing native \`<select>\` menus across desktop views and PBQ editors.
- **Desktop PBQ drag-and-drop fix** (#15): disables Tauri's native file-drop handler on the main window so ordering and topology drags land properly in the webview, and strips backticks from plain-text option labels.

### Downloads
- **macOS (Apple Silicon & Intel, signed & notarized)**: \`Kenning_0.2.1_universal.dmg\`
- **Windows (x64)**: \`Kenning_0.2.1_x64-setup.exe\` or \`Kenning_0.2.1_x64_en-US.msi\`
- **Content packs**: \`.kpack\` bundles + \`SHA256SUMS.txt\`

### Verification
- \`Kenning_0.2.1_universal.dmg\` SHA-256: \`5fb8cdb785eee9cf069c650cc4ca21211973d9db1fa89e5044241e25ef9309ca\`
- \`Kenning_universal.app.tar.gz\` SHA-256: \`9fe53d8d009f9c44c9837c74541a27f6ca9386a813e14cb9adcb08eeea2a3a01\`
- Curated content packs passed strict \`kenning-eval\` static checks prior to release; see \`SHA256SUMS.txt\` and \`docs/releasing.md\`.`;

describe("parseMarkdown", () => {
  it("parses Kenning release notes into headings, bullet lists, bold labels, and inline code", () => {
    const blocks = parseMarkdown(V021_RELEASE_NOTES);
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "heading",
      "list",
      "heading",
      "list",
      "heading",
      "list",
    ]);

    expect(blocks[0]).toEqual({
      type: "heading",
      level: 2,
      inlines: [{ type: "text", value: "Kenning v0.2.1" }],
    });

    expect(blocks[1]).toEqual({
      type: "heading",
      level: 3,
      inlines: [{ type: "text", value: "Highlights" }],
    });

    const highlights = blocks[2];
    expect(highlights?.type).toBe("list");
    if (highlights?.type === "list") {
      expect(highlights.ordered).toBe(false);
      expect(highlights.items).toHaveLength(2);
      const first = highlights.items[0];
      expect(first).toBeDefined();
      if (first) {
        expect(first.inlines[0]).toEqual({
          type: "strong",
          children: [{ type: "text", value: "Custom picker primitives" }],
        });
        expect(first.inlines).toContainEqual({
          type: "code",
          value: "<select>",
        });
      }
    }

    const verification = blocks[6];
    expect(verification?.type).toBe("list");
    if (verification?.type === "list") {
      expect(verification.items).toHaveLength(3);
      const first = verification.items[0];
      expect(first).toBeDefined();
      if (first) {
        expect(first.inlines).toEqual([
          { type: "code", value: "Kenning_0.2.1_universal.dmg" },
          { type: "text", value: " SHA-256: " },
          { type: "code", value: "5fb8cdb785eee9cf069c650cc4ca21211973d9db1fa89e5044241e25ef9309ca" },
        ]);
      }
    }
  });

  it("handles CRLF line endings and empty inputs", () => {
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("   \r\n\r\n  ")).toEqual([]);
    const blocks = parseMarkdown("## Title\r\n\r\nFirst line\r\nsecond line\r\n");
    expect(blocks).toEqual([
      { type: "heading", level: 2, inlines: [{ type: "text", value: "Title" }] },
      { type: "paragraph", inlines: [{ type: "text", value: "First line second line" }] },
    ]);
  });

  it("parses fenced code blocks, blockquotes, horizontal rules, and ordered/nested lists", () => {
    const src = [
      "> **Note:** backup first",
      ">",
      "> Run the command below.",
      "",
      "```sh",
      "shasum -a 256 -c SHA256SUMS.txt",
      "```",
      "",
      "---",
      "",
      "2. First step",
      "   - Nested bullet",
      "3. Second step",
    ].join("\n");

    const blocks = parseMarkdown(src);
    expect(blocks[0]).toEqual({
      type: "blockquote",
      blocks: [
        {
          type: "paragraph",
          inlines: [
            { type: "strong", children: [{ type: "text", value: "Note:" }] },
            { type: "text", value: " backup first" },
          ],
        },
        {
          type: "paragraph",
          inlines: [{ type: "text", value: "Run the command below." }],
        },
      ],
    });
    expect(blocks[1]).toEqual({
      type: "code",
      language: "sh",
      content: "shasum -a 256 -c SHA256SUMS.txt",
    });
    expect(blocks[2]).toEqual({ type: "hr" });
    expect(blocks[3]).toEqual({
      type: "list",
      ordered: true,
      start: 2,
      items: [
        {
          inlines: [{ type: "text", value: "First step" }],
          children: [
            {
              type: "list",
              ordered: false,
              start: undefined,
              items: [{ inlines: [{ type: "text", value: "Nested bullet" }] }],
            },
          ],
        },
        {
          inlines: [{ type: "text", value: "Second step" }],
        },
      ],
    });
  });

  it("does not treat issue numbers like #16 or inline triple-backticks as headings or fences", () => {
    expect(parseMarkdown("#16 fixed a bug")).toEqual([
      { type: "paragraph", inlines: [{ type: "text", value: "#16 fixed a bug" }] },
    ]);
    expect(parseMarkdown("```inline```")).toEqual([
      { type: "paragraph", inlines: [{ type: "code", value: "inline" }] },
    ]);
  });

  it("parses GFM pipe tables with alignments, inline formatting, escaped pipes, and code-span pipes", () => {
    const src = [
      "Here's the correct rule set.",
      "| # | Action | Source | Destination | Proto | Port |",
      "|---:|:---:|:---|----|---|---|",
      "| 1 | **DENY** | `10.168.3.77/32` | `0.0.0.0/0` (any) | any | any |",
      "| 2 | ALLOW | `a \\| b` | `tcp | udp` | TCP | 443 |",
      "Rules 2 and 3 can swap places.",
    ].join("\n");

    const blocks = parseMarkdown(src);
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "table", "paragraph"]);
    expect(blocks[0]).toEqual({
      type: "paragraph",
      inlines: [{ type: "text", value: "Here's the correct rule set." }],
    });
    expect(blocks[1]).toEqual({
      type: "table",
      headers: [
        [{ type: "text", value: "#" }],
        [{ type: "text", value: "Action" }],
        [{ type: "text", value: "Source" }],
        [{ type: "text", value: "Destination" }],
        [{ type: "text", value: "Proto" }],
        [{ type: "text", value: "Port" }],
      ],
      alignments: ["right", "center", "left", null, null, null],
      rows: [
        [
          [{ type: "text", value: "1" }],
          [{ type: "strong", children: [{ type: "text", value: "DENY" }] }],
          [{ type: "code", value: "10.168.3.77/32" }],
          [{ type: "code", value: "0.0.0.0/0" }, { type: "text", value: " (any)" }],
          [{ type: "text", value: "any" }],
          [{ type: "text", value: "any" }],
        ],
        [
          [{ type: "text", value: "2" }],
          [{ type: "text", value: "ALLOW" }],
          [{ type: "code", value: "a \\| b" }],
          [{ type: "code", value: "tcp | udp" }],
          [{ type: "text", value: "TCP" }],
          [{ type: "text", value: "443" }],
        ],
      ],
    });
    expect(blocks[2]).toEqual({
      type: "paragraph",
      inlines: [{ type: "text", value: "Rules 2 and 3 can swap places." }],
    });
  });

  it("handles tables without outer pipes, escaped pipes outside code, and ragged rows", () => {
    const src = [
      "Col A | Col B",
      "--- | ---",
      "a \\| b | ok",
      "only one |",
      "one | two | three",
    ].join("\n");

    const blocks = parseMarkdown(src);
    expect(blocks).toEqual([
      {
        type: "table",
        headers: [[{ type: "text", value: "Col A" }], [{ type: "text", value: "Col B" }]],
        alignments: [null, null],
        rows: [
          [[{ type: "text", value: "a | b" }], [{ type: "text", value: "ok" }]],
          [[{ type: "text", value: "only one" }], []],
          [[{ type: "text", value: "one" }], [{ type: "text", value: "two" }]],
        ],
      },
    ]);
  });

  it("converts single newlines to hard breaks only when breaks option is enabled", () => {
    const src = "Rule 1: DENY\nRule 2: ALLOW";
    expect(parseMarkdown(src)).toEqual([
      { type: "paragraph", inlines: [{ type: "text", value: "Rule 1: DENY Rule 2: ALLOW" }] },
    ]);
    expect(parseMarkdown(src, { breaks: true })).toEqual([
      {
        type: "paragraph",
        inlines: [
          { type: "text", value: "Rule 1: DENY" },
          { type: "break" },
          { type: "text", value: "Rule 2: ALLOW" },
        ],
      },
    ]);
  });
});

describe("parseInline", () => {
  it("preserves intraword underscores in filenames while parsing standalone italic underscores", () => {
    expect(parseInline("Kenning_0.2.1_universal.dmg and Kenning_0.2.1_x64_en-US.msi")).toEqual([
      { type: "text", value: "Kenning_0.2.1_universal.dmg and Kenning_0.2.1_x64_en-US.msi" },
    ]);
    expect(parseInline("see _italics_ and (_wrapped_)")).toEqual([
      { type: "text", value: "see " },
      { type: "em", children: [{ type: "text", value: "italics" }] },
      { type: "text", value: " and (" },
      { type: "em", children: [{ type: "text", value: "wrapped" }] },
      { type: "text", value: ")" },
    ]);
  });

  it("parses bold, italic, bold+italic, strikethrough, and escapes", () => {
    expect(parseInline("**bold** *em* ***both*** ~~old~~ \\*literal\\*")).toEqual([
      { type: "strong", children: [{ type: "text", value: "bold" }] },
      { type: "text", value: " " },
      { type: "em", children: [{ type: "text", value: "em" }] },
      { type: "text", value: " " },
      { type: "strong", children: [{ type: "em", children: [{ type: "text", value: "both" }] }] },
      { type: "text", value: " " },
      { type: "del", children: [{ type: "text", value: "old" }] },
      { type: "text", value: " *literal*" },
    ]);
  });

  it("parses safe links and autolinks while rejecting unsafe protocols", () => {
    expect(
      parseInline('[**Releases**](https://github.com/bubb4rd/kenning/releases "GitHub") and <https://example.com>'),
    ).toEqual([
      {
        type: "link",
        href: "https://github.com/bubb4rd/kenning/releases",
        children: [{ type: "strong", children: [{ type: "text", value: "Releases" }] }],
      },
      { type: "text", value: " and " },
      {
        type: "link",
        href: "https://example.com",
        children: [{ type: "text", value: "https://example.com" }],
      },
    ]);

    expect(parseInline("[click](javascript:alert(1)) and <javascript:alert(1)>")).toEqual([
      { type: "text", value: "[click](javascript:alert(1)) and <javascript:alert(1)>" },
    ]);
  });

  it("supports multi-backtick code spans and leaves unmatched backticks literal", () => {
    expect(parseInline("``code with `tick` inside`` and `unmatched")).toEqual([
      { type: "code", value: "code with `tick` inside" },
      { type: "text", value: " and `unmatched" },
    ]);
  });
});
