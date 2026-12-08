import { Fragment, useMemo, type ReactNode } from "react";
import { parseInline, parseMarkdown, type InlineNode, type MarkdownBlock } from "./markdown.ts";

export interface MarkdownProps {
  /** Raw Markdown source (for example, GitHub release notes or AI tutor replies). */
  content: string;
  /**
   * Minimum semantic heading level (`<h1>`–`<h6>`) to emit, shifting document headings
   * down so they fit under the surrounding section heading without breaking outline order.
   */
  baseHeadingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  /** Convert single newlines inside paragraphs into `<br>` breaks (chat/tutor style). */
  breaks?: boolean;
  className?: string;
}

function findMinHeadingLevel(blocks: MarkdownBlock[]): number {
  let min = 6;
  for (const block of blocks) {
    if (block.type === "heading" && block.level < min) {
      min = block.level;
    } else if (block.type === "blockquote") {
      const nested = findMinHeadingLevel(block.blocks);
      if (nested < min) min = nested;
    } else if (block.type === "list") {
      for (const item of block.items) {
        if (item.children) {
          const nested = findMinHeadingLevel(item.children);
          if (nested < min) min = nested;
        }
      }
    }
  }
  return min;
}

function renderInlines(nodes: InlineNode[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return <Fragment key={index}>{node.value}</Fragment>;
      case "code":
        return (
          <code key={index} className="k-code">
            {node.value}
          </code>
        );
      case "strong":
        return <strong key={index}>{renderInlines(node.children)}</strong>;
      case "em":
        return <em key={index}>{renderInlines(node.children)}</em>;
      case "del":
        return <del key={index}>{renderInlines(node.children)}</del>;
      case "link":
        return (
          <a key={index} href={node.href} target="_blank" rel="noopener noreferrer">
            {renderInlines(node.children)}
          </a>
        );
      case "break":
        return <br key={index} />;
    }
  });
}

function renderHeading(level: 1 | 2 | 3 | 4 | 5 | 6, visualLevel: number, children: ReactNode, key: number): ReactNode {
  const className = `k-md-h${visualLevel}`;
  switch (level) {
    case 1:
      return (
        <h1 key={key} className={className}>
          {children}
        </h1>
      );
    case 2:
      return (
        <h2 key={key} className={className}>
          {children}
        </h2>
      );
    case 3:
      return (
        <h3 key={key} className={className}>
          {children}
        </h3>
      );
    case 4:
      return (
        <h4 key={key} className={className}>
          {children}
        </h4>
      );
    case 5:
      return (
        <h5 key={key} className={className}>
          {children}
        </h5>
      );
    case 6:
      return (
        <h6 key={key} className={className}>
          {children}
        </h6>
      );
  }
}

function renderBlocks(blocks: MarkdownBlock[], baseHeadingLevel: number, minDocLevel: number): ReactNode[] {
  return blocks.map((block, index) => {
    switch (block.type) {
      case "heading": {
        const semanticLevel = Math.min(6, Math.max(1, baseHeadingLevel + (block.level - minDocLevel))) as
          | 1
          | 2
          | 3
          | 4
          | 5
          | 6;
        return renderHeading(semanticLevel, block.level, renderInlines(block.inlines), index);
      }
      case "paragraph":
        return <p key={index}>{renderInlines(block.inlines)}</p>;
      case "list": {
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex}>
            {renderInlines(item.inlines)}
            {item.children ? renderBlocks(item.children, baseHeadingLevel, minDocLevel) : null}
          </li>
        ));
        return block.ordered ? (
          <ol key={index} start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={index}>{items}</ul>
        );
      }
      case "table":
        return (
          <div key={index} className="k-md-table-wrap">
            <table className="k-md-table">
              <thead>
                <tr>
                  {block.headers.map((cell, colIndex) => {
                    const align = block.alignments[colIndex];
                    return (
                      <th key={colIndex} style={align ? { textAlign: align } : undefined}>
                        {renderInlines(cell)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {block.rows.length > 0 && (
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, colIndex) => {
                        const align = block.alignments[colIndex];
                        return (
                          <td key={colIndex} style={align ? { textAlign: align } : undefined}>
                            {renderInlines(cell)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
      case "code":
        return (
          <pre key={index} data-language={block.language}>
            <code>{block.content}</code>
          </pre>
        );
      case "blockquote":
        return <blockquote key={index}>{renderBlocks(block.blocks, baseHeadingLevel, minDocLevel)}</blockquote>;
      case "hr":
        return <hr key={index} />;
    }
  });
}

/** Render inline Markdown (bold, italics, code, links) without a block wrapper. */
export function InlineMarkdown({ content }: { content: string }) {
  const nodes = useMemo(() => parseInline(content), [content]);
  return <>{renderInlines(nodes)}</>;
}

/** Render Markdown prose safely as React elements with no raw HTML injection. */
export function Markdown({ content, baseHeadingLevel = 1, breaks = false, className }: MarkdownProps) {
  const { blocks, minDocLevel } = useMemo(() => {
    const parsed = parseMarkdown(content, { breaks });
    return { blocks: parsed, minDocLevel: findMinHeadingLevel(parsed) };
  }, [content, breaks]);

  if (blocks.length === 0) return null;

  return (
    <div className={className ? `k-markdown ${className}` : "k-markdown"}>
      {renderBlocks(blocks, baseHeadingLevel, minDocLevel)}
    </div>
  );
}
