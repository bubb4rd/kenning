import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Item } from "@kenning/core";
import { SparkleIcon } from "./Icons.tsx";
import { Kbd } from "./Primitives.tsx";

const CHOICE_TYPES = new Set<Item["type"]>(["mcq.single", "mcq.multi", "tf"]);

const CHOICE_STEPS = [
  "Reading the core concept…",
  "Drafting a fresh scenario…",
  "Rewriting the question stem…",
  "Crafting new answer choices…",
  "Checking answer accuracy…",
] as const;

const GENERAL_STEPS = [
  "Reading the core concept…",
  "Drafting a fresh scenario…",
  "Rewriting the prompt…",
  "Refreshing the solution check…",
  "Polishing your new question…",
] as const;

/** Duration of one right→left fluid pulse. */
const SWEEP_MS = 500;
/** Number of right→left pulses per burst. */
const BURST_COUNT = 3;
/** Launch interval between consecutive pulses in a burst (lets each pulse land smoothly before the next blooms). */
const PULSE_STRIDE_MS = 410;
/** Total duration of one 3-pulse burst. */
const BURST_MS = (BURST_COUNT - 1) * PULSE_STRIDE_MS + SWEEP_MS;
/** Calm rest + subtle staggered bead microanimation between bursts. */
const REST_MS = 1040;
/** Full repeating burst + microanimation cycle. */
const CYCLE_MS = BURST_MS + REST_MS;
/** Cadence for cycling status labels so copy remains easy to read. */
const STEP_INTERVAL_MS = 2400;

const VIEW_W = 240;
const VIEW_H = 52;
const CY = VIEW_H / 2;
const DOT_X = [45, 75, 105, 135, 165, 195] as const;
const R_REST = 3.5;
const R_SLUG = 9.2;
const NECK_REACH = 8.8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Exact CSS cubic-bezier(x1, y1, x2, y2) solver (Newton-Raphson with bisection fallback). */
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const sampleDerivX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;

  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleX(t) - x;
      const d = sampleDerivX(t);
      if (Math.abs(err) < 1e-6 || Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    if (t < 0 || t > 1 || Math.abs(sampleX(t) - x) > 1e-5) {
      let lo = 0;
      let hi = 1;
      t = x;
      for (let i = 0; i < 12; i++) {
        const xm = sampleX(t);
        if (xm < x) lo = t;
        else hi = t;
        t = (lo + hi) * 0.5;
      }
    }
    return sampleY(t);
  };
}

/**
 * Premium asymmetric motion curves modeled after Apple iOS / Stripe / Emil Kowalski:
 * - Lead edge: crisp launch acceleration with a long, silky iOS-style deceleration tail.
 * - Trail edge: Emil Kowalski / Apple In-Out Quart `(0.77, 0, 0.175, 1)` — holds liquid tension
 *   briefly, whips through peak velocity, then snaps cleanly into the landing bead.
 * - Bloom / idle lift: Apple / Stripe Out-Quint `(0.22, 1, 0.36, 1)` for responsive weight.
 */
const easePulseLead = cubicBezier(0.55, 0.04, 0.16, 1);
const easePulseTrail = cubicBezier(0.77, 0, 0.175, 1);
const easeOutQuint = cubicBezier(0.22, 1, 0.36, 1);
const easeIOSFluid = cubicBezier(0.32, 0.72, 0, 1);

/**
 * Exact external tangent capsule connecting `(x1, r1)` and `(x2, r2)` (`x1 < x2`) along `y = CY`.
 * Produces a flat-sided sleek liquid pill when `r1 ≈ r2` and a seamless teardrop when radii differ.
 */
function capsuleBodyPath(x1: number, r1: number, x2: number, r2: number): string {
  const d = x2 - x1;
  if (d <= Math.abs(r1 - r2) + 0.15) return "";
  const theta = Math.acos(clamp((r1 - r2) / d, -1, 1));
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const p1x = x1 + r1 * cosT;
  const p1yTop = CY - r1 * sinT;
  const p1yBot = CY + r1 * sinT;
  const p2x = x2 + r2 * cosT;
  const p2yTop = CY - r2 * sinT;
  const p2yBot = CY + r2 * sinT;

  return (
    `M ${p1x.toFixed(2)} ${p1yTop.toFixed(2)} ` +
    `L ${p2x.toFixed(2)} ${p2yTop.toFixed(2)} ` +
    `L ${p2x.toFixed(2)} ${p2yBot.toFixed(2)} ` +
    `L ${p1x.toFixed(2)} ${p1yBot.toFixed(2)} Z`
  );
}

/**
 * Exact G¹-continuous analytical metaball tangent bridge between two circles aligned on `y = CY`
 * (`x1 < x2`). Smoothly reaches out a concave surface-tension neck and pinches cleanly to zero.
 */
function metaballBridgePath(
  x1: number,
  r1: number,
  x2: number,
  r2: number,
  maxGap: number,
): string {
  const d = x2 - x1;
  if (d <= Math.abs(r1 - r2) + 0.25) return "";
  const sumR = r1 + r2;
  if (d >= sumR + maxGap) return "";

  const spread = Math.acos(clamp((r1 - r2) / d, -1, 1));
  let u1 = 0;
  let u2 = 0;
  let v: number;

  if (d < sumR) {
    u1 = Math.acos(clamp((r1 * r1 + d * d - r2 * r2) / (2 * r1 * d), -1, 1));
    u2 = Math.acos(clamp((r2 * r2 + d * d - r1 * r1) / (2 * r2 * d), -1, 1));
    v = 0.56;
  } else {
    const gap = d - sumR;
    const proximity = smoothstep(1 - gap / maxGap);
    if (proximity <= 0.14) return "";
    v = 0.56 * Math.pow(proximity, 0.72);
  }

  const a1 = u1 + (spread - u1) * v;
  const a2 = u2 + (Math.PI - spread - u2) * v;

  const p1x = x1 + r1 * Math.cos(a1);
  const p1y = CY - r1 * Math.sin(a1);
  const p2x = x2 - r2 * Math.cos(a2);
  const p2y = CY - r2 * Math.sin(a2);

  if (p2x <= p1x + 0.1) return "";

  const chord = Math.hypot(p2x - p1x, p2y - p1y);
  const baseHandle = Math.min(chord * 0.44, sumR * 0.56);

  const cos1 = Math.cos(a1);
  const cos2 = Math.cos(a2);
  const h1 = cos1 > 1e-4 ? Math.min(baseHandle, (CY - 0.12 - p1y) / cos1) : baseHandle;
  const h2 = cos2 > 1e-4 ? Math.min(baseHandle, (CY - 0.12 - p2y) / cos2) : baseHandle;

  const cp1x = p1x + h1 * Math.sin(a1);
  const cp1y = p1y + h1 * cos1;
  const cp2x = p2x - h2 * Math.sin(a2);
  const cp2y = p2y + h2 * cos2;

  const p1yBot = 2 * CY - p1y;
  const p2yBot = 2 * CY - p2y;
  const cp1yBot = 2 * CY - cp1y;
  const cp2yBot = 2 * CY - cp2y;

  return (
    `M ${p1x.toFixed(2)} ${p1y.toFixed(2)} ` +
    `C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)} ${cp2x.toFixed(2)} ${cp2y.toFixed(2)} ${p2x.toFixed(2)} ${p2y.toFixed(2)} ` +
    `L ${p2x.toFixed(2)} ${p2yBot.toFixed(2)} ` +
    `C ${cp2x.toFixed(2)} ${cp2yBot.toFixed(2)} ${cp1x.toFixed(2)} ${cp1yBot.toFixed(2)} ${p1x.toFixed(2)} ${p1yBot.toFixed(2)} Z`
  );
}

interface ActiveSlug {
  leftX: number;
  leftR: number;
  rightX: number;
  rightR: number;
  env: number;
  body: string;
}

interface FluidFrame {
  dotR: number[];
  dotY: number[];
  slugs: [ActiveSlug, ActiveSlug];
  neckPaths: string[];
  gradOffset: number;
}

const EMPTY_SLUG: ActiveSlug = {
  leftX: DOT_X[5],
  leftR: 0,
  rightX: DOT_X[5],
  rightR: 0,
  env: 0,
  body: "",
};

function evaluatePulse(u: number): ActiveSlug {
  // Always sweeps right (DOT_X[5]) → left (DOT_X[0]) with asymmetric lead/trail easing.
  const travel = clamp((u - 0.04) / 0.86, 0, 1);
  const pLead = easePulseLead(travel);
  const pTrail = easePulseTrail(travel);

  const xLead = lerp(DOT_X[5], DOT_X[0], pLead);
  const xTrail = lerp(DOT_X[5], DOT_X[0], pTrail);

  // Crisp Out-Quint bloom on launch, soft iOS-style settle drain at landing.
  const riseEnv = easeOutQuint(clamp(u / 0.16, 0, 1));
  const fallEnv = 1 - easePulseTrail(clamp((u - 0.78) / 0.22, 0, 1));
  const env = Math.min(riseEnv, fallEnv);

  // Subtle volume-preserving squash-and-stretch: slightly slimmer at peak mid-flight stretch.
  const stretchRatio = clamp((xTrail - xLead) / 52, 0, 1);
  const rBase = (R_REST + (R_SLUG - R_REST) * env) * (1 - 0.055 * stretchRatio);
  const leftR = rBase;
  const rightR = rBase * (1 - 0.04 * stretchRatio);

  return {
    leftX: xLead,
    leftR,
    rightX: xTrail,
    rightR,
    env,
    body: capsuleBodyPath(xLead, leftR, xTrail, rightR),
  };
}

/**
 * Evaluate the right→left burst fluid metaball animation at normalized cycle phase `phase ∈ [0, 1)`.
 * - Burst (`0 .. BURST_MS`): 3 crisp right→left pulses with asymmetric Apple/Quart easing.
 * - Rest (`BURST_MS .. CYCLE_MS`): quiet settle with a subtle iOS-eased bead ripple before
 *   the next burst begins.
 */
export function computeFluidWaveFrame(phase: number): FluidFrame {
  const p = ((phase % 1) + 1) % 1;
  const tMs = p * CYCLE_MS;

  // Quiet rest & subtle microanimation phase between bursts.
  if (tMs >= BURST_MS) {
    const restT = tMs - BURST_MS;
    const microStart = 180;
    const microDur = 680;
    const dotDuration = 340;
    const dotStagger = (microDur - dotDuration) / (DOT_X.length - 1);

    const idleEnvelope = (local: number) =>
      local < 0.42
        ? easeOutQuint(local / 0.42)
        : 1 - easeIOSFluid((local - 0.42) / 0.58);

    const dotR = DOT_X.map((_, i) => {
      if (restT < microStart || restT > microStart + microDur) return R_REST;
      const local = clamp((restT - microStart - i * dotStagger) / dotDuration, 0, 1);
      return R_REST + 0.42 * idleEnvelope(local);
    });

    const dotY = DOT_X.map((_, i) => {
      if (restT < microStart || restT > microStart + microDur) return CY;
      const local = clamp((restT - microStart - i * dotStagger) / dotDuration, 0, 1);
      return CY - 1.5 * idleEnvelope(local);
    });

    const rippleProgress = clamp((restT - microStart) / microDur, 0, 1);
    const gradOffset =
      restT >= microStart && restT <= microStart + microDur
        ? lerp(-14, 14, easePulseTrail(rippleProgress))
        : 0;

    return {
      dotR,
      dotY,
      slugs: [EMPTY_SLUG, EMPTY_SLUG],
      neckPaths: DOT_X.map(() => ""),
      gradOffset,
    };
  }

  // Burst phase: evaluate up to 2 overlapping right→left pulses.
  const active: ActiveSlug[] = [];
  for (let k = 0; k < BURST_COUNT; k++) {
    const localMs = tMs - k * PULSE_STRIDE_MS;
    if (localMs >= 0 && localMs < SWEEP_MS) {
      active.push(evaluatePulse(localMs / SWEEP_MS));
    }
  }

  const slug0 = active[0] ?? EMPTY_SLUG;
  const slug1 = active[1] ?? EMPTY_SLUG;

  const dotR = DOT_X.map((x) => {
    let maxSwell = 0;
    for (const s of active) {
      const dist = x < s.leftX ? s.leftX - x : x > s.rightX ? x - s.rightX : 0;
      const swell = dist < 21 ? smoothstep(1 - dist / 21) * 1.75 * s.env : 0;
      if (swell > maxSwell) maxSwell = swell;
    }
    return R_REST + maxSwell;
  });

  const dotY = DOT_X.map(() => CY);

  const neckPaths = DOT_X.map((x, i) => {
    const r = dotR[i]!;
    for (const s of active) {
      if (s.env <= 0.15) continue;
      if (x < s.leftX - 0.5) {
        const d = metaballBridgePath(x, r, s.leftX, s.leftR, NECK_REACH * s.env);
        if (d) return d;
      } else if (x > s.rightX + 0.5) {
        const d = metaballBridgePath(s.rightX, s.rightR, x, r, NECK_REACH * s.env);
        if (d) return d;
      }
    }
    return "";
  });

  const leadSlug = active[active.length - 1] ?? slug0;
  const xMid = (leadSlug.leftX + leadSlug.rightX) * 0.5;
  const gradOffset = active.length > 0 ? (xMid - VIEW_W / 2) * 0.36 : 0;

  return {
    dotR,
    dotY,
    slugs: [slug0, slug1],
    neckPaths,
    gradOffset,
  };
}

function FluidWaveLoader({ staticPhase }: { staticPhase?: number }) {
  const gradId = useId();
  const gradRef = useRef<SVGLinearGradientElement>(null);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const slugLeftRefs = useRef<(SVGCircleElement | null)[]>([]);
  const slugRightRefs = useRef<(SVGCircleElement | null)[]>([]);
  const slugBodyRefs = useRef<(SVGPathElement | null)[]>([]);
  const neckRefs = useRef<(SVGPathElement | null)[]>([]);

  // Initial static frame for reduced-motion, SSR/jsdom, or explicit deterministic phase.
  const initialPhase = staticPhase ?? 0.1;
  const initialFrame = computeFluidWaveFrame(initialPhase);

  useEffect(() => {
    if (staticPhase !== undefined) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    let rafId = 0;
    const startTime = performance.now() - 80;

    const applyFrame = (frame: FluidFrame) => {
      for (let i = 0; i < DOT_X.length; i++) {
        const el = dotRefs.current[i];
        if (el) {
          el.setAttribute("cy", frame.dotY[i]!.toFixed(2));
          el.setAttribute("r", frame.dotR[i]!.toFixed(2));
        }
      }
      for (let s = 0; s < 2; s++) {
        const slug = frame.slugs[s]!;
        const leftEl = slugLeftRefs.current[s];
        const rightEl = slugRightRefs.current[s];
        const bodyEl = slugBodyRefs.current[s];
        if (leftEl) {
          leftEl.setAttribute("cx", slug.leftX.toFixed(2));
          leftEl.setAttribute("r", slug.leftR.toFixed(2));
        }
        if (rightEl) {
          rightEl.setAttribute("cx", slug.rightX.toFixed(2));
          rightEl.setAttribute("r", slug.rightR.toFixed(2));
        }
        if (bodyEl) {
          bodyEl.setAttribute("d", slug.body);
        }
      }
      for (let i = 0; i < DOT_X.length; i++) {
        const el = neckRefs.current[i];
        if (el) el.setAttribute("d", frame.neckPaths[i]!);
      }
      if (gradRef.current) {
        gradRef.current.setAttribute("x1", (34 + frame.gradOffset).toFixed(1));
        gradRef.current.setAttribute("x2", (206 + frame.gradOffset).toFixed(1));
      }
    };

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const phase = (elapsed % CYCLE_MS) / CYCLE_MS;
      applyFrame(computeFluidWaveFrame(phase));
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [staticPhase]);

  return (
    <div className="k-rephrase-wave-wrap" aria-hidden="true">
      <div className="k-rephrase-wave-glow" />
      <svg
        className="k-rephrase-wave"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        fill="none"
        role="presentation"
      >
        <defs>
          <linearGradient
            ref={gradRef}
            id={gradId}
            gradientUnits="userSpaceOnUse"
            x1={34 + initialFrame.gradOffset}
            y1={CY - 11}
            x2={206 + initialFrame.gradOffset}
            y2={CY + 11}
          >
            <stop offset="0%" stopColor="#5B21B6" />
            <stop offset="38%" stopColor="#7C3AED" />
            <stop offset="72%" stopColor="#9333EA" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
        </defs>
        <g fill={`url(#${gradId})`}>
          {DOT_X.map((x, idx) => (
            <circle
              key={x}
              ref={(node) => {
                dotRefs.current[idx] = node;
              }}
              cx={x}
              cy={initialFrame.dotY[idx]!.toFixed(2)}
              r={initialFrame.dotR[idx]!.toFixed(2)}
            />
          ))}
          {[0, 1].map((s) => (
            <g key={`slug-${s}`}>
              <circle
                ref={(node) => {
                  slugLeftRefs.current[s] = node;
                }}
                cx={initialFrame.slugs[s]!.leftX.toFixed(2)}
                cy={CY}
                r={initialFrame.slugs[s]!.leftR.toFixed(2)}
              />
              <circle
                ref={(node) => {
                  slugRightRefs.current[s] = node;
                }}
                cx={initialFrame.slugs[s]!.rightX.toFixed(2)}
                cy={CY}
                r={initialFrame.slugs[s]!.rightR.toFixed(2)}
              />
              <path
                ref={(node) => {
                  slugBodyRefs.current[s] = node;
                }}
                d={initialFrame.slugs[s]!.body}
              />
            </g>
          ))}
          {DOT_X.map((x, idx) => (
            <path
              key={`neck-${x}`}
              ref={(node) => {
                neckRefs.current[idx] = node;
              }}
              d={initialFrame.neckPaths[idx]}
            />
          ))}
        </g>
      </svg>
    </div>
  );
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem}s`;
}

export interface RephraseStageProps {
  item: Item;
  /** Human-readable model title (e.g. "Gemini 4 Neon (High)"). */
  modelLabel?: string;
  /** Raw model version / identifier slug (shown in tooltip when distinct). */
  modelId?: string;
  /** Short provider label (shown in tooltip when distinct). */
  providerLabel?: string;
  /** Short provider route label (optional metadata). */
  providerKind?: string;
  /** Official model/provider brand mark; falls back to a sparkle glyph. */
  modelIcon?: ReactNode;
  /** Abort the in-flight rephrase and return to the graded question. */
  onCancel?: () => void;
}

/**
 * Open, cardless question-area loading stage shown inside ItemView while AI rewrites a missed
 * question. Centers a bidirectional liquid metaball wave above cycling status copy and a clean
 * brand icon + model title + elapsed timer lockup.
 */
export function RephraseStage({
  item,
  modelLabel,
  modelId,
  providerLabel,
  modelIcon,
  onCancel,
}: RephraseStageProps) {
  const isChoiceItem = CHOICE_TYPES.has(item.type);
  const steps = isChoiceItem ? CHOICE_STEPS : GENERAL_STEPS;
  const [stepIdx, setStepIdx] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    setStepIdx(0);
    setElapsed(0);
    const stepTimer = window.setInterval(() => {
      setStepIdx((i) => (i + 1) % steps.length);
    }, STEP_INTERVAL_MS);
    const secTimer = window.setInterval(() => {
      setElapsed((s) => s + 1);
    }, 1000);
    return () => {
      window.clearInterval(stepTimer);
      window.clearInterval(secTimer);
    };
  }, [item.id, steps.length]);

  useEffect(() => {
    if (!onCancel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      e.preventDefault();
      onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const resolvedModel = modelLabel?.trim() || providerLabel?.trim() || "AI Assistant";
  const currentStep = steps[stepIdx] ?? steps[0];

  const tooltipParts = [resolvedModel];
  if (providerLabel?.trim() && !resolvedModel.toLowerCase().includes(providerLabel.trim().toLowerCase())) {
    tooltipParts.push(providerLabel.trim());
  }
  if (modelId?.trim() && modelId.trim().toLowerCase() !== resolvedModel.toLowerCase()) {
    tooltipParts.push(modelId.trim());
  }

  return (
    <div className="k-rephrase-stage">
      {/* One stable announcement; the cycling copy below is visual only so it isn't re-read every few seconds. */}
      <p className="k-sr" role="status">
        Writing a fresh version of this question with {resolvedModel}.
      </p>
      <FluidWaveLoader />

      <div className="k-rephrase-status-wrap" aria-hidden="true">
        <p key={stepIdx} className="k-rephrase-status">
          {currentStep}
        </p>
      </div>

      <div className="k-rephrase-model-row" title={tooltipParts.join(" · ")}>
        <span className="k-rephrase-brand-mark" aria-hidden="true">
          {modelIcon ?? <SparkleIcon size={17} />}
        </span>
        <span className="k-rephrase-model-name">{resolvedModel}</span>
        {elapsed >= 1 && (
          <span className="k-rephrase-elapsed tabular" aria-hidden="true">
            {formatElapsed(elapsed)}
          </span>
        )}
      </div>

      {onCancel && (
        <button type="button" className="k-rephrase-cancel-link" onClick={onCancel}>
          <span>Cancel</span>
          {/* tells-ok: fake-shortcut Esc cancels the in-flight rephrase via the keydown listener above */}
          <Kbd small decorative>
            Esc
          </Kbd>
        </button>
      )}
    </div>
  );
}
