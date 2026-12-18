import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { parseUserError } from "./errorFormat.ts";
import { AlertCircleIcon, CheckCircleIcon, CloseIcon } from "./Icons.tsx";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastInput {
  /** Optional dedupe key so repeated failures update the existing toast instead of stacking. */
  id?: string;
  title: string;
  hint?: string;
  tone?: "error" | "warning" | "info" | "success";
  rawDetails?: string;
  actions?: ToastAction[];
  /** Auto-dismiss timeout in ms. Omit or set 0 to keep open until dismissed. */
  autoDismissMs?: number;
}

export interface ToastItem extends ToastInput {
  id: string;
  tone: "error" | "warning" | "info" | "success";
  createdAt: number;
}

export interface ToastContextValue {
  pushToast: (toast: ToastInput) => string;
  pushError: (
    raw: unknown,
    options?: {
      id?: string;
      action?: string;
      providerName?: string;
      actions?: ToastAction[];
    },
  ) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

const NOOP_TOAST: ToastContextValue = {
  pushToast: () => "",
  pushError: () => "",
  dismissToast: () => {},
  clearToasts: () => {},
};

const ToastContext = createContext<ToastContextValue>(NOOP_TOAST);

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

const MAX_VISIBLE_TOASTS = 3;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const seqRef = useRef(0);
  const timersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearToasts = useCallback(() => {
    for (const timer of timersRef.current.values()) {
      window.clearTimeout(timer);
    }
    timersRef.current.clear();
    setToasts([]);
  }, []);

  const pushToast = useCallback(
    (input: ToastInput): string => {
      const id = input.id ?? `toast-${++seqRef.current}`;
      const tone = input.tone ?? "info";
      const nextItem: ToastItem = {
        ...input,
        id,
        tone,
        createdAt: Date.now(),
      };

      setToasts((prev) => {
        const filtered = prev.filter((t) => t.id !== id);
        return [...filtered, nextItem].slice(-MAX_VISIBLE_TOASTS);
      });

      const prevTimer = timersRef.current.get(id);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        timersRef.current.delete(id);
      }

      const defaultMs = tone === "success" || tone === "info" ? 4_500 : 0;
      const ms = input.autoDismissMs ?? defaultMs;
      if (ms > 0) {
        const timer = window.setTimeout(() => {
          timersRef.current.delete(id);
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, ms);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [],
  );

  const pushError = useCallback(
    (
      raw: unknown,
      options?: {
        id?: string;
        action?: string;
        providerName?: string;
        actions?: ToastAction[];
      },
    ): string => {
      const parsed = parseUserError(raw, {
        action: options?.action,
        providerName: options?.providerName,
      });
      return pushToast({
        id: options?.id ?? `err-${parsed.kind}-${parsed.title}`,
        title: parsed.title,
        hint: parsed.hint,
        tone: parsed.tone,
        rawDetails: parsed.rawDetails,
        actions: options?.actions,
      });
    },
    [pushToast],
  );

  useEffect(() => {
    if (toasts.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      const latest = toasts[toasts.length - 1];
      if (latest) dismissToast(latest.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toasts, dismissToast]);

  useEffect(() => clearToasts, [clearToasts]);

  const value = useMemo<ToastContextValue>(
    () => ({ pushToast, pushError, dismissToast, clearToasts }),
    [pushToast, pushError, dismissToast, clearToasts],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toasts.length > 0 && (
        <div className="k-toast-viewport" aria-label="Notifications">
          {toasts.map((toast) => (
            <ToastCard key={toast.id} toast={toast} onDismiss={() => dismissToast(toast.id)} />
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: () => void }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const handleCopy = async () => {
    if (!toast.rawDetails) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(toast.rawDetails);
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 1_800);
    } catch {
      setCopyState("failed");
      window.setTimeout(() => setCopyState("idle"), 2_000);
    }
  };

  return (
    <div
      className={`k-toast k-toast-${toast.tone}`}
      role={toast.tone === "error" ? "alert" : "status"}
      aria-live={toast.tone === "error" ? "assertive" : "polite"}
    >
      <div className="k-toast-head">
        <span className="k-toast-icon" aria-hidden="true">
          {toast.tone === "success" ? <CheckCircleIcon size={16} /> : <AlertCircleIcon size={16} />}
        </span>
        <div className="k-toast-copy">
          <p className="k-toast-title">{toast.title}</p>
          {toast.hint && <p className="k-toast-hint">{toast.hint}</p>}
        </div>
        <button
          type="button"
          className="k-toast-close"
          aria-label="Dismiss notification"
          onClick={onDismiss}
        >
          <CloseIcon size={14} />
        </button>
      </div>

      {(toast.rawDetails || (toast.actions && toast.actions.length > 0)) && (
        <div className="k-toast-foot">
          {toast.rawDetails ? (
            <button
              type="button"
              className="k-toast-details-btn"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((o) => !o)}
            >
              {detailsOpen ? "Hide details" : "Details"}
            </button>
          ) : (
            <span />
          )}

          {toast.actions && toast.actions.length > 0 && (
            <div className="k-toast-actions">
              {toast.actions.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  className="k-toast-action-btn"
                  onClick={() => {
                    onDismiss();
                    act.onClick();
                  }}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {detailsOpen && toast.rawDetails && (
        <div className="k-toast-raw-wrap">
          <pre className="k-toast-raw">{toast.rawDetails}</pre>
          <button type="button" className="k-toast-copy-btn" onClick={() => void handleCopy()}>
            {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy error"}
          </button>
        </div>
      )}
    </div>
  );
}
