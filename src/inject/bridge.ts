import {
  detectChartContainerRect,
  CanvasFrameRing
} from "../capture/canvas_overlay";
import { createRrwebRecorder, type RrwebRecorderController } from "../capture/rrweb_ring";
import { RingBuffer } from "../shared/ring_buffer";
import { MonotonicClock } from "../shared/timeline";
import { PriorityWsBuffer } from "../shared/ws_buffer";
import {
  BUFFER_LIMITS,
  EXTENSION_VERSION,
  type ActionRecord,
  type BridgeCounts,
  type CaptureEventEnvelope,
  type ConsoleRecord,
  type EvidenceSnapshot,
  type ExtensionConfig,
  type HttpRecord,
  type CanvasFrameRecord,
  type PageMeta,
  type ReproReelReplayOptions,
  type ReproReelTriggerOptions,
  type ReproReelTriggerResult,
  type RuntimeMessage,
  type StepRecord,
  type WsFrameRecord
} from "../shared/types";

const CHANNEL_ATTR = "data-repro-ch";
const FALLBACK_CHANNEL = "__repro_reel_v1__";
const CONFIG_STORAGE_KEY = "repro_reel_config_v1";

const CAPTURE_SCOPE_NOTE =
  "捕获范围声明：仅捕获当前主文档页面在启用插件并刷新后产生的 DOM / fetch / XHR / WebSocket / Console / 步骤书签信号；不含跨域 认证/支付 iframe，也不含插件加载/启用前已建立的 WebSocket 长连接（刷新页面即可建链捕获）。Canvas/图表默认屏蔽以保轻快，开启「画布/图表叠层模式」后将按低频裁切关键帧贴回。";

function generateRandomChannel(): string {
  try {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return (
      "repro_" +
      Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
    );
  } catch {
    return `repro_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
  }
}

function resolveChannel(): string {
  try {
    const root = document.documentElement;
    if (root) {
      const existing = root.getAttribute(CHANNEL_ATTR);
      if (existing) {
        root.removeAttribute(CHANNEL_ATTR);
        return existing;
      }
      const created = generateRandomChannel();
      root.setAttribute(CHANNEL_ATTR, created);
      return created;
    }
  } catch {
    // Fallback
  }
  return FALLBACK_CHANNEL;
}

const channel = resolveChannel();
const bridgeClock = new MonotonicClock();
const clockOriginMs = bridgeClock.getClockOriginMs();

const httpBuffer = new RingBuffer<HttpRecord>(BUFFER_LIMITS.HTTP);
const wsBuffer = new PriorityWsBuffer({
  businessCapacity: BUFFER_LIMITS.WS_BUSINESS,
  marketCapacity: BUFFER_LIMITS.WS_MARKET,
  marketThrottleMs: BUFFER_LIMITS.WS_MARKET_THROTTLE_MS
});
const consoleBuffer = new RingBuffer<ConsoleRecord>(BUFFER_LIMITS.CONSOLE);
const stepsBuffer = new RingBuffer<StepRecord>(BUFFER_LIMITS.STEPS);
const actionsBuffer = new RingBuffer<ActionRecord>(BUFFER_LIMITS.ACTIONS);
const canvasRing = new CanvasFrameRing();

let rrwebRecorder: RrwebRecorderController = createRrwebRecorder();

// K-line low-frequency cropped capture state (default: OFF for zero overhead)
let canvasOverlayEnabled = false;
let canvasOverlayIntervalMs: number = BUFFER_LIMITS.CANVAS_DEFAULT_INTERVAL_MS;
let canvasTimer: ReturnType<typeof setInterval> | null = null;
let canvasDelayTimer: ReturnType<typeof setTimeout> | null = null;
let canvasCapturing = false;
let pendingCanvasReason: string | null = null;
let lastCanvasCaptureAt = 0;
let lastActivityAt = bridgeClock.getOriginWallMs();
let canvasSeq = 0;

function markActivity(): void {
  lastActivityAt = bridgeClock.now().wallTs;
}

async function captureCanvasFrameNow(reason: string): Promise<CanvasFrameRecord | null> {
  if (typeof document === "undefined" || document.visibilityState !== "visible") {
    return null;
  }
  // Lock capture-start timestamp BEFORE async IPC & screenshot crop
  const startSample = bridgeClock.now();
  const isPriority = reason === "manual" || reason === "step";
  if (!isPriority && startSample.wallTs - lastCanvasCaptureAt < 400) {
    pendingCanvasReason = reason;
    scheduleDelayedCanvasCapture(reason, 400 - (startSample.wallTs - lastCanvasCaptureAt) + 20);
    return null;
  }
  if (canvasCapturing) {
    // Coalesce trailing capture instead of silently dropping rapid interactions
    pendingCanvasReason = isPriority ? reason : (pendingCanvasReason || reason);
    return null;
  }

  const detected = detectChartContainerRect(document, window);
  if (!detected) return null;

  canvasCapturing = true;
  lastCanvasCaptureAt = startSample.wallTs;
  try {
    const res = (await chrome.runtime.sendMessage({
      type: "REPRO_BG_CAPTURE_CANVAS_FRAME",
      rect: detected.rect,
      reason: detected.isFallback ? `${reason}:fallback` : reason,
      maxWidth: BUFFER_LIMITS.CANVAS_MAX_WIDTH,
      quality: BUFFER_LIMITS.CANVAS_JPEG_QUALITY
    } satisfies RuntimeMessage)) as
      | { ok?: boolean; dataUrl?: string; bytes?: number }
      | undefined;

    if (res?.ok && res.dataUrl) {
      canvasSeq += 1;
      const frame: CanvasFrameRecord = {
        id: `cf-${startSample.wallTs.toString(36)}-${canvasSeq}`,
        ts: startSample.wallTs,
        captureStartedAt: startSample.wallTs,
        perfTs: startSample.perfTs,
        seq: startSample.seq,
        rect: detected.rect,
        dataUrl: res.dataUrl,
        bytes: typeof res.bytes === "number" ? res.bytes : Math.round(res.dataUrl.length * 0.75),
        reason: detected.isFallback ? `${reason}:fallback` : reason
      };
      canvasRing.push(frame);
      return frame;
    }
    return null;
  } catch {
    return null;
  } finally {
    canvasCapturing = false;
    if (pendingCanvasReason && canvasOverlayEnabled) {
      const nextReason = pendingCanvasReason;
      pendingCanvasReason = null;
      scheduleDelayedCanvasCapture(nextReason, 120);
    }
  }
}

function scheduleDelayedCanvasCapture(reason: string, delayMs = 250): void {
  if (!canvasOverlayEnabled) return;
  if (canvasDelayTimer) clearTimeout(canvasDelayTimer);
  canvasDelayTimer = setTimeout(() => {
    canvasDelayTimer = null;
    void captureCanvasFrameNow(reason);
  }, delayMs);
}

function setCanvasOverlayEnabled(enabled: boolean, intervalMs?: number): void {
  canvasOverlayEnabled = Boolean(enabled);
  if (typeof intervalMs === "number" && intervalMs >= 500) {
    canvasOverlayIntervalMs = Math.min(10000, Math.round(intervalMs));
  }
  if (canvasTimer) {
    clearInterval(canvasTimer);
    canvasTimer = null;
  }
  if (canvasDelayTimer) {
    clearTimeout(canvasDelayTimer);
    canvasDelayTimer = null;
  }
  pendingCanvasReason = null;
  if (canvasOverlayEnabled) {
    markActivity();
    void captureCanvasFrameNow("enable");
    canvasTimer = setInterval(() => {
      if (!canvasOverlayEnabled || document.visibilityState !== "visible") return;
      // Only capture periodically when page is active (within 30s of activity or <2 frames)
      if (canvasRing.size < 2 || bridgeClock.now().wallTs - lastActivityAt <= 30_000) {
        void captureCanvasFrameNow("interval");
      }
    }, canvasOverlayIntervalMs);
  }
}

function getCanvasOverlayStatus() {
  const detected = detectChartContainerRect(document, window);
  return {
    ...canvasRing.getStatus(
      canvasOverlayEnabled,
      canvasOverlayIntervalMs,
      Boolean(detected && !detected.isFallback)
    ),
    captureMethod: "extension" as const
  };
}

// Track user interactions for smart K-line frame capture (+250ms after interaction)
try {
  const onInteraction = () => {
    markActivity();
    if (canvasOverlayEnabled) {
      scheduleDelayedCanvasCapture("interaction", 250);
    }
  };
  window.addEventListener("click", onInteraction, { capture: true, passive: true });
  window.addEventListener("pointerdown", markActivity, { capture: true, passive: true });
  window.addEventListener("keydown", markActivity, { capture: true, passive: true });
  window.addEventListener("wheel", markActivity, { capture: true, passive: true });
} catch {
  // ignore
}

// Start recording immediately so early bootstrap interactions are never missed,
// then reconcile with persisted user settings asynchronously.
rrwebRecorder.start();

void (async () => {
  try {
    const data = await chrome.storage.local.get(CONFIG_STORAGE_KEY);
    const cfg = data[CONFIG_STORAGE_KEY] as Partial<ExtensionConfig> | undefined;
    if (cfg?.rrwebEnabled === false) {
      rrwebRecorder.stop();
      rrwebRecorder.clear();
    } else if (Array.isArray(cfg?.customBlockSelectors) && cfg.customBlockSelectors.length > 0) {
      rrwebRecorder.stop();
      rrwebRecorder = createRrwebRecorder({
        extraBlockSelectors: cfg.customBlockSelectors
      });
      rrwebRecorder.start();
    }
    if (cfg?.canvasOverlayEnabled === true) {
      setCanvasOverlayEnabled(true, cfg.canvasOverlayIntervalMs);
    }
  } catch {
    if (!rrwebRecorder.isRecording()) {
      rrwebRecorder.start();
    }
  }
})();

let hookInstalledAt: number | undefined;

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as
    | {
        __repro?: string;
        fromBridge?: boolean;
        meta?: { type: string; wallTs?: number };
        cmd?: {
          type: string;
          reqId?: string;
          enabled?: boolean;
          intervalMs?: number;
          reason?: string;
          opts?: ReproReelTriggerOptions | ReproReelReplayOptions;
        };
        envelope?: CaptureEventEnvelope<"http" | "ws" | "console" | "step" | "action", unknown>;
      }
    | undefined;

  if (!data || data.__repro !== channel || data.fromBridge) return;

  if (data.meta?.type === "HOOK_READY") {
    hookInstalledAt = data.meta.wallTs ?? bridgeClock.now().wallTs;
    return;
  }

  if (data.cmd?.type === "CLEAR_BUFFER") {
    httpBuffer.clear();
    wsBuffer.clear();
    consoleBuffer.clear();
    stepsBuffer.clear();
    actionsBuffer.clear();
    canvasRing.clear();
    rrwebRecorder.clear();
    return;
  }

  if (data.cmd?.type === "SET_CANVAS_OVERLAY_MODE") {
    setCanvasOverlayEnabled(Boolean(data.cmd.enabled), data.cmd.intervalMs);
    return;
  }

  if (data.cmd?.type === "CAPTURE_CANVAS_FRAME" && data.cmd.reqId) {
    const reqId = data.cmd.reqId;
    void captureCanvasFrameNow(data.cmd.reason || "manual").then((frame) => {
      window.postMessage(
        { __repro: channel, fromBridge: true, canvasResp: { reqId, frame } },
        "*"
      );
    });
    return;
  }

  if (data.cmd?.type === "TRIGGER_CAPTURE" && data.cmd.reqId) {
    const reqId = data.cmd.reqId;
    const opts = (data.cmd.opts ?? {}) as ReproReelTriggerOptions;
    const captureMode =
      opts.mode === "screenshot"
        ? "screenshot"
        : opts.mode === "replay"
          ? "replay"
          : opts.mode === "data"
            ? "data"
            : "bundle";
    const ticketId = (opts.ticket || opts.caseId || "general").trim() || "general";

    const msg: RuntimeMessage =
      captureMode === "screenshot"
        ? { type: "REPRO_BG_CAPTURE_SCREENSHOT", ticketId }
        : captureMode === "replay"
          ? {
              type: "REPRO_BG_CAPTURE_REPLAY",
              ticketId,
              title: opts.title,
              maskWallet: opts.maskWallet
            }
          : captureMode === "data"
            ? {
                type: "REPRO_BG_CAPTURE_DATA",
                ticketId,
                title: opts.title,
                maskWallet: opts.maskWallet
              }
            : {
                type: "REPRO_BG_CAPTURE_BUNDLE",
                ticketId,
                title: opts.title,
                maskWallet: opts.maskWallet
              };

    void chrome.runtime
      .sendMessage(msg)
      .then((res: Record<string, unknown> | undefined) => {
        const result: ReproReelTriggerResult = res?.ok
          ? {
              ok: true,
              mode: "extension",
              filename: res.filename as string | undefined,
              width: res.width as number | undefined,
              height: res.height as number | undefined,
              sizeBytes: res.sizeBytes as number | undefined,
              reportMarkdown: res.reportMarkdown as string | undefined,
              counts: res.counts as
                | {
                    http: number;
                    ws: number;
                    console: number;
                    dom?: number;
                    steps?: number;
                    canvasFrames?: number;
                  }
                | undefined
            }
          : {
              ok: false,
              mode: "extension",
              error: (res?.error as string) || "Extension capture failed"
            };
        window.postMessage(
          { __repro: channel, fromBridge: true, resp: { reqId, result } },
          "*"
        );
      })
      .catch((err: unknown) => {
        const result: ReproReelTriggerResult = {
          ok: false,
          mode: "extension",
          error: err instanceof Error ? err.message : String(err)
        };
        window.postMessage(
          { __repro: channel, fromBridge: true, resp: { reqId, result } },
          "*"
        );
      });
    return;
  }

  if (data.cmd?.type === "EXPORT_REPLAY_HTML" && data.cmd.reqId) {
    const reqId = data.cmd.reqId;
    const opts = (data.cmd.opts ?? {}) as ReproReelReplayOptions;
    const msg: RuntimeMessage = {
      type: "REPRO_BG_EXPORT_REPLAY_HTML",
      ticketId: (opts.ticket || "general").trim() || "general",
      title: opts.title,
      screenshotDataUrl: opts.screenshotDataUrl,
      maskWallet: opts.maskWallet
    };

    void chrome.runtime
      .sendMessage(msg)
      .then((res: Record<string, unknown> | undefined) => {
        window.postMessage(
          {
            __repro: channel,
            fromBridge: true,
            replayResp: {
              reqId,
              ok: Boolean(res?.ok),
              html: res?.html as string | undefined,
              error: res?.error as string | undefined
            }
          },
          "*"
        );
      })
      .catch((err: unknown) => {
        window.postMessage(
          {
            __repro: channel,
            fromBridge: true,
            replayResp: {
              reqId,
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            }
          },
          "*"
        );
      });
    return;
  }

  const env = data.envelope;
  if (!env) return;

  if (env.track === "http") {
    httpBuffer.push(env.payload as HttpRecord);
  } else if (env.track === "ws") {
    wsBuffer.push(env.payload as WsFrameRecord);
  } else if (env.track === "console") {
    consoleBuffer.push(env.payload as ConsoleRecord);
  } else if (env.track === "step") {
    stepsBuffer.push(env.payload as StepRecord);
    if (canvasOverlayEnabled) {
      scheduleDelayedCanvasCapture("step", 250);
    }
  } else if (env.track === "action") {
    actionsBuffer.push(env.payload as ActionRecord);
    markActivity();
    if (canvasOverlayEnabled) {
      scheduleDelayedCanvasCapture("interaction", 250);
    }
  }
});

function collectPageMeta(): PageMeta {
  return {
    url: window.location.href,
    origin: window.location.origin,
    hostname: window.location.hostname,
    pathname: window.location.pathname,
    title: document.title || "",
    userAgent: navigator.userAgent,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1
    },
    hookInstalledAt
  };
}

chrome.runtime.onMessage.addListener(
  (
    msg: RuntimeMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "REPRO_PING") {
      const counts: BridgeCounts = {
        active: true,
        http: httpBuffer.size,
        ws: wsBuffer.size,
        console: consoleBuffer.size,
        steps: stepsBuffer.size,
        ...(actionsBuffer.size > 0 ? { actions: actionsBuffer.size } : {}),
        hookInstalledAt,
        rrweb: rrwebRecorder.getStatus(),
        canvasOverlay: getCanvasOverlayStatus()
      };
      sendResponse(counts);
      return false;
    }

    if (msg.type === "REPRO_TOGGLE_RRWEB") {
      if (msg.enabled) {
        rrwebRecorder.start();
      } else {
        rrwebRecorder.stop();
      }
      sendResponse({ ok: true, rrweb: rrwebRecorder.getStatus() });
      return false;
    }

    if (msg.type === "REPRO_TOGGLE_CANVAS_OVERLAY") {
      setCanvasOverlayEnabled(msg.enabled, msg.intervalMs);
      sendResponse({ ok: true, canvasOverlay: getCanvasOverlayStatus() });
      return false;
    }

    if (msg.type === "REPRO_GET_EVIDENCE") {
      const now = bridgeClock.now().wallTs;
      const rrwebStatus = rrwebRecorder.getStatus();
      const rrwebEvents = msg.includeRrweb ? rrwebRecorder.exportEvents() : undefined;
      const steps = stepsBuffer.toArray();
      const actions = actionsBuffer
        .toArray()
        .sort((a, b) => a.seq - b.seq || a.wallTs - b.wallTs || a.ts - b.ts);
      const normalizedCanvas = canvasRing.toNormalized({ clockOriginMs });
      const canvasFrames = normalizedCanvas.frames;
      const snapshot: EvidenceSnapshot = {
        version: EXTENSION_VERSION,
        capturedAt: new Date(now).toISOString(),
        capturedAtMs: now,
        ticketId: "general",
        page: collectPageMeta(),
        http: httpBuffer.toArray(),
        ws: wsBuffer.toArray(),
        console: consoleBuffer.toArray(),
        ...(steps.length > 0 ? { steps } : {}),
        ...(actions.length > 0 ? { actions } : {}),
        ...(canvasFrames.length > 0 ? { canvasFrames } : {}),
        timeline: {
          clockOriginMs,
          rrwebEnabled: rrwebStatus.recording || rrwebStatus.hasFullSnapshot,
          bucketCount: rrwebStatus.bucketCount,
          eventCount: rrwebStatus.eventCount,
          durationMs: rrwebStatus.durationMs,
          ...(normalizedCanvas.report.totalInput > 0
            ? { canvasValidation: normalizedCanvas.report }
            : {})
        },
        rrwebEvents,
        captureScopeNote: CAPTURE_SCOPE_NOTE
      };
      sendResponse(snapshot);
      return false;
    }

    if (msg.type === "REPRO_CLEAR_BUFFER") {
      httpBuffer.clear();
      wsBuffer.clear();
      consoleBuffer.clear();
      stepsBuffer.clear();
      actionsBuffer.clear();
      canvasRing.clear();
      rrwebRecorder.clear();
      // Keep main_hook in-page buffer synchronized
      try {
        window.postMessage(
          { __repro: channel, fromBridge: true, cmd: { type: "CLEAR_BUFFER" } },
          "*"
        );
      } catch {
        // ignore
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  }
);
