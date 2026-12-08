import { useCallback, useEffect, useRef } from "react";

export interface ActiveTimer {
  /** Returns active focused elapsed time in milliseconds since the last reset. */
  getElapsedMs: () => number;
  /** Resets the elapsed timer to zero (and starts immediately if the window is active). */
  reset: () => void;
}

/**
 * Tracks active focused time on a question, pausing automatically whenever the
 * document becomes hidden or the window loses focus so AFK breaks do not skew
 * fluency telemetry or FSRS rating calculations.
 */
export function useActiveTimer(resetKey?: string | number | null): ActiveTimer {
  const accumulatedRef = useRef(0);
  const startedAtRef = useRef<number | null>(Date.now());

  const pause = useCallback(() => {
    if (startedAtRef.current !== null) {
      accumulatedRef.current += Math.max(0, Date.now() - startedAtRef.current);
      startedAtRef.current = null;
    }
  }, []);

  const resume = useCallback(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
  }, []);

  const reset = useCallback(() => {
    accumulatedRef.current = 0;
    const hidden = typeof document !== "undefined" && document.hidden;
    startedAtRef.current = hidden ? null : Date.now();
  }, []);

  const getElapsedMs = useCallback(() => {
    const running = startedAtRef.current !== null ? Math.max(0, Date.now() - startedAtRef.current) : 0;
    return accumulatedRef.current + running;
  }, []);

  useEffect(() => {
    reset();
  }, [resetKey, reset]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const onVisibility = () => {
      if (document.hidden) pause();
      else resume();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", pause);
    window.addEventListener("focus", resume);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", pause);
      window.removeEventListener("focus", resume);
    };
  }, [pause, resume]);

  return { getElapsedMs, reset };
}
