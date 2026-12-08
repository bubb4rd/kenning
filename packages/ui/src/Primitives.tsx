import React, { useEffect, useRef, useState } from "react";
import { ScoreCountUp } from "./Celebration.tsx";
import {
  AlertCircleIcon,
  AnkiEmblem,
  APlusEmblem,
  CheckCircleIcon,
  ClockIcon,
  FileEmblem,
  FlagIcon,
  KenningEmblem,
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

export type EmblemKind = "kenning" | "file" | "secplus" | "aplus" | "netplus" | "notebook" | "pdf" | "anki";

const EMBLEMS: Record<EmblemKind, React.FC<{ size?: number }>> = {
  kenning: KenningEmblem,
  file: FileEmblem,
  secplus: SecPlusEmblem,
  aplus: APlusEmblem,
  netplus: NetPlusEmblem,
  notebook: NotebookEmblem,
  pdf: PdfEmblem,
  anki: AnkiEmblem,
};

export const OFFICIAL_PACK_IDS: ReadonlySet<string> = new Set([
  "secplus-sy0-701",
  "aplus-1201-1202",
  "netplus-n10-009",
]);

export interface PackEmblemOptions {
  /** Explicit official/Kenning flag (overrides ID/vendor checks when provided). */
  official?: boolean;
  /** IDs of official/bundled packs shipped with Kenning. */
  officialPackIds?: ReadonlySet<string> | readonly string[];
  /** Pack certification vendor (e.g. "Kenning" for official Kenning packs). */
  vendor?: string;
}

export function isOfficialPack(packId: string, opts?: PackEmblemOptions): boolean {
  if (opts?.official !== undefined) return opts.official;
  if (opts?.vendor?.trim().toLowerCase() === "kenning") return true;
  if (opts?.officialPackIds) {
    return "has" in opts.officialPackIds
      ? opts.officialPackIds.has(packId)
      : opts.officialPackIds.includes(packId);
  }
  return OFFICIAL_PACK_IDS.has(packId);
}

export function emblemForPack(packId: string, titleOrOpts?: string | PackEmblemOptions): EmblemKind {
  const opts = typeof titleOrOpts === "string" || titleOrOpts === undefined ? undefined : titleOrOpts;
  return isOfficialPack(packId, opts) ? "kenning" : "file";
}

export function Emblem({ kind, size = "md" }: { kind: EmblemKind; size?: "sm" | "md" | "lg" }) {
  const Icon = EMBLEMS[kind];
  const px =
    kind === "kenning"
      ? size === "lg"
        ? 28
        : size === "sm"
          ? 18
          : 22
      : size === "lg"
        ? 20
        : size === "sm"
          ? 14
          : 17;
  return (
    <span className={`k-emblem k-emblem-${size}`} data-emblem={kind}>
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
      {kbd && (
        <kbd className="k-btn-kbd" aria-hidden="true">
          {kbd}
        </kbd>
      )}
    </button>
  );
});

export function Kbd({
  children,
  small = false,
  decorative = false,
}: {
  children: React.ReactNode;
  small?: boolean;
  decorative?: boolean;
}) {
  return (
    <kbd className={small ? "k-keycap k-keycap-sm" : "k-keycap"} aria-hidden={decorative || undefined}>
      {children}
    </kbd>
  );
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
    <span className={`k-status-badge k-tone-${b.tone}`}>
      <b.Icon size={13} />
      <span>{label ?? b.label}</span>
    </span>
  );
  // Keep static status badges out of the keyboard Tab order; hover tooltip still provides extra context.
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
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKey = (e: React.KeyboardEvent, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (i + 1) % options.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (i - 1 + options.length) % options.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = options.length - 1;
    if (next < 0) return;
    e.preventDefault();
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
          tabIndex={i === activeIdx ? 0 : -1}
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
  id,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabelledBy ? undefined : label}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      disabled={disabled}
      className={`k-switch ${checked ? "is-on" : ""}`}
      onClick={(e) => {
        // Rows that wrap a switch also toggle on click; don't let one press count twice.
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="k-switch-knob" aria-hidden="true" />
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
  const deltaText = above ? `${score - pass} over passing score ${pass}` : `${pass - score} below passing score ${pass}`;
  const ariaLabel = hasBand
    ? `Estimated score ${score} out of ${max}, range ${low} to ${high}, ${deltaText}`
    : `Score ${score} out of ${max}, ${deltaText}`;

  return (
    <div className="k-score-ring" style={{ width: size, height: size }} role="img" aria-label={ariaLabel}>
      <svg viewBox="-20 -20 280 280" width={size} height={size} aria-hidden="true">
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
              stroke="var(--accent-cobalt-band)"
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
      <div className="k-score-ring-center" aria-hidden="true">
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
  ariaLabel,
}: {
  value: number;
  size?: number;
  stroke?: number;
  label?: boolean;
  tone?: "cobalt" | "emerald" | "amber" | "rose";
  ariaLabel?: string;
}) {
  const clamped = Math.max(0, Math.min(1, value));
  const pct = Math.round(clamped * 100);
  const r = (size - stroke) / 2;
  const C = 2 * Math.PI * r;
  const color = {
    cobalt: "var(--accent-cobalt)",
    emerald: "var(--sem-emerald-fill)",
    amber: "var(--sem-amber-fill)",
    rose: "var(--sem-rose-fill)",
  }[tone];
  return (
    <span
      className="k-mastery-ring"
      style={{ width: size, height: size }}
      role="img"
      aria-label={ariaLabel ?? `Mastery ${pct} percent`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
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
      {label && (
        <span className="k-mastery-ring-label tabular" aria-hidden="true">
          {pct}
        </span>
      )}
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
