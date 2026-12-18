import React, { useEffect, useMemo, useState } from "react";
import { FlameIcon } from "./Icons.tsx";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const PALETTES = {
  mixed: ["#0f9d68", "#7c3aed", "#d97706", "#b06ef6", "var(--ink-primary)"],
  emerald: ["#0f9d68", "#0b7a50", "#34d399", "#7c3aed", "#d97706"],
  cobalt: ["#7c3aed", "#6d28d9", "#b06ef6", "#0f9d68", "#d97706"],
  amber: ["#d97706", "#f59e0b", "#0f9d68", "#7c3aed", "var(--ink-primary)"],
} as const;

export type CelebrationTone = keyof typeof PALETTES;

interface ParticleSpec {
  id: number;
  dx: number;
  dy: number;
  rot: number;
  delay: number;
  w: number;
  h: number;
  round: boolean;
  color: string;
}

/**
 * Lightweight, compositor-only geometric studio confetti burst.
 * Mounts inside any `position: relative` surface (or centered over a completion sheet)
 * and automatically unmounts particles once the burst finishes.
 */
export function CelebrationBurst({
  active,
  triggerKey,
  tone = "mixed",
  count = 26,
  spread = 1,
}: {
  active: boolean;
  triggerKey?: string | number;
  tone?: CelebrationTone;
  count?: number;
  spread?: number;
}) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!active || prefersReducedMotion()) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const id = window.setTimeout(() => setVisible(false), 1450);
    return () => window.clearTimeout(id);
  }, [active, triggerKey]);

  const particles = useMemo<ParticleSpec[]>(() => {
    const colors = PALETTES[tone];
    const seedOffset = typeof triggerKey === "number" ? triggerKey : String(triggerKey ?? "0").length * 13;
    return Array.from({ length: count }, (_, i) => {
      // Deterministic golden-angle spread so bursts look organic without Math.random flicker.
      const frac = (i + 0.5) / count;
      const angle = -Math.PI + frac * Math.PI * 1.15 - 0.075 * Math.PI + (((i * 37 + seedOffset) % 11) - 5) * 0.04;
      const dist = (78 + ((i * 53 + seedOffset) % 96)) * spread;
      const dx = Math.cos(angle) * dist;
      const dy = Math.sin(angle) * dist - 22;
      const rot = (((i * 71 + seedOffset) % 10) - 5) * 65;
      const delay = (i % 6) * 24;
      const round = i % 3 === 0;
      const w = round ? 6 + (i % 3) : 6 + (i % 4);
      const h = round ? w : 10 + (i % 5);
      return {
        id: i,
        dx: Math.round(dx),
        dy: Math.round(dy),
        rot,
        delay,
        w,
        h,
        round,
        color: colors[(i + seedOffset) % colors.length]!,
      };
    });
  }, [count, spread, tone, triggerKey]);

  if (!visible) return null;

  return (
    <div className="k-burst" aria-hidden="true">
      {particles.map((p) => (
        <span
          key={`${triggerKey ?? "b"}-${p.id}`}
          className={`k-burst-piece ${p.round ? "is-dot" : ""}`}
          style={
            {
              width: p.w,
              height: p.h,
              backgroundColor: p.color,
              "--dx": `${p.dx}px`,
              "--dy": `${p.dy}px`,
              "--rot": `${p.rot}deg`,
              "--delay": `${p.delay}ms`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

/**
 * Tactile streak indicator that springs on every increment, shifts tone at
 * milestones, and brings in a subtle flame pulse once a learner is on fire (5+).
 */
export function StreakPill({
  streak,
  label = "in a row",
}: {
  streak: number;
  label?: string;
}) {
  const visible = streak >= 2;
  const isHot = streak >= 5;
  const tier = streak >= 10 ? "is-blazing" : isHot ? "is-hot" : streak >= 3 ? "is-warm" : "is-active";
  const statusTag = streak >= 10 ? "Unstoppable" : isHot ? "On fire" : null;
  const titleText = statusTag ? `${streak} correct ${label} (${statusTag.toLowerCase()})` : `${streak} correct ${label}`;
  return (
    <span className="k-streak-host" aria-live="polite" aria-atomic="true">
      {visible && (
        <span key={streak} className={`k-streak-pill ${tier}`} title={titleText}>
          <FlameIcon size={13} className="k-streak-flame" />
          <span className="k-streak-count tabular">
            <strong>{streak}</strong> {label}
          </span>
          {statusTag && <span className="k-streak-tag">{statusTag}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * Smooth cubic-out numeric count-up for completion scores and stats.
 */
export function ScoreCountUp({
  value,
  from = 0,
  durationMs = 620,
  suffix = "",
}: {
  value: number;
  from?: number;
  durationMs?: number;
  suffix?: string;
}) {
  const [display, setDisplay] = useState(() => (prefersReducedMotion() ? value : from));

  useEffect(() => {
    if (prefersReducedMotion() || durationMs <= 0) {
      setDisplay(value);
      return;
    }
    const startVal = from;
    const delta = value - startVal;
    if (delta === 0) {
      setDisplay(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(startVal + delta * eased));
      if (t < 1) raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [value, from, durationMs]);

  return (
    <>
      <span aria-hidden="true">
        {display}
        {suffix}
      </span>
      <span className="k-sr">
        {value}
        {suffix}
      </span>
    </>
  );
}
