import React, { createContext, useContext, useLayoutEffect } from "react";

/**
 * Floating layers (select popovers, tooltips) render into document.body so sidebars, scroll
 * containers and table cells never clip them. @kenning/ui stays free of react-dom: the app hands
 * in `createPortal` once through <PortalProvider>. Without a provider the layer renders in place,
 * still `position: fixed`, which only clips under a transformed ancestor.
 */
export type PortalRenderer = (children: React.ReactNode, container: Element) => React.ReactNode;

const PortalContext = createContext<PortalRenderer | null>(null);

export function PortalProvider({ render, children }: { render: PortalRenderer; children: React.ReactNode }) {
  return <PortalContext.Provider value={render}>{children}</PortalContext.Provider>;
}

export function FloatingLayer({ children }: { children: React.ReactNode }) {
  const render = useContext(PortalContext);
  if (render && typeof document !== "undefined") return <>{render(children, document.body)}</>;
  return <>{children}</>;
}

export type FloatingPlacement = "bottom" | "top" | "right";

export interface FloatingOptions {
  placement: FloatingPlacement;
  /** Horizontal alignment for top/bottom placement. */
  align?: "start" | "center";
  gap: number;
  /** Give the layer at least the anchor's width (select popovers). */
  matchWidth?: boolean;
  /** Cap on the layer's height; the real cap shrinks to the space on the chosen side. */
  maxHeight?: number;
  /** Called when the anchor scrolls out of the viewport, so the layer closes instead of floating free. */
  onAnchorLost?: () => void;
}

const VIEWPORT_MARGIN = 8;

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(v, Math.max(lo, hi)));
}

/**
 * Positions `layer` against `anchor` while `open`: flips to the other side when the preferred
 * side lacks room, clamps inside the viewport, and follows scroll and resize. Writes styles
 * straight to the node (no re-render per scroll frame) before first paint.
 */
export function useFloatingPosition(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  layerRef: React.RefObject<HTMLElement | null>,
  opts: FloatingOptions,
) {
  const { placement, align = "start", gap, matchWidth = false, maxHeight, onAnchorLost } = opts;

  useLayoutEffect(() => {
    if (!open) return;
    let lastLayerW = -1;
    let lastLayerH = -1;
    let placing = false;

    const place = () => {
      if (placing) return;
      const anchor = anchorRef.current;
      const layer = layerRef.current;
      if (!anchor || !layer) return;
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (a.bottom < 0 || a.top > vh || a.right < 0 || a.left > vw) {
        onAnchorLost?.();
        return;
      }

      placing = true;
      try {
        // Measure at natural size: drop the previous height cap first.
        layer.style.maxHeight = "none";
        if (matchWidth) layer.style.minWidth = `${Math.round(a.width)}px`;
        const natural = layer.getBoundingClientRect();
        const w = natural.width;
        const h = maxHeight ? Math.min(natural.height, maxHeight) : natural.height;

        let top: number;
        let left: number;
        let side: FloatingPlacement | "left";
        let room: number;

        if (placement === "right") {
          side = "right";
          left = a.right + gap;
          if (left + w > vw - VIEWPORT_MARGIN) {
            left = Math.max(VIEWPORT_MARGIN, a.left - gap - w);
            side = "left";
          }
          room = Math.max(0, vh - VIEWPORT_MARGIN * 2);
          top = clamp(a.top, VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN - Math.min(h, room));
        } else {
          const below = Math.max(0, vh - a.bottom - gap - VIEWPORT_MARGIN);
          const above = Math.max(0, a.top - gap - VIEWPORT_MARGIN);
          if (placement === "bottom") side = h <= below || below >= above ? "bottom" : "top";
          else side = h <= above || above >= below ? "top" : "bottom";
          room = side === "bottom" ? below : above;
          const shown = Math.min(h, room);
          top = side === "bottom" ? a.bottom + gap : Math.max(VIEWPORT_MARGIN, a.top - gap - shown);
          const ideal = align === "center" ? a.left + a.width / 2 - w / 2 : a.left;
          left = clamp(ideal, VIEWPORT_MARGIN, vw - VIEWPORT_MARGIN - w);
        }

        const cap = maxHeight ? Math.min(maxHeight, room) : room;
        const finalCap = Math.max(Math.min(80, room), Math.floor(cap));
        layer.style.maxHeight = `${finalCap}px`;
        layer.style.top = `${Math.round(top)}px`;
        layer.style.left = `${Math.round(left)}px`;
        layer.dataset.side = side;
        layer.dataset.placed = "";

        const after = layer.getBoundingClientRect();
        lastLayerW = Math.round(after.width);
        lastLayerH = Math.round(after.height);
      } finally {
        placing = false;
      }
    };

    place();
    let frame = 0;
    const schedule = (e?: Event) => {
      // Scrolling inside the layer itself (a long option list) never moves it.
      if (e && e.target instanceof Node && layerRef.current?.contains(e.target)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    // Watch both anchor (sidebar animation) and layer (filtering shrinking an upward-flipped list).
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            if (placing) return;
            for (const entry of entries) {
              if (entry.target === layerRef.current) {
                const { width, height } = entry.target.getBoundingClientRect();
                if (Math.round(width) === lastLayerW && Math.round(height) === lastLayerH) continue;
              }
              schedule();
              return;
            }
          });
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (layerRef.current) observer?.observe(layerRef.current);
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [open, anchorRef, layerRef, placement, align, gap, matchWidth, maxHeight, onAnchorLost]);
}
