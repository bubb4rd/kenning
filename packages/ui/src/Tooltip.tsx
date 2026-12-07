import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { FloatingLayer, useFloatingPosition } from "./Floating.tsx";

/* ---------- Tooltip (hover after a short delay, instantly on keyboard focus) ---------- */

const HOVER_DELAY_MS = 300;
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
  children,
}: {
  content: React.ReactNode;
  /** Real shortcut for the anchored control, shown as a keycap after the label. */
  kbd?: string;
  placement?: "bottom" | "top";
  /** One element that accepts pointer and focus handlers. */
  children: React.ReactElement<AnchorProps>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen((was) => {
      if (was) lastHiddenAt = Date.now();
      return false;
    });
  }, []);

  const show = (el: HTMLElement, instant: boolean) => {
    anchorRef.current = el;
    window.clearTimeout(timer.current);
    if (instant || Date.now() - lastHiddenAt < WARM_MS) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(true), HOVER_DELAY_MS);
  };

  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, hide]);

  useFloatingPosition(open, anchorRef, layerRef, { placement, align: "center", gap: 6, onAnchorLost: hide });

  const p = children.props;
  const anchor = React.cloneElement<AnchorProps>(children, {
    "aria-describedby": open ? [p["aria-describedby"], id].filter(Boolean).join(" ") : p["aria-describedby"],
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerEnter?.(e);
      if (e.pointerType !== "touch") show(e.currentTarget, false);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerLeave?.(e);
      hide();
    },
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      p.onPointerDown?.(e);
      hide();
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      p.onFocus?.(e);
      if (isFocusVisible(e.currentTarget)) show(e.currentTarget, true);
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      p.onBlur?.(e);
      hide();
    },
  });

  return (
    <>
      {anchor}
      {open && (
        <FloatingLayer>
          <div ref={layerRef} id={id} role="tooltip" className="k-float k-tooltip">
            <span>{content}</span>
            {kbd && <kbd className="k-keycap k-keycap-sm">{kbd}</kbd>}
          </div>
        </FloatingLayer>
      )}
    </>
  );
}
