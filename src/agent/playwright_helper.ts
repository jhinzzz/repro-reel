import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { uint8ToBase64 } from "../capture/zip";
import type {
  AgentEvidencePayload,
  CanvasFrameRecord,
  CanvasRect,
  ReproReelEvidenceOptions,
  StepRecord,
  StepStatus
} from "../shared/types";
import { packEvidenceAsync, type PackEvidenceResult } from "./pack_evidence";

export interface PlaywrightInitTarget {
  addInitScript(script: { path: string } | string): Promise<void>;
}

export interface PlaywrightLocatorLike {
  first?(): PlaywrightLocatorLike;
  boundingBox?(): Promise<{ x: number; y: number; width: number; height: number } | null>;
  screenshot(opts?: { type?: "jpeg" | "png"; quality?: number }): Promise<Uint8Array | Buffer>;
}

export interface PlaywrightPageLike {
  screenshot(opts?: {
    fullPage?: boolean;
    type?: "png" | "jpeg";
    quality?: number;
    clip?: { x: number; y: number; width: number; height: number };
  }): Promise<Uint8Array | Buffer>;
  locator?(selector: string): PlaywrightLocatorLike;
  evaluate<R, Arg = unknown>(fn: (arg: Arg) => R, arg?: Arg): Promise<R>;
}

export interface CaptureEvidenceOptions extends ReproReelEvidenceOptions {
  mode?: "screenshot" | "bundle" | "replay" | "data";
  format?: "html" | "data" | "both";
  title?: string;
  outDir?: string;
  fullPage?: boolean;
  clearAfter?: boolean;
}

export interface CaptureCanvasFrameOptions {
  selector?: string;
  clip?: CanvasRect;
  quality?: number;
  reason?: string;
}

export interface RunStepOptions {
  ticket?: string;
  outDir?: string;
  captureCanvasOverlay?: boolean;
  screenshotOnPass?: boolean;
  exportOnFail?: boolean;
  failFormat?: "html" | "data" | "both";
  maskWallet?: boolean;
}

/**
 * Resolves the bundled agent-init.js file sitting next to playwright-helper.mjs in dist/agent/.
 */
export function getAgentInitScriptPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const sibling = resolve(here, "agent-init.js");
  if (existsSync(sibling)) return sibling;
  const distPath = resolve(here, "../../dist/agent/agent-init.js");
  if (existsSync(distPath)) return distPath;
  throw new Error(
    `agent-init.js not found near ${here}. Run "npm run build" in repro-reel first.`
  );
}

/**
 * Resolves the bundled shared offline viewer `repro-reel-viewer.html` in dist/agent/.
 */
export function getSharedViewerPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const sibling = resolve(here, "repro-reel-viewer.html");
  if (existsSync(sibling)) return sibling;
  const distPath = resolve(here, "../../dist/agent/repro-reel-viewer.html");
  if (existsSync(distPath)) return distPath;
  throw new Error(
    `repro-reel-viewer.html not found near ${here}. Run "npm run build" in repro-reel first.`
  );
}

/**
 * Attaches ReproReel (window.__REPRO_REEL__ + rrweb 3-bucket recorder) to a
 * Playwright BrowserContext or Page via addInitScript, before any page script executes.
 */
export async function attachReproReel(target: PlaywrightInitTarget): Promise<void> {
  await target.addInitScript({ path: getAgentInitScriptPath() });
}

/**
 * Detects the primary K-line / TradingView chart bounding rect in the page.
 */
export async function detectChartRect(
  page: PlaywrightPageLike,
  selector?: string
): Promise<{ rect: CanvasRect; isFallback: boolean } | null> {
  return page.evaluate((customSel?: string) => {
    const viewportW = Math.max(1, Math.round(window.innerWidth || document.documentElement?.clientWidth || 1280));
    const viewportH = Math.max(1, Math.round(window.innerHeight || document.documentElement?.clientHeight || 800));
    const dpr = window.devicePixelRatio || 1;

    const clamp = (r: DOMRect): CanvasRect | null => {
      const left = Math.max(0, Math.min(viewportW, r.left));
      const top = Math.max(0, Math.min(viewportH, r.top));
      const right = Math.max(0, Math.min(viewportW, r.right));
      const bottom = Math.max(0, Math.min(viewportH, r.bottom));
      const width = Math.round(right - left);
      const height = Math.round(bottom - top);
      if (width < 120 || height < 100) return null;
      return { x: Math.round(left), y: Math.round(top), width, height, dpr, viewportW, viewportH };
    };

    if (customSel) {
      const el = document.querySelector(customSel);
      if (el) {
        const rect = clamp(el.getBoundingClientRect());
        if (rect) return { rect, isFallback: false };
      }
    }

    const selectors = [
      "iframe[id*='tradingview']",
      "iframe[name*='tradingview']",
      "iframe[src*='charting_library']",
      "iframe[src*='tradingview']",
      "iframe[title*='Financial Chart']",
      "iframe[title*='Chart']",
      "iframe[class*='chart']",
      "iframe[data-repro-chart-block='1']",
      "[id*='tv_chart']",
      "[id*='tradingview']",
      "[class*='tradingview']",
      "[class*='kline']",
      "[class*='chart-container']",
      "canvas"
    ];

    let best: { rect: CanvasRect; area: number; prio: number } | null = null;
    for (let i = 0; i < selectors.length; i++) {
      const prio = i < 8 ? 3 : i < 13 ? 2 : 1;
      for (const el of document.querySelectorAll(selectors[i])) {
        const st = window.getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
        const rect = clamp(el.getBoundingClientRect());
        if (!rect || rect.width < 260 || rect.height < 160) continue;
        if (rect.width > viewportW * 0.96 && rect.height > viewportH * 0.96) continue;
        const area = rect.width * rect.height;
        if (!best || prio > best.prio || (prio === best.prio && area > best.area)) {
          best = { rect, area, prio };
        }
      }
    }

    if (best) {
      return { rect: best.rect, isFallback: false };
    }

    return {
      rect: { x: 0, y: 0, width: viewportW, height: viewportH, dpr, viewportW, viewportH },
      isFallback: true
    };
  }, selector);
}

/**
 * Captures a single cropped K-line JPEG frame (~15–30 KB) and pushes it into
 * `window.__REPRO_REEL__` so replay.html / .repro.gz overlays it onto the chart area.
 */
export async function captureCanvasFrame(
  page: PlaywrightPageLike,
  opts: CaptureCanvasFrameOptions = {}
): Promise<CanvasFrameRecord | null> {
  const quality = opts.quality ?? 62;
  const detected = opts.clip
    ? { rect: opts.clip, isFallback: false }
    : await detectChartRect(page, opts.selector);
  if (!detected) return null;

  // Lock browser-aligned capture-start timestamp BEFORE screenshot & base64 encoding
  const browserClock = await page
    .evaluate(() => ({
      wallTs: Date.now(),
      perfTs: typeof performance !== "undefined" ? performance.now() : 0
    }))
    .catch(() => ({ wallTs: Date.now(), perfTs: undefined }));
  const captureStartedAt = browserClock.wallTs;
  const capturePerfTs = browserClock.perfTs;

  const { rect, isFallback } = detected;
  const jpegBuf = await page.screenshot({
    type: "jpeg",
    quality,
    clip: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height
    }
  });
  const bytes = new Uint8Array(jpegBuf);
  const dataUrl = `data:image/jpeg;base64,${uint8ToBase64(bytes)}`;
  const reason = isFallback ? `${opts.reason || "manual"}:fallback` : (opts.reason || "manual");

  const pushed = await page.evaluate(
    (payload: Omit<CanvasFrameRecord, "id">) => {
      const api = (
        window as unknown as {
          __REPRO_REEL__?: {
            pushCanvasFrame(f: Omit<CanvasFrameRecord, "id">): CanvasFrameRecord;
          };
        }
      ).__REPRO_REEL__;
      return api ? api.pushCanvasFrame(payload) : null;
    },
    {
      ts: captureStartedAt,
      captureStartedAt,
      ...(capturePerfTs !== undefined ? { perfTs: capturePerfTs } : {}),
      rect,
      dataUrl,
      bytes: bytes.byteLength,
      reason
    }
  );

  return (
    pushed ?? {
      id: `kf-${captureStartedAt.toString(36)}`,
      ts: captureStartedAt,
      captureStartedAt,
      ...(capturePerfTs !== undefined ? { perfTs: capturePerfTs } : {}),
      rect,
      dataUrl,
      bytes: bytes.byteLength,
      reason
    }
  );
}

/**
 * Starts low-frequency automatic K-line frame capture in Playwright (default: every 1500ms).
 * Always call `controller.stop()` when finished.
 */
export async function startCanvasAutoCapture(
  page: PlaywrightPageLike,
  opts: { intervalMs?: number; quality?: number; selector?: string } = {}
): Promise<{
  stop(): void;
  captureNow(reason?: string): Promise<CanvasFrameRecord | null>;
}> {
  const intervalMs = Math.max(500, opts.intervalMs ?? 1500);
  await page.evaluate((ms: number) => {
    const api = (
      window as unknown as {
        __REPRO_REEL__?: {
          setCanvasOverlayMode(enabled: boolean, o?: { intervalMs?: number }): unknown;
        };
      }
    ).__REPRO_REEL__;
    api?.setCanvasOverlayMode(true, { intervalMs: ms });
  }, intervalMs);

  let stopped = false;
  let busy = false;
  let pendingReason: string | null = null;

  const captureNow = async (reason = "interval"): Promise<CanvasFrameRecord | null> => {
    if (stopped) return null;
    if (busy) {
      // Queue trailing capture instead of silently dropping step/interaction triggers
      if (reason !== "interval" || !pendingReason) {
        pendingReason = reason;
      }
      return null;
    }
    busy = true;
    try {
      return await captureCanvasFrame(page, {
        quality: opts.quality ?? 62,
        selector: opts.selector,
        reason
      });
    } catch {
      return null;
    } finally {
      busy = false;
      if (pendingReason && !stopped) {
        const nextReason = pendingReason;
        pendingReason = null;
        void captureNow(nextReason);
      }
    }
  };

  await captureNow("enable");
  const timer = setInterval(() => {
    void captureNow("interval");
  }, intervalMs);

  return {
    stop() {
      stopped = true;
      pendingReason = null;
      clearInterval(timer);
      void page
        .evaluate(() => {
          const api = (
            window as unknown as {
              __REPRO_REEL__?: { setCanvasOverlayMode(enabled: boolean): unknown };
            }
          ).__REPRO_REEL__;
          api?.setCanvasOverlayMode(false);
        })
        .catch(() => {});
    },
    captureNow
  };
}

/**
 * Records a lightweight (~100B) test step bookmark via `window.__REPRO_REEL__.markStep`.
 */
export async function markStep(
  page: PlaywrightPageLike,
  title: string,
  status: StepStatus = "info",
  detail?: string
): Promise<StepRecord | null> {
  return page.evaluate(
    (arg: { title: string; status: StepStatus; detail?: string }) => {
      const api = (
        window as unknown as {
          __REPRO_REEL__?: {
            markStep(t: string, s?: StepStatus, d?: string): StepRecord;
          };
        }
      ).__REPRO_REEL__;
      return api ? api.markStep(arg.title, arg.status, arg.detail) : null;
    },
    { title, status, detail }
  );
}

/**
 * High-level step wrapper for 50–100 step AI Agent regression tests:
 * - Runs `fn()`; on success marks `pass` (+ optional K-line frame & watermarked screenshot)
 * - On throw marks `fail`, captures a K-line frame, and optionally auto-exports the last 30s
 *   Time Machine HTML / `.repro.gz` before rethrowing.
 */
export async function runStep<T>(
  page: PlaywrightPageLike,
  name: string,
  fn: () => Promise<T>,
  opts: RunStepOptions = {}
): Promise<T> {
  try {
    const result = await fn();
    await markStep(page, name, "pass");
    if (opts.captureCanvasOverlay) {
      await captureCanvasFrame(page, { reason: "step" }).catch(() => null);
    }
    if (opts.screenshotOnPass) {
      await captureEvidence(page, {
        mode: "screenshot",
        ticket: opts.ticket,
        outDir: opts.outDir,
        maskWallet: opts.maskWallet
      }).catch(() => null);
    }
    return result;
  } catch (err) {
    const errMsg = err instanceof Error ? err.stack || err.message : String(err);
    await markStep(page, name, "fail", errMsg).catch(() => null);
    if (opts.captureCanvasOverlay) {
      await captureCanvasFrame(page, { reason: "step-fail" }).catch(() => null);
    }
    if (opts.exportOnFail !== false) {
      await captureEvidence(page, {
        mode: opts.failFormat === "data" ? "data" : "replay",
        format: opts.failFormat ?? "html",
        ticket: opts.ticket,
        title: `FAIL: ${name}`,
        outDir: opts.outDir,
        maskWallet: opts.maskWallet
      }).catch(() => null);
    }
    throw err;
  }
}

/**
 * Captures a watermarked PNG (+40px bar) and optionally an offline 4-track draggable
 * replay.html, pure-data `.repro.gz`, and self-contained redacted ZIP + jira.md.
 */
export async function captureEvidence(
  page: PlaywrightPageLike,
  opts: CaptureEvidenceOptions = {}
): Promise<PackEvidenceResult & { evidence: AgentEvidencePayload | null }> {
  const mode = opts.mode ?? (opts.format === "data" ? "data" : "bundle");
  const format = opts.format ?? (mode === "data" ? "data" : "html");
  const screenshotBuf = await page.screenshot({
    fullPage: opts.fullPage ?? false,
    type: "png"
  });

  // Capture a lightweight JPEG keyframe (~40-65 KB instead of ~300+ KB PNG) for the replay player
  let keyframeDataUrl = "";
  if (mode !== "screenshot") {
    try {
      const jpegBuf = await page.screenshot({
        fullPage: false,
        type: "jpeg",
        quality: 60
      });
      keyframeDataUrl = `data:image/jpeg;base64,${Buffer.from(jpegBuf).toString("base64")}`;
    } catch {
      keyframeDataUrl = "";
    }
  }

  const evidence = await page.evaluate(
    (evalOpts: ReproReelEvidenceOptions) => {
      const api = (
        window as unknown as {
          __REPRO_REEL__?: {
            getEvidence(o?: ReproReelEvidenceOptions): AgentEvidencePayload;
          };
        }
      ).__REPRO_REEL__;
      return api ? api.getEvidence(evalOpts) : null;
    },
    {
      ticket: opts.ticket,
      maskWallet: opts.maskWallet,
      onlyErrors: opts.onlyErrors,
      wsLimit: opts.wsLimit,
      includeRrweb: mode !== "screenshot",
      includeCanvasFrames: opts.includeCanvasFrames
    }
  );

  const packed = await packEvidenceAsync({
    screenshot: new Uint8Array(screenshotBuf),
    keyframeDataUrl,
    evidence: evidence ?? undefined,
    mode,
    format,
    ticket: opts.ticket,
    title: opts.title,
    outDir: opts.outDir,
    maskWallet: opts.maskWallet
  });

  if (opts.clearAfter) {
    await page.evaluate(() => {
      const api = (
        window as unknown as { __REPRO_REEL__?: { clear(): void } }
      ).__REPRO_REEL__;
      api?.clear();
    });
  }

  return {
    ...packed,
    evidence
  };
}
