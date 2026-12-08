import { Markdown } from "@kenning/ui";

/**
 * Thin rendering boundary for Tutor message content.
 * Delegates directly to `@kenning/ui`'s `<Markdown>` so any upstream markdown fixes
 * (e.g. from the `tutor-markdown` branch) apply automatically with zero merge conflicts.
 */
export function TutorMessageBody({
  content,
  className = "tp-msg-md",
}: {
  content: string;
  className?: string;
}) {
  return <Markdown content={content} baseHeadingLevel={4} breaks className={className} />;
}
