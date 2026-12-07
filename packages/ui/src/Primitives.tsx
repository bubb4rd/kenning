import React, { useEffect, useRef, useState } from "react";
import { ScoreCountUp } from "./Celebration.tsx";
import {
  AlertCircleIcon,
  AnkiEmblem,
  APlusEmblem,
  CheckCircleIcon,
  ClockIcon,
  FlagIcon,
  MinusCircleIcon,
  NetPlusEmblem,
  NotebookEmblem,
  PdfEmblem,
  PlusIcon,
  ProgressCircleIcon,
  SecPlusEmblem,
  ShieldCheckIcon,
  XCircleIcon,
} from "./Icons.tsx";
import { Tooltip } from "./Tooltip.tsx";

/* ---------- Course / Pack Emblem ---------- */

export type EmblemKind = "secplus" | "aplus" | "netplus" | "notebook" | "pdf" | "anki";

const EMBLEMS: Record<EmblemKind, React.FC<{ size?: number }>> = {
  secplus: SecPlusEmblem,
  aplus: APlusEmblem,
  netplus: NetPlusEmblem,
  notebook: NotebookEmblem,
  pdf: PdfEmblem,
  anki: AnkiEmblem,
};

export function emblemForPack(packId: string, title = ""): EmblemKind {
  const hay = `${packId} ${title}`.toLowerCase();
  if (hay.includes("sec") || hay.includes("701")) return "secplus";
  if (hay.includes("net") || hay.includes("n10")) return "netplus";
  if (hay.includes("aplus") || hay.includes("a+") || hay.includes("220-")) return "aplus";
  if (hay.includes("anki") || hay.includes("csv") || hay.includes("card")) return "anki";
  if (hay.includes("pdf")) return "pdf";
  return "notebook";
}

export function Emblem({ kind, size = "md" }: { kind: EmblemKind; size?: "sm" | "md" | "lg" }) {
  const Icon = EMBLEMS[kind];
  const px = size === "lg" ? 20 : size === "sm" ? 14 : 17;
  return (
    <span className={`k-emblem k-emblem-${size}`}>
      <Icon size={px} />
    </span>
  );
}

export function EmblemName({
  kind,
  name,
  code,
  size = "md",
}: {
  kind: EmblemKind;
  name: string;
  code?: string;
  size?: "sm" | "md" | "lg";
}) {
  return (
    <span className={`k-emblem-name k-emblem-name-${size}`}>
      <Emblem kind={kind} size={size} />
      <span className="k-emblem-name-text">{name}</span>
      {code && <span className="k-emblem-code tabular">{code}</span>}
    </span>
  );
}

/* ---------- Buttons and Keycaps ---------- */

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  icon?: React.ReactNode;
  kbd?: string;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, kbd, className = "", children, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={`k-btn k-btn-${variant} k-btn-${size} ${className}`.trim()}
      {...rest}
    >
      {icon}
      {children && <span>{children}</span>}
      {kbd && <kbd className="k-btn-kbd">{kbd}</kbd>}
    </button>
  );
});

export function Kbd({ children, small = false }: { children: React.ReactNode; small?: boolean }) {
  return <kbd className={small ? "k-keycap k-keycap-sm" : "k-keycap"}>{children}</kbd>;
}

/* ---------- Status Badge (non-pill, icon + word, semantic tone) ---------- */

export type BadgeStatus =
  | "correct"
  | "incorrect"
  | "partial"
  | "flagged"
  | "unanswered"
  | "due"
  | "new"
  | "learning"
  | "mastered"
  | "noai"
  | "info";

const BADGE_META: Record<BadgeStatus, { label: string; tone: string; Icon: React.FC<{ size?: number }> }> = {
  correct: { label: "Correct", tone: "emerald", Icon: CheckCircleIcon },
  incorrect: { label: "Incorrect", tone: "rose", Icon: XCircleIcon },
  partial: { label: "Partial", tone: "amber", Icon: AlertCircleIcon },
  flagged: { label: "Flagged", tone: "amber", Icon: FlagIcon },
  unanswered: { label: "Unanswered", tone: "stone", Icon: MinusCircleIcon },
  due: { label: "Due", tone: "cobalt", Icon: ClockIcon },
  new: { label: "New", tone: "stone", Icon: PlusIcon },
  learning: { label: "Learning", tone: "cobalt", Icon: ProgressCircleIcon },
  mastered: { label: "Mastered", tone: "emerald", Icon: CheckCircleIcon },
  noai: { label: "No-AI", tone: "emerald", Icon: ShieldCheckIcon },
  info: { label: "Info", tone: "stone", Icon: AlertCircleIcon },
};

export function StatusBadge({
  status,
  label,
  title,
}: {
  status: BadgeStatus;
  label?: string;
  title?: string;
}) {
  const b = BADGE_META[status];
  const badge = (
    <span className={`k-status-badge k-tone-${b.tone}`} tabIndex={title ? 0 : undefined}>
      <b.Icon size={13} />
      <span>{label ?? b.label}</span>
    </span>
  );
  // The hint is extra context, so the badge takes focus only when it has one to show.
  return title ? <Tooltip content={title}>{badge}</Tooltip> : badge;
}

/* ---------- Segmented Control ---------- */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: React.ReactNode }>;
  onChange: (v: T) => void;
  label: string;
  size?: "sm" | "md";
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (i + (e.key === "ArrowRight" ? 1 : -1) + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div className={`k-segmented k-segmented-${size}`} role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          className={`k-seg-btn ${value === o.value ? "is-on" : ""}`}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/* ---------- Switch ---------- */

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`k-switch ${checked ? "is-on" : ""}`}
      onClick={(e) => {
        // Rows that wrap a switch also toggle on click; don't let one press count twice.
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="k-switch-knob" />
    </button>
  );
}

/* ---------- Readiness Score Ring (270-degree arc with pass tick & band) ---------- */

export function ScoreRing({
  score,
  low,
  high,
  min = 100,
  max = 900,
  pass = 750,
  size = 216,
  caption = "est.",
}: {
  score: number;
  low?: number;
  high?: number;
  min?: number;
  max?: number;
  pass?: number;
  size?: number;
  caption?: string;
}) {
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const id = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(id);
  }, [score]);

  const r = 96;
  const C = 2 * Math.PI * r;
  const sweep = 0.75;
  const frac = (v: number) => Math.max(0, Math.min(1, (v - min) / Math.max(1, max - min)));
  const arc = C * sweep;
  const passAngle = 135 + 270 * frac(pass);
  const rad = (passAngle * Math.PI) / 180;
  const tick = (len: number) => ({ x: 120 + Math.cos(rad) * len, y: 120 + Math.sin(rad) * len });
  const p1 = tick(r - 13);
  const p2 = tick(r + 13);
  const lbl = tick(r + 26);
  const above = score >= pass;
  const hasBand = low !== undefined && high !== undefined;
  const displayArc = entered ? arc * frac(score) : 0;

  return (
    <div className="k-score-ring" style={{ width: size, height: size }}>
      <svg
        viewBox="-20 -20 280 280"
        width={size}
        height={size}
        role="img"
        aria-label={`Score ${score} out of ${max}, passing ${pass}`}
      >
        <g transform="rotate(135 120 120)">
          <circle
            cx="120"
            cy="120"
            r={r}
            fill="none"
            stroke="var(--heat-0)"
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={`${arc} ${C}`}
          />
          {hasBand && (
            <circle
              cx="120"
              cy="120"
              r={r}
              fill="none"
              stroke="var(--accent-cobalt-border)"
              strokeWidth="14"
              strokeDasharray={`${arc * Math.max(0, frac(high) - frac(low))} ${C}`}
              strokeDashoffset={-arc * frac(low)}
              className="k-ring-band"
            />
          )}
          <circle
            cx="120"
            cy="120"
            r={r}
            fill="none"
            stroke={above ? "var(--accent-cobalt)" : "var(--sem-amber-fill)"}
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={`${displayArc} ${C}`}
            className="k-ring-value"
          />
        </g>
        <line
          x1={p1.x}
          y1={p1.y}
          x2={p2.x}
          y2={p2.y}
          stroke="var(--ink-primary)"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <text x={lbl.x} y={lbl.y} className="k-ring-pass-label" textAnchor="middle" dominantBaseline="middle">
          {pass}
        </text>
      </svg>
      <div className="k-score-ring-center">
        <span className="k-score-ring-value tabular">
          <ScoreCountUp value={score} from={min} durationMs={650} />
        </span>
        <span className="k-score-ring-caption">
          {hasBand ? (
            <>
              {caption} <span className="tabular">{low}–{high}</span>
            </>
          ) : (
            <span className="tabular">/ {max}</span>
          )}
        </span>
        <span className={`k-score-ring-pass ${above ? "is-above" : "is-below"}`}>
          {above ? `${score - pass} over pass` : `${pass - score} to pass`}
        </span>
      </div>
    </div>
  );
}

/* ---------- Mastery Ring ---------- */

export function MasteryRing({
  value,
  size = 44,
  stroke = 4.5,
  label = true,
  tone = "cobalt",
}: {
  value: number;
  size?: number;
  stroke?: number;
  label?: boolean;
  tone?: "cobalt" | "emerald" | "amber" | "rose";
}) {
  const clamped = Math.max(0, Math.min(1, value));
  const r = (size - stroke) / 2;
  const C = 2 * Math.PI * r;
  const color = {
    cobalt: "var(--accent-cobalt)",
    emerald: "var(--sem-emerald-fill)",
    amber: "var(--sem-amber-fill)",
    rose: "var(--sem-rose-fill)",
  }[tone];
  return (
    <span className="k-mastery-ring" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`Mastery ${Math.round(clamped * 100)} percent`}
      >
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--heat-0)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeOpacity={clamped > 0 ? 1 : 0}
          strokeDasharray={`${C * clamped} ${C}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className="k-ring-value"
        />
      </svg>
      {label && <span className="k-mastery-ring-label tabular">{Math.round(clamped * 100)}</span>}
    </span>
  );
}

/* ---------- Segmented Mastery Bar Strip ---------- */

export function BarStrip({
  value,
  segments = 24,
  tone = "cobalt",
  marker,
}: {
  value: number;
  segments?: number;
  tone?: "cobalt" | "emerald" | "amber" | "rose" | "ink";
  marker?: number;
}) {
  const clamped = Math.max(0, Math.min(1, value));
  const filled = Math.round(clamped * segments);
  const markAt = marker !== undefined ? Math.round(marker * segments) : -1;
  return (
    <span className={`k-bar-strip k-strip-${tone}`} aria-hidden="true">
      {Array.from({ length: segments }, (_, i) => (
        <span
          key={i}
          className={`k-bar-seg ${i < filled ? "is-on" : ""} ${i === markAt ? "is-mark" : ""}`}
          style={{ ["--seg-i" as string]: i }}
        />
      ))}
    </span>
  );
}
