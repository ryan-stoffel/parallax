import { t } from "i18next";
import { useRef, type PointerEvent } from "react";

import { stored } from "./stored";

/** The sidebar header (traffic lights, hide button, brand) needs 240px to avoid clipping. */
export const SIDEBAR_MIN = 240;
const PANEL_MIN = 200;
/** The width of the sidebar as a rail of icons (0110). */
export const RAIL_WIDTH = 52;
/** Dragged narrower than this, the sidebar becomes the rail, and wider, the rail the sidebar. */
const RAIL_SNAP = 160;

/**
 * The widest the sidebar and the side panel drag in a window `viewport` wide: a fifth of it and
 * half of it, so a wide screen's room is theirs to take, and never under 400px and 640px.
 */
export const panelMax = (viewport: number) =>
  [Math.max(400, viewport / 5), Math.max(640, viewport / 2)] as const;

/** The widths the sidebar and the side panel were last dragged to, kept across restarts. */
export const panelSizes = stored<readonly [number, number]>(
  "parallax.panelWidths",
  [288, 416],
  (raw, fallback) =>
    Array.isArray(raw) && raw.length === 2 && raw.every((n) => typeof n === "number" && n > 0)
      ? [raw[0], raw[1]]
      : fallback,
);

/** Reserve 400px for the chat, shrinking panel minima only on smaller viewports. */
export function panelWidths(viewport: number, left: number, right: number) {
  const [maxL, maxR] = panelMax(viewport);
  const budget = Math.max(0, viewport - Math.min(400, viewport / 2));
  const share = budget / Math.max(1, Number(left > 0) + Number(right > 0));
  const minL = left > 0 ? Math.min(SIDEBAR_MIN, share) : 0;
  const minR = right > 0 ? Math.min(PANEL_MIN, share) : 0;
  const l = left > 0 ? Math.max(minL, Math.min(maxL, left)) : 0;
  const r = right > 0 ? Math.max(minR, Math.min(maxR, right)) : 0;
  if (l + r <= budget) return [l, r] as const;
  const extra = budget - minL - minR;
  const total = l + r - minL - minR;
  return [
    l ? minL + (total ? (extra * (l - minL)) / total : 0) : 0,
    r ? minR + (total ? (extra * (r - minR)) / total : 0) : 0,
  ] as const;
}

export function PanelResize({
  side,
  width,
  onResize,
  rail,
  onRail,
}: {
  side: "left" | "right";
  width: number;
  onResize: (width: number) => void;
  /** Whether the sidebar is a rail, which a drag wider, Right, or a double-click opens in full. */
  rail?: boolean;
  /** Makes the sidebar a rail, or full again. */
  onRail?: (rail: boolean) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const dragTo = (next: number) => {
    if (!onRail) return onResize(next);
    const small = next < RAIL_SNAP;
    if (small !== !!rail) onRail(small);
    if (!small) onResize(next);
  };
  const finish = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  };
  return (
    <div
      role="separator"
      aria-label={side === "left" ? t("Resize sidebar") : t("Resize side panel")}
      title={side === "left" ? t("Drag to resize sidebar") : t("Drag to resize side panel")}
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      className={`absolute inset-y-0 z-30 w-1.5 touch-none cursor-col-resize panel-divider ${side === "left" ? "-right-0.5" : "-left-0.5"}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag.current = { x: e.clientX, width };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (drag.current)
          dragTo(drag.current.width + (e.clientX - drag.current.x) * (side === "left" ? 1 : -1));
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => rail && onRail?.(false)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        if (rail) return e.key === "ArrowRight" ? onRail?.(false) : undefined;
        onResize(width + (e.key === "ArrowRight" ? 16 : -16) * (side === "left" ? 1 : -1));
      }}
    />
  );
}
