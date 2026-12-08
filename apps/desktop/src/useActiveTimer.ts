import { useCallback, useEffect, useRef } from "react";

export interface ActiveTimer {
  /** Returns active focused elapsed time in milliseconds since the last reset. */
  getElapsedMs: () => number;
  /** Resets the elapsed timer to zero (and starts immediately if the window is active). */
  reset: () => void;
}

function isDocumentActive(): boolean {
  if (typeof document === "undefined") return true;
  if (document.hidden) return false;
  return typeof document.hasFocus === "function" ? document.hasFocus() : true;
}

/**
 * Tracks active focused time on a question, pausing automatically whenever the
 * document becomes hidden or the window loses focus so AFK breaks do not skew
 * fluency telemetry or FSRS rating calculations.
 */
export function useActiveTimer(resetKey?: string | number | null): ActiveTimer {
  const accumulatedRef = useRef(0);
  const startedAtRef = useRef<number | null>(isDocumentActive() ? Date.now() : null);

  const pause = useCallback(() => {
    if (startedAtRef.current !== null) {
      accumulatedRef.current += Math.max(0, Date.now() - startedAtRef.current);
      startedAtRef.current = null;
    }
  }, []);

  const resumeIfActive = useCallback(() => {
    if (!isDocumentActive()) return;
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
  }, []);

  const resumeOnFocus = useCallback(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (startedAtRef.current === null) {
      startedAtRef.current = Date.now();
    }
  }, []);

  const reset = useCallback(() => {
    accumulatedRef.current = 0;
    startedAtRef.current = isDocumentActive() ? Date.now() : null;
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
      else resumeIfActive();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", pause);
    window.addEventListener("focus", resumeOnFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", pause);
      window.removeEventListener("focus", resumeOnFocus);
    };
  }, [pause, resumeIfActive, resumeOnFocus]);

  return { getElapsedMs, reset };
}
