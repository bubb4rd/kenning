import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { FloatingLayer, useFloatingPosition } from "./Floating.tsx";

/* ---------- Tooltip (hover after a short delay, instantly on keyboard focus) ---------- */

const HOVER_DELAY_MS = 300;
const CLOSE_DELAY_MS = 120;
/** Moving straight from one tooltip anchor to the next skips the delay (toolbar Back -> Forward). */
const WARM_MS = 400;
let lastHiddenAt = 0;

function isFocusVisible(el: Element) {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

type AnchorProps = React.HTMLAttributes<HTMLElement>;

export function Tooltip({
  content,
  kbd,
  placement = "bottom",
  disabled = false,
  children,
}: {
  content: React.ReactNode;
  /** Real shortcut for the anchored control, shown as a keycap after the label. */
  kbd?: string;
  placement?: "bottom" | "top";
  disabled?: boolean;
  /** One element that accepts pointer and focus handlers. */
  children: React.ReactElement<AnchorProps>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const pointerOnTooltip = useRef(false);
  const focused = useRef(false);

  const hideNow = useCallback(() => {
    window.clearTimeout(timer.current);
    window.clearTimeout(closeTimer.current);
    pointerOnTooltip.current = false;
    setOpen((was) => {
      if (was) lastHiddenAt = Date.now();
      return false;
    });
  }, []);

  const scheduleHide = useCallback(() => {
    window.clearTimeout(timer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      if (pointerOnTooltip.current || focused.current) return;
      hideNow();
    }, CLOSE_DELAY_MS);
  }, [hideNow]);

  const show = (el: HTMLElement, instant: boolean) => {
    anchorRef.current = el;
    window.clearTimeout(timer.current);
    window.clearTimeout(closeTimer.current);
    if (instant || Date.now() - lastHiddenAt < WARM_MS) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(true), HOVER_DELAY_MS);
  };

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        focused.current = false;
        hideNow();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, hideNow]);

  useEffect(() => {
    if (disabled) hideNow();
  }, [disabled, hideNow]);

  useFloatingPosition(open && !disabled, anchorRef, layerRef, { placement, align: "center", gap: 6, onAnchorLost: hideNow });

  if (disabled) {
    return <>{children}</>;
  }

  const p = children.props;
  const describedBy = [p["aria-describedby"], id].filter(Boolean).join(" ");
  const anchor = React.cloneElement<AnchorProps>(children, {
    "aria-describedby": describedBy,
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerEnter?.(e);
      if (e.pointerType !== "touch") show(e.currentTarget, false);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerLeave?.(e);
      scheduleHide();
    },
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerDown?.(e);
      focused.current = false;
      hideNow();
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      p.onFocus?.(e);
      if (isFocusVisible(e.currentTarget)) {
        focused.current = true;
        show(e.currentTarget, true);
      }
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      p.onBlur?.(e);
      focused.current = false;
      hideNow();
    },
  });

  return (
    <>
      {anchor}
      {!open && (
        <span id={id} className="k-sr">
          {content}
        </span>
      )}
      {open && (
        <FloatingLayer>
          <div
            ref={layerRef}
            id={id}
            role="tooltip"
            className="k-float k-tooltip"
            onPointerEnter={() => {
              pointerOnTooltip.current = true;
              window.clearTimeout(closeTimer.current);
            }}
            onPointerLeave={() => {
              pointerOnTooltip.current = false;
              scheduleHide();
            }}
          >
            <span>{content}</span>
            {kbd && (
              <kbd className="k-keycap k-keycap-sm" aria-hidden="true">
                {kbd}
              </kbd>
            )}
          </div>
        </FloatingLayer>
      )}
    </>
  );
}
