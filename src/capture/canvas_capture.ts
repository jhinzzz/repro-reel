import {
  BUFFER_LIMITS,
  type CanvasCaptureMethod,
  type CanvasFrameRecord,
  type CanvasRect
} from "../shared/types";
import {
  CHART_IFRAME_SELECTORS,
  detectChartContainerRect
} from "./canvas_overlay";

import type { MonotonicClock } from "../shared/timeline";

export interface CanvasCaptureOptions {
  reason?: string;
  maxWidth?: number;
  quality?: number;
  clock?: MonotonicClock;
  captureStartedAt?: number;
  perfTs?: number;
  seq?: number;
}

export interface CanvasCaptureResult {
  frame: CanvasFrameRecord | null;
  captureMethod: CanvasCaptureMethod;
  hasChartContainer: boolean;
  hint?: string;
}

interface DrawableCanvasLayer {
  canvas: HTMLCanvasElement;
  left: number;
  top: number;
  width: number;
  height: number;
}

let canvasFrameSeq = 0;

function isOpaqueColor(color: string | null | undefined): boolean {
  if (!color) return false;
  const c = color.trim().toLowerCase();
  if (!c || c === "transparent" || c === "rgba(0, 0, 0, 0)") return false;
  return true;
}

function resolveBackgroundColor(
  win: Window,
  doc: Document,
  preferredEls: Array<Element | null | undefined>
): string {
  for (const el of preferredEls) {
    if (!el) continue;
    try {
      const targetWin = el.ownerDocument?.defaultView || win;
      const bg = targetWin.getComputedStyle(el).backgroundColor;
      if (isOpaqueColor(bg)) return bg;
    } catch {
      // ignore
    }
  }
  try {
    const bodyBg = win.getComputedStyle(doc.body).backgroundColor;
    if (isOpaqueColor(bodyBg)) return bodyBg;
  } catch {
    // ignore
  }
  return "#131722";
}

function rectsIntersect(
  a: { left: number; top: number; right: number; bottom: number },
  b: CanvasRect
): boolean {
  const bRight = b.x + b.width;
  const bBottom = b.y + b.height;
  return a.right > b.x && a.left < bRight && a.bottom > b.y && a.top < bBottom;
}

function isSecurityError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name || "";
  const msg = (err as { message?: string }).message || "";
  return (
    name === "SecurityError" ||
    /tainted|cross-origin|security/i.test(msg)
  );
}

/**
 * Composites visible `<canvas>` layers from a same-origin chart container (ECharts,
 * Chart.js, WebGL, etc.) or same-origin chart `<iframe>` (including `blob:` iframes)
 * into a lightweight JPEG CanvasFrameRecord — zero Chrome extension required.
 */
export function captureCanvasOverlayFrame(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
  opts: CanvasCaptureOptions = {}
): CanvasCaptureResult {
  // Lock capture-start timestamp BEFORE DOM scan, canvas drawImage, and JPEG encode
  const clockSample = opts.clock ? opts.clock.now() : null;
  const captureStartedAt =
    typeof opts.captureStartedAt === "number" && Number.isFinite(opts.captureStartedAt) && opts.captureStartedAt > 0
      ? opts.captureStartedAt
      : clockSample?.wallTs ?? Date.now();
  const capturePerfTs =
    typeof opts.perfTs === "number" && Number.isFinite(opts.perfTs)
      ? opts.perfTs
      : clockSample?.perfTs ?? (typeof performance !== "undefined" ? performance.now() : undefined);
  const captureSeq =
    typeof opts.seq === "number" && Number.isFinite(opts.seq)
      ? opts.seq
      : clockSample?.seq;

  if (!doc || !win) {
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer: false,
      hint: "Document or window unavailable"
    };
  }

  const detected = detectChartContainerRect(doc, win);
  if (!detected) {
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer: false,
      hint: "Unable to determine chart or canvas container"
    };
  }

  const rect = detected.rect;
  const hasChartContainer = !detected.isFallback;
  const layers: DrawableCanvasLayer[] = [];
  const bgCandidates: Array<Element | null | undefined> = [];
  let sawCrossOriginIframe = false;

  // 1. Inspect chart iframes (same-origin iframes including blob: URLs)
  const iframeSet = new Set<HTMLIFrameElement>();
  for (const sel of CHART_IFRAME_SELECTORS) {
    try {
      for (const el of doc.querySelectorAll(sel)) {
        if (el.tagName === "IFRAME") {
          iframeSet.add(el as HTMLIFrameElement);
        }
      }
    } catch {
      // ignore selector error
    }
  }
  // Also consider any large visible iframe intersecting the detected rect
  try {
    for (const ifr of doc.querySelectorAll("iframe")) {
      const r = ifr.getBoundingClientRect();
      if (r.width >= 260 && r.height >= 160 && rectsIntersect(r, rect)) {
        iframeSet.add(ifr as HTMLIFrameElement);
      }
    }
  } catch {
    // ignore
  }

  for (const ifr of iframeSet) {
    let ifrRect: DOMRect;
    try {
      ifrRect = ifr.getBoundingClientRect();
    } catch {
      continue;
    }
    if (!rectsIntersect(ifrRect, rect)) continue;

    let subDoc: Document | null = null;
    try {
      subDoc = ifr.contentDocument;
    } catch (err) {
      if (isSecurityError(err)) {
        sawCrossOriginIframe = true;
      }
      continue;
    }

    if (!subDoc) {
      // Cross-origin iframes return null for contentDocument in standard browsers
      const src = ifr.getAttribute("src") || "";
      if (/^https?:\/\//i.test(src)) {
        try {
          if (new URL(src, win.location.href).origin !== win.location.origin) {
            sawCrossOriginIframe = true;
          }
        } catch {
          sawCrossOriginIframe = true;
        }
      }
      continue;
    }

    bgCandidates.push(subDoc.body, subDoc.documentElement, ifr.parentElement);

    try {
      const subWin = subDoc.defaultView || win;
      for (const c of subDoc.querySelectorAll("canvas")) {
        const style = subWin.getComputedStyle(c);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          continue;
        }
        const cr = c.getBoundingClientRect();
        if (cr.width < 2 || cr.height < 2 || c.width === 0 || c.height === 0) {
          continue;
        }
        layers.push({
          canvas: c,
          left: ifrRect.left + cr.left,
          top: ifrRect.top + cr.top,
          width: cr.width,
          height: cr.height
        });
      }
    } catch (err) {
      if (isSecurityError(err)) {
        sawCrossOriginIframe = true;
      }
    }
  }

  // 2. Collect direct main-document canvases intersecting the detected chart rect
  try {
    for (const c of doc.querySelectorAll("canvas")) {
      const style = win.getComputedStyle(c);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        continue;
      }
      const cr = c.getBoundingClientRect();
      if (cr.width < 2 || cr.height < 2 || c.width === 0 || c.height === 0) {
        continue;
      }
      if (!rectsIntersect(cr, rect)) continue;
      bgCandidates.push(c.parentElement);
      layers.push({
        canvas: c,
        left: cr.left,
        top: cr.top,
        width: cr.width,
        height: cr.height
      });
    }
  } catch {
    // ignore
  }

  if (layers.length === 0) {
    if (sawCrossOriginIframe) {
      return {
        frame: null,
        captureMethod: "external-required",
        hasChartContainer,
        hint: "Chart is hosted inside a cross-origin iframe; use Playwright captureCanvasFrame() or Chrome extension mode"
      };
    }
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer,
      hint: "No visible chart <canvas> found in current viewport"
    };
  }

  // 3. Composite all visible canvas layers onto an offscreen canvas
  const maxWidth = opts.maxWidth ?? BUFFER_LIMITS.CANVAS_COMPOSITE_MAX_WIDTH;
  const quality = opts.quality ?? BUFFER_LIMITS.CANVAS_JPEG_QUALITY;
  const scale = rect.width > maxWidth ? maxWidth / rect.width : 1;
  const outWidth = Math.max(1, Math.round(rect.width * scale));
  const outHeight = Math.max(1, Math.round(rect.height * scale));

  const offscreen = doc.createElement("canvas");
  offscreen.width = outWidth;
  offscreen.height = outHeight;

  const ctx = offscreen.getContext("2d");
  if (!ctx) {
    return {
      frame: null,
      captureMethod: "external-required",
      hasChartContainer,
      hint: "2D canvas context unavailable for canvas overlay compositing"
    };
  }

  const bgColor = resolveBackgroundColor(win, doc, bgCandidates);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, outWidth, outHeight);

  let drawn = 0;
  try {
    for (const layer of layers) {
      const dx = (layer.left - rect.x) * scale;
      const dy = (layer.top - rect.y) * scale;
      const dw = layer.width * scale;
      const dh = layer.height * scale;
      ctx.drawImage(layer.canvas, dx, dy, dw, dh);
      drawn += 1;
    }
  } catch (err) {
    if (isSecurityError(err)) {
      return {
        frame: null,
        captureMethod: "external-required",
        hasChartContainer,
        hint: "Canvas is cross-origin tainted (SecurityError); use Playwright screenshot or Chrome extension mode"
      };
    }
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer,
      hint: `Canvas drawImage failed: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (drawn === 0) {
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer,
      hint: "No canvas layer could be drawn"
    };
  }

  let dataUrl = "";
  try {
    dataUrl = offscreen.toDataURL("image/jpeg", quality);
  } catch (err) {
    if (isSecurityError(err)) {
      return {
        frame: null,
        captureMethod: "external-required",
        hasChartContainer,
        hint: "Canvas toDataURL blocked by SecurityError (cross-origin tainted); use external capture"
      };
    }
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer,
      hint: `Canvas toDataURL failed: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (!dataUrl || !dataUrl.startsWith("data:image/")) {
    return {
      frame: null,
      captureMethod: "canvas",
      hasChartContainer,
      hint: "Empty Data URL returned by offscreen canvas"
    };
  }

  const commaIdx = dataUrl.indexOf(",");
  const b64Len = commaIdx >= 0 ? dataUrl.length - commaIdx - 1 : dataUrl.length;
  const bytes = Math.max(1, Math.round(b64Len * 0.75));
  canvasFrameSeq += 1;

  const frame: CanvasFrameRecord = {
    id: `cf-${captureStartedAt.toString(36)}-${canvasFrameSeq}`,
    ts: captureStartedAt,
    captureStartedAt,
    perfTs: capturePerfTs,
    ...(captureSeq !== undefined ? { seq: captureSeq } : {}),
    rect,
    dataUrl,
    bytes,
    reason: opts.reason || "canvas"
  };

  return {
    frame,
    captureMethod: "canvas",
    hasChartContainer
  };
}
