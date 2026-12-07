import { CAPTURE_BOUNDARY_DISCLAIMER } from "../capture/jira_formatter";
import { captureCanvasOverlayFrame } from "../capture/canvas_capture";
import { detectChartContainerRect } from "../capture/canvas_overlay";
import { createRrwebRecorder } from "../capture/rrweb_ring";
import { installCaptureCore } from "../inject/capture_core";
import { buildReplayCapsuleHtml } from "../player/capsule_builder";
import { redactString, redactUrl } from "../redact/whitelist";
import {
  DEFAULT_ALLOWED_PATTERNS,
  isUrlAllowed,
  normalizeToMatchPattern
} from "../shared/domain_matcher";
import {
  BUFFER_LIMITS,
  EXTENSION_VERSION,
  type CanvasCaptureMethod,
  type ReproReelApi,
  type ReproReelStatus
} from "../shared/types";

export const REPRO_REEL_DISABLED_KEY = "__repro_reel_disabled__";

function readDisabledFlag(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(REPRO_REEL_DISABLED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDisabledFlag(disabled: boolean): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (disabled) {
      sessionStorage.setItem(REPRO_REEL_DISABLED_KEY, "1");
    } else {
      sessionStorage.removeItem(REPRO_REEL_DISABLED_KEY);
    }
  } catch {
    // Ignore restricted sessionStorage environments
  }
}

export function resolveAllowedPatterns(win: Window): string[] {
  const patterns = [...DEFAULT_ALLOWED_PATTERNS];
  const extra = win.__REPRO_REEL_ALLOWED_PATTERNS__;
  if (Array.isArray(extra)) {
    for (const raw of extra) {
      if (typeof raw !== "string") continue;
      const normalized = normalizeToMatchPattern(raw);
      if (normalized && !patterns.includes(normalized)) {
        patterns.push(normalized);
      }
    }
  }
  return patterns;
}

/**
 * Gatekeeper for init-script execution:
 * 1. Top-level window only (prevents rrweb recursion in hidden/about:blank iframes)
 * 2. http:/https: protocol only
 * 3. Pre-rrweb re-entry guard (prevents duplicate rrweb instances on double addInitScript)
 * 4. Domain allowlist (with __REPRO_REEL_ALLOW_ALL__ / __REPRO_REEL_ALLOWED_PATTERNS__ escape hatches)
 */
export function shouldInitAgentCapture(win: Window | undefined): boolean {
  if (!win || typeof win.location === "undefined") return false;
  if (win !== win.top) return false;
  if (win.location.protocol !== "http:" && win.location.protocol !== "https:") return false;
  if (win.__reproReelHookInstalled || win.__REPRO_REEL__) return false;

  if (win.__REPRO_REEL_ALLOW_ALL__ === true) return true;
  const patterns = resolveAllowedPatterns(win);
  return isUrlAllowed(win.location.href, patterns);
}

function mountDisabledStub(onEnableRequest: () => void): void {
  const buildDisabledStatus = (): ReproReelStatus => ({
    ready: true,
    disabled: true,
    version: EXTENSION_VERSION,
    mode: "init-script",
    url: redactUrl(window.location.href, { maskWalletAddress: true }),
    route: redactString(window.location.pathname || "/", { maskWalletAddress: true }),
    startedAt: 0,
    counts: {
      http: 0,
      ws: 0,
      console: 0,
      dom: 0,
      steps: 0,
      canvasFrames: 0
    },
    wsStats: {
      business: 0,
      market: 0,
      throttledDropped: 0
    },
    rrweb: {
      recording: false,
      bucketCount: 0,
      eventCount: 0,
      durationMs: 0,
      estimatedBytes: 0,
      hasFullSnapshot: false
    },
    canvasOverlay: {
      enabled: false,
      intervalMs: BUFFER_LIMITS.CANVAS_DEFAULT_INTERVAL_MS,
      frameCount: 0,
      totalBytes: 0,
      hasChartContainer: false,
      captureMethod: "canvas"
    },
    scopeDisclaimer: CAPTURE_BOUNDARY_DISCLAIMER
  });

  const stub: Partial<ReproReelApi> = Object.freeze({
    disabled: true,
    status: buildDisabledStatus,
    disable: () => {
      writeDisabledFlag(true);
      return { ok: true as const, disabled: true as const };
    },
    enable: () => {
      writeDisabledFlag(false);
      try {
        delete (window as unknown as Record<string, unknown>).__REPRO_REEL__;
      } catch {
        // ignore
      }
      onEnableRequest();
      return { ok: true as const, disabled: false as const };
    }
  });

  try {
    Object.defineProperty(window, "__REPRO_REEL__", {
      value: stub,
      writable: false,
      configurable: true,
      enumerable: true
    });
  } catch {
    try {
      window.__REPRO_REEL__ = stub as ReproReelApi;
    } catch {
      // ignore
    }
  }
}

function activateInitScript(): void {
  if (window.__reproReelHookInstalled || window.__REPRO_REEL__) return;

  const rrwebRecorder = createRrwebRecorder();
  rrwebRecorder.start();

  let canvasTimer: ReturnType<typeof setInterval> | null = null;
  let canvasDelayTimer: ReturnType<typeof setTimeout> | null = null;
  let canvasEnabled = false;
  let canvasCapturing = false;
  let pendingCanvasReason: string | null = null;
  let lastCaptureMethod: CanvasCaptureMethod = "canvas";
  let lastCanvasHint: string | undefined;

  const stopCanvasTimer = (): void => {
    if (canvasTimer) {
      clearInterval(canvasTimer);
      canvasTimer = null;
    }
    if (canvasDelayTimer) {
      clearTimeout(canvasDelayTimer);
      canvasDelayTimer = null;
    }
    pendingCanvasReason = null;
  };

  let storeRef: ReturnType<typeof installCaptureCore> = null;

  const scheduleDelayedCanvasCapture = (reason: string, delayMs = 250): void => {
    if (!canvasEnabled || storeRef?.isDisabled()) return;
    if (canvasDelayTimer) clearTimeout(canvasDelayTimer);
    canvasDelayTimer = setTimeout(() => {
      canvasDelayTimer = null;
      void storeRef?.api.captureCanvasFrame(reason);
    }, delayMs);
  };

  const captureCanvasOnce = async (reason = "manual") => {
    if (canvasCapturing) {
      pendingCanvasReason = reason;
      return null;
    }
    canvasCapturing = true;
    try {
      const res = captureCanvasOverlayFrame(document, window, {
        reason,
        maxWidth: BUFFER_LIMITS.CANVAS_COMPOSITE_MAX_WIDTH,
        quality: BUFFER_LIMITS.CANVAS_JPEG_QUALITY,
        clock: storeRef?.clock
      });
      lastCaptureMethod = res.captureMethod;
      lastCanvasHint = res.hint;
      return res.frame;
    } finally {
      canvasCapturing = false;
      if (pendingCanvasReason && canvasEnabled && !storeRef?.isDisabled()) {
        const nextReason = pendingCanvasReason;
        pendingCanvasReason = null;
        scheduleDelayedCanvasCapture(nextReason, 120);
      }
    }
  };

  const store = installCaptureCore("init-script", {
    getRrwebStatus: () => rrwebRecorder.getStatus(),
    exportRrwebEvents: () => rrwebRecorder.exportEvents(),
    onClearRrweb: () => rrwebRecorder.clear(),
    onDisable: () => {
      canvasEnabled = false;
      stopCanvasTimer();
      rrwebRecorder.stop();
      rrwebRecorder.clear();
      writeDisabledFlag(true);
    },
    onEnable: () => {
      writeDisabledFlag(false);
      rrwebRecorder.start();
    },
    onStep: () => {
      if (canvasEnabled) {
        scheduleDelayedCanvasCapture("step", 200);
      }
    },
    onAction: () => {
      if (canvasEnabled) {
        scheduleDelayedCanvasCapture("interaction", 250);
      }
    },
    onSetCanvasOverlayMode: (enabled, opts) => {
      canvasEnabled = Boolean(enabled);
      stopCanvasTimer();
      if (!canvasEnabled) return;
      const intervalMs = opts?.intervalMs ?? BUFFER_LIMITS.CANVAS_DEFAULT_INTERVAL_MS;
      void store?.api.captureCanvasFrame("enable");
      canvasTimer = setInterval(() => {
        if (store?.isDisabled()) {
          stopCanvasTimer();
          return;
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          return;
        }
        void store?.api.captureCanvasFrame("interval");
      }, intervalMs);
    },
    onCaptureCanvasFrame: captureCanvasOnce,
    getCanvasOverlayStatusExtra: () => {
      const detected = detectChartContainerRect(document, window);
      return {
        hasChartContainer: Boolean(detected && !detected.isFallback),
        captureMethod: lastCaptureMethod,
        ...(lastCanvasHint ? { hint: lastCanvasHint } : {})
      };
    },
    onExportReplayHtml: async (snapshot, events, opts) => {
      const res = await buildReplayCapsuleHtml(snapshot, events, {
        maskWalletAddress: opts.maskWallet !== false,
        title: opts.title,
        keyframeDataUrl: opts.screenshotDataUrl
      });
      return res.html;
    }
  });
  storeRef = store;
}

export function initAgentCapture(): void {
  if (typeof window === "undefined") return;
  if (!shouldInitAgentCapture(window)) return;

  if (readDisabledFlag()) {
    mountDisabledStub(() => activateInitScript());
    return;
  }

  activateInitScript();
}

initAgentCapture();
