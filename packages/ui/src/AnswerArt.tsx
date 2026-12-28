import { useId } from "react";
import { CelebrationBurst } from "./Celebration.tsx";

export interface AnswerMoment {
  kind: "correct" | "miss" | "retry" | "assisted" | "record" | "run" | "recovered";
  streak: number;
  previousBest: number;
}

export function answerHeadline(moment: AnswerMoment | undefined) {
  switch (moment?.kind) {
    case "run":
      return moment.streak + (moment.streak === 5 ? " correct in a row" : " in a row!");
    case "record":
      return "New personal best!";
    case "recovered":
      return "You got it back";
    case "retry":
      return "Correct on retry";
    case "assisted":
      return "You got it";
    default:
      return "Correct";
  }
}

function topicSymbol(concepts: readonly string[], paint: string) {
  // Only use authored concept tags. The art never implies a particular answer.
  if (concepts.some((tag) => ["backups", "backup-strategy", "immutable-backups"].includes(tag))) {
    return (
      <>
        {[14, 87].map((x, i) => (
          <g key={x} transform={`translate(${x} 34)`}>
            <path fill={i ? "#279a76" : "#8850dd"} d="M0 6Q0 0 6 0H21L29 6H53Q59 6 59 12V43H0Z" />
            <rect x="5" y="10" width="49" height="29" rx="4" fill="#fff8eb" />
            <path fill={i ? paint : "#b491ff"} d="M0 17H59L55 44Q55 48 50 48H9Q4 48 4 44Z" />
          </g>
        ))}
      </>
    );
  }
  if (
    concepts.some((tag) =>
      [
        "least-privilege",
        "authentication",
        "authentication-factors",
        "mfa",
        "encryption",
        "disk-encryption",
        "pki",
      ].includes(tag),
    )
  ) {
    return (
      <>
        <path d="M61 52V39a19 19 0 1 1 38 0V52" stroke="#b198ff" strokeWidth="9" />
        <rect x="49" y="45" width="62" height="49" rx="10" fill={paint} />
        <circle cx="80" cy="65" r="6" fill="#153535" />
        <path d="M80 68v10" stroke="#153535" strokeWidth="5" strokeLinecap="round" />
      </>
    );
  }
  if (
    concepts.some(
      (tag) => tag.startsWith("network-") || ["dns", "segmentation", "dhcp", "ethernet-cabling"].includes(tag),
    )
  ) {
    return (
      <>
        <path d="M80 30V56M38 82V56H122V82M80 55V82" stroke="#b198ff" strokeWidth="5" strokeLinejoin="round" />
        {[38, 80, 122].map((x) => (
          <rect key={x} x={x - 12} y="72" width="24" height="20" rx="5" fill={paint} />
        ))}
        <rect x="62" y="18" width="36" height="25" rx="6" fill="#b198ff" />
      </>
    );
  }
  return null;
}

export function AnswerArt({
  kind,
  streak,
  animate,
  concepts,
}: {
  kind: AnswerMoment["kind"] | "partial" | "reveal";
  streak: number;
  animate: boolean;
  concepts: readonly string[];
}) {
  const id = useId();
  const record = kind === "record";
  const run = kind === "run";
  const miss = kind === "miss";
  const partial = kind === "partial";
  const reveal = kind === "reveal";
  const dual = run && streak >= 10;
  const colors =
    record || partial
      ? ["#fff4ab", "#ffbd43", "#dd7b17"]
      : run || reveal || kind === "recovered"
        ? ["#ecdfff", "#ac7aff", "#6832d8"]
        : miss
          ? ["#ffc2ad", "#ff9083", "#e76452"]
          : ["#baffed", "#5ee2ac", "#16aa76"];
  const paint = `url(#${id})`;
  const topic = (kind === "correct" || miss) && topicSymbol(concepts, paint);
  const bolt = "M8 45 36 3Q38 0 41 0H54L45 28H66L24 82L32 50H10Q5 50 8 45Z";
  return (
    <div className="k-answer-art" aria-hidden="true">
      {animate && (record || run || kind === "recovered") && (
        <CelebrationBurst active tone={record ? "amber" : "cobalt"} count={record ? 22 : 12} spread={0.52} />
      )}
      <svg viewBox="0 0 160 116" fill="none">
        <defs>
          <linearGradient id={id} x1="20%" y1="0%" x2="70%" y2="100%">
            <stop stopColor={colors[0]} />
            <stop offset=".56" stopColor={colors[1]} />
            <stop offset="1" stopColor={colors[2]} />
          </linearGradient>
        </defs>
        {[54, 43, 33].map((r) => (
          <circle key={r} cx="80" cy="58" r={r} fill={colors[1]} opacity=".09" />
        ))}
        <g className="k-answer-symbol">
          {topic ||
            (record ? (
              <>
                <path d="M54 26H36Q36 53 64 54M106 26H124Q124 53 96 54" stroke="#ffcb62" strokeWidth="6" />
                <path d="M74 61H86V80Q86 87 102 89H58Q74 87 74 80Z" fill={paint} />
                <rect x="55" y="88" width="50" height="9" rx="3" fill={paint} />
                <path d="M50 18H110V34C110 89 50 89 50 34Z" fill={paint} />
                <rect x="47" y="15" width="66" height="7" rx="3" fill={paint} />
                <path
                  d="M80 28 84 37 94 38 87 45 89 55 80 50 71 55 73 45 66 38 76 37Z"
                  fill="#fff8c6"
                  stroke="#e9a033"
                />
              </>
            ) : reveal ? (
              <>
                <path d="M36 58Q80 1 124 58Q80 115 36 58Z" fill={paint} />
                <circle cx="80" cy="58" r="17" fill="#fff" />
                <circle cx="80" cy="58" r="9" fill="#33205d" />
                <circle cx="84" cy="54" r="3" fill="#fff" />
              </>
            ) : run ? (
              <>
                {dual && <path transform="translate(19 24)" d={bolt} fill="#59dcb5" />}
                <g transform={dual ? "translate(66 12)" : "translate(43 16)"}>
                  <path transform="translate(0 4)" d={bolt} fill={colors[2]} />
                  <path d={bolt} fill={paint} />
                </g>
              </>
            ) : (
              <>
                <circle cx="80" cy="58" r="29" fill={paint} />
                <path
                  d={miss ? "M68 56a13 13 0 1 1 3 11M67 48v10h10" : partial ? "M68 58h24" : "m67 58 9 9 17-19"}
                  stroke="#172522"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            ))}
        </g>
        {!miss && !partial && !reveal && kind !== "assisted" && (
          <g className="k-answer-stars">
            <path
              d="M21 24Q22 33 30 34Q22 35 21 44Q20 35 12 34Q20 33 21 24M124 76Q126 87 135 88Q126 89 124 100Q123 89 113 88Q123 87 124 76"
              fill={colors[0]}
            />
            <path d="M114 8Q115 15 122 16Q115 17 114 24Q113 17 106 16Q113 15 114 8" fill="#c0a3ff" />
            <circle cx="139" cy="49" r="2.5" fill="#75edc7" />
            <circle cx="31" cy="84" r="2.5" fill="#e6c579" />
          </g>
        )}
      </svg>
    </div>
  );
}
