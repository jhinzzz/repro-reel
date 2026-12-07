import {
  BUFFER_LIMITS,
  type CanvasFrameRecord,
  type CanvasOverlayModeStatus,
  type CanvasRect
} from "../shared/types";

export const CHART_IFRAME_SELECTORS = [
  "iframe[id*='tradingview']",
  "iframe[name*='tradingview']",
  "iframe[src*='charting_library']",
  "iframe[src*='tradingview']",
  "iframe[title*='Financial Chart']",
  "iframe[title*='Chart']",
  "iframe[class*='chart']",
  "iframe[data-repro-chart-block='1']"
] as const;

export const CHART_CONTAINER_SELECTORS = [
  ...CHART_IFRAME_SELECTORS,
  "[id*='tv_chart']",
  "[id*='tradingview']",
  "[class*='tradingview']",
  "[class*='echarts']",
  "[class*='chartjs']",
  "[class*='chart-container']",
  "canvas"
] as const;

const CHART_HINT_RE = /tradingview|charting_library|financial\s*chart|tv_chart|echarts|chartjs|chart/i;

export interface DetectedChartRect {
  rect: CanvasRect;
  isFallback: boolean;
  selectorHint?: string;
}

/**
 * Scans the document for large chart/canvas iframes (including same-origin
 * dynamic iframes that embed canvas charts) and tags them with
 * `data-repro-chart-block="1"` so rrweb's blockSelector skips serializing their
 * multi-hundred-KB internal DOM tree while preserving their exact outer box.
 */
export function markLargeChartIframes(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): number {
  if (!doc) return 0;
  let marked = 0;
  try {
    const iframes = doc.querySelectorAll("iframe");
    for (const ifr of iframes) {
      if (ifr.getAttribute("data-repro-chart-block") === "1") continue;
      const attrs = [
        ifr.id || "",
        ifr.name || "",
        ifr.title || "",
        ifr.className || "",
        ifr.getAttribute("src") || "",
        ifr.parentElement?.id || "",
        typeof ifr.parentElement?.className === "string" ? ifr.parentElement.className : ""
      ].join(" ");

      let isChart = CHART_HINT_RE.test(attrs);
      if (!isChart) {
        const r = ifr.getBoundingClientRect();
        if (r.width >= 300 && r.height >= 200) {
          try {
            const subDoc = ifr.contentDocument;
            if (subDoc) {
              const canvases = subDoc.querySelectorAll("canvas");
              for (const c of canvases) {
                const cr = c.getBoundingClientRect();
                if (cr.width >= 240 && cr.height >= 160) {
                  isChart = true;
                  break;
                }
              }
            }
          } catch {
            // Cross-origin iframe already ignored by recordCrossOriginIframes: false
          }
        }
      }

      if (isChart) {
        ifr.setAttribute("data-repro-chart-block", "1");
        marked += 1;
      }
    }
  } catch {
    // Never disrupt host page
  }
  return marked;
}

function clampRectToViewport(
  raw: { left: number; top: number; right: number; bottom: number },
  viewportW: number,
  viewportH: number,
  dpr: number
): CanvasRect | null {
  const left = Math.max(0, Math.min(viewportW, raw.left));
  const top = Math.max(0, Math.min(viewportH, raw.top));
  const right = Math.max(0, Math.min(viewportW, raw.right));
  const bottom = Math.max(0, Math.min(viewportH, raw.bottom));
  const width = Math.round(right - left);
  const height = Math.round(bottom - top);
  if (width < 120 || height < 100) return null;
  return {
    x: Math.round(left),
    y: Math.round(top),
    width,
    height,
    dpr,
    viewportW,
    viewportH
  };
}

/**
 * Locates the primary Canvas / Chart container (ECharts, Chart.js, TradingView, etc.)
 * in viewport CSS pixels. Prefers dedicated chart iframes, then large chart containers
 * or canvases. Falls back to the visible viewport when no dedicated container exists.
 */
export function detectChartContainerRect(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined
): DetectedChartRect | null {
  if (!doc || !win) return null;
  const viewportW = Math.max(
    1,
    Math.round(win.innerWidth || doc.documentElement?.clientWidth || 1280)
  );
  const viewportH = Math.max(
    1,
    Math.round(win.innerHeight || doc.documentElement?.clientHeight || 800)
  );
  const dpr = win.devicePixelRatio || 1;

  markLargeChartIframes(doc);

  let best: { rect: CanvasRect; area: number; priority: number; hint: string } | null = null;

  const consider = (el: Element, priority: number, hint: string) => {
    try {
      const style = win.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return;
      }
      const r = el.getBoundingClientRect();
      const clamped = clampRectToViewport(r, viewportW, viewportH, dpr);
      if (!clamped) return;
      if (clamped.width < 260 || clamped.height < 160) return;
      // Ignore full-page overlays/wrappers covering >95% of both dimensions
      if (clamped.width > viewportW * 0.96 && clamped.height > viewportH * 0.96) return;
      const area = clamped.width * clamped.height;
      if (
        !best ||
        priority > best.priority ||
        (priority === best.priority && area > best.area)
      ) {
        best = { rect: clamped, area, priority, hint };
      }
    } catch {
      // ignore
    }
  };

  // Priority 3: explicit chart iframes
  for (const sel of CHART_IFRAME_SELECTORS) {
    try {
      for (const el of doc.querySelectorAll(sel)) {
        consider(el, 3, sel);
      }
    } catch {
      // ignore invalid selector
    }
  }

  // Priority 2: chart wrapper containers
  if (!best) {
    for (const sel of [
      "[id*='tv_chart']",
      "[id*='tradingview']",
      "[class*='tradingview']",
      "[class*='echarts']",
      "[class*='chartjs']",
      "[class*='chart-container']"
    ]) {
      try {
        for (const el of doc.querySelectorAll(sel)) {
          consider(el, 2, sel);
        }
      } catch {
        // ignore
      }
    }
  }

  // Priority 1: large visible <canvas>
  if (!best) {
    try {
      for (const el of doc.querySelectorAll("canvas")) {
        consider(el, 1, "canvas");
      }
    } catch {
      // ignore
    }
  }

  if (best) {
    const found = best as { rect: CanvasRect; area: number; priority: number; hint: string };
    return {
      rect: found.rect,
      isFallback: false,
      selectorHint: found.hint
    };
  }

  // Graceful fallback: center/main viewport crop
  return {
    rect: {
      x: 0,
      y: 0,
      width: viewportW,
      height: viewportH,
      dpr,
      viewportW,
      viewportH
    },
    isFallback: true,
    selectorHint: "viewport-fallback"
  };
}

import {
  validateAndNormalizeCanvasFrames,
  type CanvasTimelineValidationOptions,
  type NormalizedCanvasTimelineResult
} from "../shared/timeline";

function compareCanvasFrames(a: CanvasFrameRecord, b: CanvasFrameRecord): number {
  const tsDiff = a.ts - b.ts;
  if (tsDiff !== 0) return tsDiff;
  const aPerf = typeof a.perfTs === "number" && Number.isFinite(a.perfTs) ? a.perfTs : Number.MAX_SAFE_INTEGER;
  const bPerf = typeof b.perfTs === "number" && Number.isFinite(b.perfTs) ? b.perfTs : Number.MAX_SAFE_INTEGER;
  if (aPerf !== bPerf) return aPerf - bPerf;
  const aSeq = typeof a.seq === "number" && Number.isFinite(a.seq) ? a.seq : Number.MAX_SAFE_INTEGER;
  const bSeq = typeof b.seq === "number" && Number.isFinite(b.seq) ? b.seq : Number.MAX_SAFE_INTEGER;
  return aSeq - bSeq;
}

/**
 * Bounded ring buffer for low-frequency cropped Canvas / Chart overlay frames.
 * Synchronized with the ~30s rrweb 3-bucket window, capped by both
 * frame count (`maxFrames`) and total byte budget (`maxTotalBytes`).
 */
export class CanvasFrameRing {
  private readonly maxFrames: number;
  private readonly maxTotalBytes: number;
  private readonly windowMs: number;
  private frames: CanvasFrameRecord[] = [];

  constructor(opts?: {
    maxFrames?: number;
    maxTotalBytes?: number;
    windowMs?: number;
  }) {
    this.maxFrames = opts?.maxFrames ?? BUFFER_LIMITS.CANVAS_MAX_FRAMES;
    this.maxTotalBytes = opts?.maxTotalBytes ?? BUFFER_LIMITS.CANVAS_MAX_TOTAL_BYTES;
    this.windowMs = opts?.windowMs ?? BUFFER_LIMITS.CANVAS_WINDOW_MS;
  }

  push(rawFrame: CanvasFrameRecord): void {
    if (!rawFrame || typeof rawFrame !== "object") return;

    // Normalize capture-start timestamp & guard against NaN/non-positive ts
    let ts = rawFrame.ts;
    let timelineCorrection = rawFrame.timelineCorrection;
    if (
      typeof rawFrame.captureStartedAt === "number" &&
      Number.isFinite(rawFrame.captureStartedAt) &&
      rawFrame.captureStartedAt > 0
    ) {
      if (typeof ts === "number" && Number.isFinite(ts) && ts > rawFrame.captureStartedAt) {
        timelineCorrection = timelineCorrection ?? {
          originalTs: ts,
          reason: "capture_start_alignment"
        };
      }
      ts = rawFrame.captureStartedAt;
    } else if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) {
      const fallbackTs =
        this.frames.length > 0 ? this.frames[this.frames.length - 1].ts + 1 : Date.now();
      timelineCorrection = timelineCorrection ?? {
        originalTs: ts,
        reason: "invalid_timestamp"
      };
      ts = fallbackTs;
    }

    const frame: CanvasFrameRecord =
      ts !== rawFrame.ts || timelineCorrection !== rawFrame.timelineCorrection
        ? { ...rawFrame, ts, ...(timelineCorrection ? { timelineCorrection } : {}) }
        : rawFrame;

    // Keep frames sorted by (ts, perfTs, seq) with monotonic append fast-path
    if (
      this.frames.length === 0 ||
      compareCanvasFrames(frame, this.frames[this.frames.length - 1]) >= 0
    ) {
      this.frames.push(frame);
    } else {
      const idx = this.frames.findIndex((f) => compareCanvasFrames(f, frame) > 0);
      if (idx === -1) this.frames.push(frame);
      else this.frames.splice(idx, 0, frame);
    }

    // 1. Prune frames outside the sliding time window (relative to newest frame)
    const newestTs = this.frames[this.frames.length - 1].ts;
    while (
      this.frames.length > 2 &&
      newestTs - this.frames[0].ts > this.windowMs
    ) {
      this.frames.shift();
    }

    // 2. Enforce max frame count
    while (this.frames.length > this.maxFrames) {
      this.frames.shift();
    }

    // 3. Enforce total byte budget while always retaining at least 2 frames
    let totalBytes = this.getTotalBytes();
    while (this.frames.length > 2 && totalBytes > this.maxTotalBytes) {
      const removed = this.frames.shift();
      totalBytes -= removed?.bytes ?? 0;
    }
  }

  clear(): void {
    this.frames = [];
  }

  get size(): number {
    return this.frames.length;
  }

  getTotalBytes(): number {
    let sum = 0;
    for (const f of this.frames) {
      sum += f.bytes || 0;
    }
    return sum;
  }

  toArray(): CanvasFrameRecord[] {
    return this.frames.slice();
  }

  toNormalized(opts?: CanvasTimelineValidationOptions): NormalizedCanvasTimelineResult {
    return validateAndNormalizeCanvasFrames(this.frames, opts);
  }

  getStatus(
    enabled: boolean,
    intervalMs: number,
    hasChartContainer: boolean
  ): CanvasOverlayModeStatus {
    return {
      enabled,
      intervalMs,
      frameCount: this.frames.length,
      totalBytes: this.getTotalBytes(),
      hasChartContainer
    };
  }
}

/**
 * Binary-searches sorted `canvasFrames` for the latest frame with `frame.ts <= targetTs`.
 * If `targetTs` is slightly before the first captured frame (within `leadToleranceMs`),
 * returns the first frame so playback start doesn't flash empty.
 * Defensively handles unsorted input so binary search never returns wrong frames.
 */
export function findActiveCanvasFrame(
  frames: readonly CanvasFrameRecord[],
  targetTs: number,
  leadToleranceMs = 1500
): { frame: CanvasFrameRecord; index: number } | null {
  if (!frames || frames.length === 0 || !Number.isFinite(targetTs)) return null;

  // Fast check whether frames are already monotonically sorted
  let isSorted = true;
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].ts < frames[i - 1].ts) {
      isSorted = false;
      break;
    }
  }

  const ordered = isSorted
    ? frames
    : frames
        .map((frame, index) => ({ frame, index }))
        .filter((e) => e.frame && Number.isFinite(e.frame.ts))
        .sort((a, b) => compareCanvasFrames(a.frame, b.frame))
        .map((e) => e.frame);

  if (ordered.length === 0) return null;

  if (targetTs < ordered[0].ts) {
    if (ordered[0].ts - targetTs <= leadToleranceMs) {
      return { frame: ordered[0], index: 0 };
    }
    return null;
  }

  let lo = 0;
  let hi = ordered.length - 1;
  let ans = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (ordered[mid].ts <= targetTs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return { frame: ordered[ans], index: ans };
}
