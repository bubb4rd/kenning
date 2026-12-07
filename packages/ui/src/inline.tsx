import type { ReactNode } from "react";

/**
 * Pack prose marks hostnames, addresses and commands with backticks. Render those spans as code
 * instead of showing the backticks. Text with an unmatched backtick is left exactly as written.
 */
export function inlineCode(text: string | undefined): ReactNode {
  if (!text || !text.includes("`")) return text;
  const parts = text.split("`");
  if (parts.length % 2 === 0) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <code key={i} className="k-code">
        {part}
      </code>
    ) : (
      part
    ),
  );
}

/** The same prose with its backticks removed, for places that only take plain text, like `<option>`. */
export function plainText(text: string | undefined): string {
  return text ? text.replace(/`/g, "") : "";
}
