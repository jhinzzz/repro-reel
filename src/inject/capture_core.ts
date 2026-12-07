import {
  installActionCapture,
  type ActionCaptureController
} from "../capture/action_capture";
import {
  CAPTURE_BOUNDARY_DISCLAIMER,
  formatJiraMarkdown,
  isAbnormalHttp
} from "../capture/jira_formatter";
import { CanvasFrameRing } from "../capture/canvas_overlay";
import {
  buildRedactedCurl,
  redactActionRecord,
  redactConsoleRecord,
  redactEvidenceSnapshot,
  redactHttpRecord,
  redactString,
  redactUrl,
  redactWsFrame
} from "../redact/whitelist";
import { RingBuffer } from "../shared/ring_buffer";
import { MonotonicClock } from "../shared/timeline";
import { PriorityWsBuffer } from "../shared/ws_buffer";
import {
  BUFFER_LIMITS,
  EXTENSION_VERSION,
  type ActionRecord,
  type AgentEvidencePayload,
  type CaptureEventEnvelope,
  type CaptureMode,
  type ConsoleRecord,
  type EvidenceSnapshot,
  type HttpRecord,
  type CanvasFrameRecord,
  type CanvasOverlayModeOptions,
  type CanvasOverlayModeStatus,
  type PageMeta,
  type ReproReelApi,
  type ReproReelEvidenceOptions,
  type ReproReelReportOptions,
  type ReproReelReplayOptions,
  type ReproReelStatus,
  type ReproReelTriggerOptions,
  type ReproReelTriggerResult,
  type RedactedHttpWithCurl,
  type RrwebEventLike,
  type RrwebStatus,
  type StepRecord,
  type StepStatus,
  type WsFrameRecord
} from "../shared/types";

declare global {
  interface Window {
    __reproReelHookInstalled?: boolean;
    __REPRO_REEL__?: ReproReelApi;
    __REPRO_REEL_ALLOW_ALL__?: boolean;
    __REPRO_REEL_ALLOWED_PATTERNS__?: string[];
  }
}

const CHANNEL_ATTR = "data-repro-ch";
const FALLBACK_CHANNEL = "__repro_reel_v1__";

/**
 * Ingest-time redaction options: strips 100% of non-allowlisted headers,
 * sensitive JSON/query keys, 64-hex private keys, JWTs, Bearer tokens,
 * emails, and phones BEFORE any record enters memory or postMessage.
 * Wallet address masking (default: true) is applied at read/export time
 * so both the extension toggle and `getEvidence({ maskWallet: false })` work
 * without ever retaining any credential or secret in memory.
 */
const INGEST_REDACT_OPTS = { maskWalletAddress: false } as const;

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

let seqCounter = 0;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${seqCounter}`;
}

function truncateText(input: string, maxBytes: number): { text: string; truncated: boolean } {
  if (input.length <= maxBytes) {
    return { text: input, truncated: false };
  }
  return {
    text: input.slice(0, maxBytes) + `\n...[TRUNCATED > ${maxBytes}B]`,
    truncated: true
  };
}

export function resolveAbsoluteUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrl)) {
    return rawUrl;
  }
  try {
    if (typeof window !== "undefined" && window.location?.href) {
      return new URL(rawUrl, window.location.href).href;
    }
  } catch {
    // Fallback to raw URL
  }
  return rawUrl;
}

function isBinaryOrStreamContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const ct = contentType.toLowerCase();
  return (
    ct.includes("text/event-stream") ||
    ct.includes("application/octet-stream") ||
    ct.includes("application/pdf") ||
    ct.includes("application/zip") ||
    ct.includes("application/wasm") ||
    ct.startsWith("image/") ||
    ct.startsWith("video/") ||
    ct.startsWith("audio/") ||
    ct.startsWith("font/")
  );
}

function serializeBody(body: unknown, maxBytes: number): { text?: string; truncated?: boolean } {
  if (body === null || body === undefined) return {};
  try {
    if (typeof body === "string") {
      return truncateText(body, maxBytes);
    }
    if (body instanceof URLSearchParams) {
      return truncateText(body.toString(), maxBytes);
    }
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      const entries: Record<string, string> = {};
      body.forEach((val, key) => {
        entries[key] = typeof val === "string" ? val : `[File:${val.name}]`;
      });
      return truncateText(JSON.stringify(entries), maxBytes);
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const byteLength = body instanceof ArrayBuffer ? body.byteLength : body.byteLength;
      return { text: `[Binary ${byteLength} bytes]` };
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) {
      return { text: `[Blob ${body.type || "unknown"} ${body.size} bytes]` };
    }
    if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
      return { text: "[ReadableStream]" };
    }
    return truncateText(String(body), maxBytes);
  } catch {
    return { text: "[Unserializable Body]" };
  }
}

function extractHeaders(headersInit: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  try {
    if (headersInit instanceof Headers) {
      headersInit.forEach((v, k) => {
        out[k] = v;
      });
    } else if (Array.isArray(headersInit)) {
      for (const pair of headersInit) {
        if (pair.length >= 2) {
          out[String(pair[0])] = String(pair[1]);
        }
      }
    } else if (typeof headersInit === "object") {
      for (const [k, v] of Object.entries(headersInit)) {
        if (v !== undefined) {
          out[k] = String(v);
        }
      }
    }
  } catch {
    // Ignore header extraction errors
  }
  return out;
}

function safeFormatArg(arg: unknown): string {
  try {
    if (arg instanceof Error) {
      return arg.stack || `${arg.name}: ${arg.message}`;
    }
    if (typeof arg === "string") {
      return arg;
    }
    if (typeof arg === "object" && arg !== null) {
      return JSON.stringify(arg);
    }
    return String(arg);
  } catch {
    return "[Unserializable]";
  }
}

export interface CaptureStore {
  readonly mode: CaptureMode;
  readonly startedAt: number;
  readonly clockOriginMs: number;
  readonly clock: MonotonicClock;
  readonly httpBuffer: RingBuffer<HttpRecord>;
  readonly wsBuffer: PriorityWsBuffer;
  readonly consoleBuffer: RingBuffer<ConsoleRecord>;
  readonly stepsBuffer: RingBuffer<StepRecord>;
  readonly actionsBuffer: RingBuffer<ActionRecord>;
  readonly canvasRing: CanvasFrameRing;
  isDisabled(): boolean;
  pushHttp(raw: HttpRecord): HttpRecord;
  pushWs(raw: WsFrameRecord): WsFrameRecord;
  pushConsole(raw: ConsoleRecord): ConsoleRecord;
  pushAction(raw: ActionRecord): ActionRecord;
  clear(): void;
  api: ReproReelApi;
}

export interface CreateCaptureStoreParams {
  mode: CaptureMode;
  getPageMeta: () => PageMeta;
  onClear?: () => void;
  onDisable?: () => void;
  onEnable?: () => void;
  onStep?: (step: StepRecord) => void;
  onAction?: (action: ActionRecord) => void;
  onBeforeSnapshot?: () => void;
  onSetCanvasOverlayMode?: (enabled: boolean, opts?: CanvasOverlayModeOptions) => void;
  onCaptureCanvasFrame?: (reason?: string) => Promise<CanvasFrameRecord | null>;
  getCanvasOverlayStatusExtra?: () => Partial<
    Pick<CanvasOverlayModeStatus, "hasChartContainer" | "captureMethod" | "hint">
  >;
  getRrwebStatus?: () => RrwebStatus;
  exportRrwebEvents?: () => RrwebEventLike[];
  onExportReplayHtml?: (
    snapshot: EvidenceSnapshot,
    events: RrwebEventLike[],
    opts: ReproReelReplayOptions
  ) => Promise<string>;
  onExtensionTriggerCapture?: (
    opts: ReproReelTriggerOptions
  ) => Promise<ReproReelTriggerResult>;
}

const DEFAULT_RRWEB_STATUS: RrwebStatus = {
  recording: false,
  bucketCount: 0,
  eventCount: 0,
  durationMs: 0,
  estimatedBytes: 0,
  hasFullSnapshot: false
};

/**
 * Pure, testable core store + frozen ReproReelApi builder.
 * Every record is strictly redacted at ingest before entering any buffer.
 */
export function createCaptureStore(params: CreateCaptureStoreParams): CaptureStore {
  const clock = new MonotonicClock();
  const startedAt = clock.getOriginWallMs();
  const clockOriginMs = clock.getClockOriginMs();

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

  let stepIndex = 0;
  let canvasOverlayEnabled = false;
  let canvasOverlayIntervalMs: number = BUFFER_LIMITS.CANVAS_DEFAULT_INTERVAL_MS;
  let disabled = false;

  const pushHttp = (raw: HttpRecord): HttpRecord => {
    // SECURITY IRON RULE: redact before storing in memory
    const safe = redactHttpRecord(raw, INGEST_REDACT_OPTS);
    if (!disabled) {
      httpBuffer.push(safe);
    }
    return safe;
  };

  const pushWs = (raw: WsFrameRecord): WsFrameRecord => {
    const safe = redactWsFrame(raw, INGEST_REDACT_OPTS);
    if (!disabled) {
      wsBuffer.push(safe);
    }
    return safe;
  };

  const pushConsole = (raw: ConsoleRecord): ConsoleRecord => {
    const safe = redactConsoleRecord(raw, INGEST_REDACT_OPTS);
    if (!disabled) {
      consoleBuffer.push(safe);
    }
    return safe;
  };

  const pushAction = (raw: ActionRecord): ActionRecord => {
    const safe = redactActionRecord(raw, INGEST_REDACT_OPTS);
    if (!disabled) {
      actionsBuffer.push(safe);
    }
    return safe;
  };

  const getRrweb = (): RrwebStatus => params.getRrwebStatus?.() ?? DEFAULT_RRWEB_STATUS;

  const getCanvasOverlayStatus = (): CanvasOverlayModeStatus => {
    const extra = params.getCanvasOverlayStatusExtra?.();
    const base = canvasRing.getStatus(
      canvasOverlayEnabled,
      canvasOverlayIntervalMs,
      extra?.hasChartContainer ?? canvasRing.size > 0
    );
    return {
      ...base,
      ...(extra?.captureMethod
        ? { captureMethod: extra.captureMethod }
        : params.mode === "extension"
          ? { captureMethod: "extension" as const }
          : {}),
      ...(extra?.hint ? { hint: extra.hint } : {})
    };
  };

  const markStep = (
    title: string,
    status: StepStatus = "info",
    detail?: string
  ): StepRecord => {
    params.onBeforeSnapshot?.();
    const validStatus: StepStatus =
      status === "pass" || status === "fail" || status === "warn" || status === "info"
        ? status
        : "info";
    stepIndex += 1;
    const sample = clock.now();
    const safeStep: StepRecord = {
      id: nextId("step"),
      index: stepIndex,
      title: redactString(String(title || `Step ${stepIndex}`), INGEST_REDACT_OPTS).slice(0, 200),
      status: validStatus,
      ts: sample.perfTs,
      wallTs: sample.wallTs,
      seq: sample.seq,
      ...(detail !== undefined && detail !== ""
        ? { detail: redactString(String(detail), INGEST_REDACT_OPTS).slice(0, 1000) }
        : {})
    };
    if (!disabled) {
      stepsBuffer.push(safeStep);
      params.onStep?.(safeStep);
    }
    return safeStep;
  };

  const setCanvasOverlayMode = (enabled: boolean, opts?: CanvasOverlayModeOptions): CanvasOverlayModeStatus => {
    canvasOverlayEnabled = disabled ? false : Boolean(enabled);
    if (opts && typeof opts.intervalMs === "number" && opts.intervalMs >= 500) {
      canvasOverlayIntervalMs = Math.min(10000, Math.round(opts.intervalMs));
    }
    params.onSetCanvasOverlayMode?.(canvasOverlayEnabled, { intervalMs: canvasOverlayIntervalMs });
    return getCanvasOverlayStatus();
  };

  const pushCanvasFrame = (
    frame: Omit<CanvasFrameRecord, "id"> & { id?: string }
  ): CanvasFrameRecord => {
    const record: CanvasFrameRecord = {
      ...frame,
      id: frame.id || nextId("kf"),
      seq: typeof frame.seq === "number" && Number.isFinite(frame.seq) ? frame.seq : clock.nextSeq(),
      bytes: typeof frame.bytes === "number" ? frame.bytes : Math.round((frame.dataUrl?.length || 0) * 0.75)
    };
    if (!disabled) {
      canvasRing.push(record);
    }
    return record;
  };

  const captureCanvasFrame = async (reason = "manual"): Promise<CanvasFrameRecord | null> => {
    if (disabled || !params.onCaptureCanvasFrame) {
      return null;
    }
    const frame = await params.onCaptureCanvasFrame(reason);
    if (frame && !disabled) {
      const withSeq: CanvasFrameRecord =
        typeof frame.seq === "number" && Number.isFinite(frame.seq)
          ? frame
          : { ...frame, seq: clock.nextSeq() };
      canvasRing.push(withSeq);
      return withSeq;
    }
    return frame;
  };

  const buildBaseSnapshot = (ticketId: string): EvidenceSnapshot => {
    params.onBeforeSnapshot?.();
    const now = clock.now().wallTs;
    const page = params.getPageMeta();
    const rrweb = getRrweb();
    const steps = stepsBuffer.toArray();
    const actions = actionsBuffer
      .toArray()
      .sort((a, b) => a.seq - b.seq || a.wallTs - b.wallTs || a.ts - b.ts);
    const normalizedCanvas = canvasRing.toNormalized({ clockOriginMs });
    const canvasFrames = normalizedCanvas.frames;
    return {
      version: EXTENSION_VERSION,
      capturedAt: new Date(now).toISOString(),
      capturedAtMs: now,
      ticketId: ticketId.trim() || "general",
      page,
      http: httpBuffer.toArray(),
      ws: wsBuffer.toArray(),
      console: consoleBuffer.toArray(),
      ...(steps.length > 0 ? { steps } : {}),
      ...(actions.length > 0 ? { actions } : {}),
      ...(canvasFrames.length > 0 ? { canvasFrames } : {}),
      timeline: {
        clockOriginMs,
        rrwebEnabled: rrweb.recording || rrweb.hasFullSnapshot,
        bucketCount: rrweb.bucketCount,
        eventCount: rrweb.eventCount,
        durationMs: rrweb.durationMs,
        ...(canvasFrames.length > 0 || normalizedCanvas.report.droppedCount > 0
          ? { canvasValidation: normalizedCanvas.report }
          : {})
      },
      captureScopeNote: CAPTURE_BOUNDARY_DISCLAIMER
    };
  };

  const status = (): ReproReelStatus => {
    const page = params.getPageMeta();
    const rrweb = getRrweb();
    const canvasOverlay = getCanvasOverlayStatus();
    const wsStats = wsBuffer.getStats();
    return {
      ready: true,
      disabled,
      version: EXTENSION_VERSION,
      mode: params.mode,
      url: redactUrl(page.url, { maskWalletAddress: true }),
      route: redactString(page.pathname || "/", { maskWalletAddress: true }),
      startedAt,
      counts: {
        http: httpBuffer.size,
        ws: wsStats.total,
        console: consoleBuffer.size,
        dom: rrweb.eventCount,
        steps: stepsBuffer.size,
        canvasFrames: canvasOverlay.frameCount,
        ...(actionsBuffer.size > 0 ? { actions: actionsBuffer.size } : {})
      },
      wsStats: {
        business: wsStats.business,
        market: wsStats.market,
        throttledDropped: wsStats.throttledDropped
      },
      rrweb,
      canvasOverlay,
      scopeDisclaimer: CAPTURE_BOUNDARY_DISCLAIMER
    };
  };

  const getEvidence = (opts: ReproReelEvidenceOptions = {}): AgentEvidencePayload => {
    const maskWalletAddress = opts.maskWallet !== false;
    const ticketId = (opts.ticket || "general").trim() || "general";
    const redactOpts = { maskWalletAddress };
    const snap = redactEvidenceSnapshot(buildBaseSnapshot(ticketId), redactOpts);

    const filteredHttp = opts.onlyErrors ? snap.http.filter(isAbnormalHttp) : snap.http;
    const httpWithCurl: RedactedHttpWithCurl[] = filteredHttp.map((r) => ({
      ...r,
      curl: buildRedactedCurl(r, redactOpts)
    }));

    const wsFrames =
      typeof opts.wsLimit === "number" && opts.wsLimit >= 0
        ? snap.ws.slice(-opts.wsLimit)
        : snap.ws;

    const consoleRecords = opts.onlyErrors
      ? snap.console.filter((c) => c.level !== "warn")
      : snap.console;

    const rrwebEvents = opts.includeRrweb ? params.exportRrwebEvents?.() : undefined;
    const canvasFrames =
      opts.includeCanvasFrames === false ? undefined : snap.canvasFrames;
    const actions =
      opts.includeActions === false ? undefined : snap.actions;

    return {
      version: snap.version,
      mode: params.mode,
      capturedAt: snap.capturedAt,
      capturedAtMs: snap.capturedAtMs,
      ticketId: snap.ticketId,
      meta: snap.page,
      page: snap.page,
      http: httpWithCurl,
      ws: wsFrames,
      console: consoleRecords,
      ...(snap.steps ? { steps: snap.steps } : {}),
      ...(actions ? { actions } : {}),
      ...(canvasFrames ? { canvasFrames } : {}),
      timeline: snap.timeline,
      rrwebEvents,
      scopeDisclaimer: CAPTURE_BOUNDARY_DISCLAIMER,
      captureScopeNote: CAPTURE_BOUNDARY_DISCLAIMER
    };
  };

  const formatJira = (opts: ReproReelReportOptions = {}): string => {
    const maskWalletAddress = opts.maskWallet !== false;
    const ticketId = (opts.ticket || "general").trim() || "general";
    const snap = buildBaseSnapshot(ticketId);
    return formatJiraMarkdown(snap, {
      maskWalletAddress,
      title: opts.title
    });
  };

  const clear = (): { ok: true } => {
    httpBuffer.clear();
    wsBuffer.clear();
    consoleBuffer.clear();
    stepsBuffer.clear();
    actionsBuffer.clear();
    canvasRing.clear();
    stepIndex = 0;
    params.onClear?.();
    return { ok: true };
  };

  const disable = (): { ok: true; disabled: true } => {
    disabled = true;
    canvasOverlayEnabled = false;
    httpBuffer.clear();
    wsBuffer.clear();
    consoleBuffer.clear();
    stepsBuffer.clear();
    actionsBuffer.clear();
    canvasRing.clear();
    stepIndex = 0;
    params.onSetCanvasOverlayMode?.(false, { intervalMs: canvasOverlayIntervalMs });
    params.onDisable?.();
    return { ok: true, disabled: true };
  };

  const enable = (): { ok: true; disabled: false } => {
    disabled = false;
    params.onEnable?.();
    return { ok: true, disabled: false };
  };

  const exportReplayHtml = async (
    opts: ReproReelReplayOptions = {}
  ): Promise<string> => {
    const ticketId = (opts.ticket || "general").trim() || "general";
    const snap = buildBaseSnapshot(ticketId);
    const events = params.exportRrwebEvents?.() ?? [];
    if (!params.onExportReplayHtml) {
      throw new Error("Replay HTML exporter is not configured in this capture mode");
    }
    return params.onExportReplayHtml(snap, events, {
      ...opts,
      ticket: ticketId
    });
  };

  const triggerCapture = async (
    opts: ReproReelTriggerOptions = {}
  ): Promise<ReproReelTriggerResult> => {
    const ticket = (opts.ticket || opts.caseId || "general").trim() || "general";

    if (params.mode === "extension" && params.onExtensionTriggerCapture) {
      return params.onExtensionTriggerCapture({
        ...opts,
        ticket
      });
    }

    const maskWallet = opts.maskWallet !== false;
    const evidence = getEvidence({
      ticket,
      maskWallet,
      includeRrweb: opts.mode === "replay" || opts.mode === "bundle" || opts.mode === "data"
    });
    const reportMarkdown = formatJira({ ticket, title: opts.title, maskWallet });

    return {
      ok: true,
      mode: "init-script",
      evidence,
      reportMarkdown,
      counts: {
        http: evidence.http.length,
        ws: evidence.ws.length,
        console: evidence.console.length,
        dom: evidence.rrwebEvents?.length ?? getRrweb().eventCount,
        steps: evidence.steps?.length ?? 0,
        ...(evidence.actions && evidence.actions.length > 0
          ? { actions: evidence.actions.length }
          : {}),
        canvasFrames: evidence.canvasFrames?.length ?? 0
      },
      hint: "配合 Playwright 截图 + dist/agent/pack-evidence.mjs（或 playwright-helper.mjs）生成离线可拖动 replay.html / .repro.gz、水印图与 ZIP"
    };
  };

  const api: ReproReelApi = Object.freeze({
    get disabled() {
      return disabled;
    },
    status,
    getEvidence,
    formatReport: formatJira,
    formatJira,
    clear,
    disable,
    enable,
    markStep,
    setCanvasOverlayMode,
    setChartMode: setCanvasOverlayMode,
    pushCanvasFrame,
    captureCanvasFrame,
    exportReplayHtml,
    triggerCapture
  });

  return {
    mode: params.mode,
    startedAt,
    clockOriginMs,
    clock,
    httpBuffer,
    wsBuffer,
    consoleBuffer,
    stepsBuffer,
    actionsBuffer,
    canvasRing,
    isDisabled: () => disabled,
    pushHttp,
    pushWs,
    pushConsole,
    pushAction,
    clear: () => {
      httpBuffer.clear();
      wsBuffer.clear();
      consoleBuffer.clear();
      stepsBuffer.clear();
      actionsBuffer.clear();
      canvasRing.clear();
      stepIndex = 0;
    },
    api
  };
}

function collectBrowserPageMeta(startedAt: number): PageMeta {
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
    hookInstalledAt: startedAt
  };
}

export interface InstallCaptureCoreOptions {
  getRrwebStatus?: () => RrwebStatus;
  exportRrwebEvents?: () => RrwebEventLike[];
  onClearRrweb?: () => void;
  onDisable?: () => void;
  onEnable?: () => void;
  onStep?: (step: StepRecord) => void;
  onAction?: (action: ActionRecord) => void;
  onSetCanvasOverlayMode?: (enabled: boolean, opts?: CanvasOverlayModeOptions) => void;
  onCaptureCanvasFrame?: (reason?: string) => Promise<CanvasFrameRecord | null>;
  getCanvasOverlayStatusExtra?: () => Partial<
    Pick<CanvasOverlayModeStatus, "hasChartContainer" | "captureMethod" | "hint">
  >;
  onExportReplayHtml?: (
    snapshot: EvidenceSnapshot,
    events: RrwebEventLike[],
    opts: ReproReelReplayOptions
  ) => Promise<string>;
}

export interface CspViolationInput {
  effectiveDirective?: string;
  violatedDirective?: string;
  blockedURI?: string;
  blockedURL?: string;
  disposition?: string;
  sourceFile?: string;
  lineNumber?: number;
  columnNumber?: number;
}

export function formatCspViolationRecord(
  input: CspViolationInput,
  wallTs = Date.now(),
  ts = typeof performance !== "undefined" ? performance.now() : 0
): { record: ConsoleRecord; dedupKey: string } {
  const directive = (input.effectiveDirective || input.violatedDirective || "unknown").trim();
  const rawBlocked = (input.blockedURI || input.blockedURL || "inline").trim();
  const rawSource = (input.sourceFile || "").trim();
  const disposition = (input.disposition || "enforce").trim();
  const line = typeof input.lineNumber === "number" ? input.lineNumber : 0;
  const col = typeof input.columnNumber === "number" ? input.columnNumber : 0;

  const safeBlocked = rawBlocked ? redactUrl(rawBlocked, INGEST_REDACT_OPTS) : "inline";
  const safeSourceFile = rawSource ? redactUrl(rawSource, INGEST_REDACT_OPTS) : "";
  const source = safeSourceFile
    ? line > 0
      ? `${safeSourceFile}:${line}:${col}`
      : safeSourceFile
    : undefined;

  const message = truncateText(
    `CSP [${disposition}] violated '${directive}': blocked '${safeBlocked}'${source ? ` at ${source}` : ""}`,
    4096
  ).text;

  const dedupKey = `${directive}|${safeBlocked}|${safeSourceFile}|${line}|${col}`;
  return {
    record: {
      id: nextId("csp"),
      level: "csp_violation",
      message,
      source,
      wallTs,
      ts
    },
    dedupKey
  };
}

export function installCaptureCore(
  mode: CaptureMode,
  options: InstallCaptureCoreOptions = {}
): CaptureStore | null {
  if (window.__reproReelHookInstalled || window.__REPRO_REEL__) return null;
  window.__reproReelHookInstalled = true;

  const channel = mode === "extension" ? resolveChannel() : "";
  const pendingTriggers = new Map<
    string,
    { resolve: (v: ReproReelTriggerResult) => void; timer: ReturnType<typeof setTimeout> }
  >();
  const pendingReplayHtml = new Map<
    string,
    {
      resolve: (html: string) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const pendingCanvasCapture = new Map<
    string,
    {
      resolve: (frame: CanvasFrameRecord | null) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  let actionCaptureController: ActionCaptureController | null = null;

  const store = createCaptureStore({
    mode,
    getPageMeta: () => collectBrowserPageMeta(store.startedAt),
    getRrwebStatus: options.getRrwebStatus,
    exportRrwebEvents: options.exportRrwebEvents,
    getCanvasOverlayStatusExtra: options.getCanvasOverlayStatusExtra,
    onDisable: options.onDisable,
    onEnable: options.onEnable,
    onBeforeSnapshot: () => {
      actionCaptureController?.flushPending();
    },
    onStep: (step) => {
      options.onStep?.(step);
      if (mode === "extension") {
        try {
          const envelope: CaptureEventEnvelope<"step", StepRecord> = {
            ts: step.ts,
            wallTs: step.wallTs,
            track: "step",
            payload: step
          };
          window.postMessage({ __repro: channel, envelope }, "*");
        } catch {
          // ignore
        }
      }
    },
    onSetCanvasOverlayMode: (enabled, opts) => {
      if (mode === "extension") {
        try {
          window.postMessage(
            {
              __repro: channel,
              cmd: {
                type: "SET_CANVAS_OVERLAY_MODE",
                enabled,
                intervalMs: opts?.intervalMs
              }
            },
            "*"
          );
        } catch {
          // ignore
        }
      } else {
        options.onSetCanvasOverlayMode?.(enabled, opts);
      }
    },
    onCaptureCanvasFrame:
      mode === "extension"
        ? (reason) =>
            new Promise<CanvasFrameRecord | null>((resolve) => {
              const reqId = nextId("kf");
              const timer = setTimeout(() => {
                pendingCanvasCapture.delete(reqId);
                resolve(null);
              }, 8000);
              pendingCanvasCapture.set(reqId, { resolve, timer });
              try {
                window.postMessage(
                  {
                    __repro: channel,
                    cmd: {
                      type: "CAPTURE_CANVAS_FRAME",
                      reqId,
                      reason
                    }
                  },
                  "*"
                );
              } catch {
                clearTimeout(timer);
                pendingCanvasCapture.delete(reqId);
                resolve(null);
              }
            })
        : options.onCaptureCanvasFrame,
    onClear: () => {
      options.onClearRrweb?.();
      if (mode === "extension") {
        try {
          window.postMessage(
            { __repro: channel, cmd: { type: "CLEAR_BUFFER" } },
            "*"
          );
        } catch {
          // ignore
        }
      }
    },
    onExportReplayHtml:
      mode === "extension"
        ? (_snap, _events, opts) =>
            new Promise<string>((resolve, reject) => {
              const reqId = nextId("rpl");
              const timer = setTimeout(() => {
                pendingReplayHtml.delete(reqId);
                reject(new Error("exportReplayHtml timed out waiting for extension bridge"));
              }, 20000);
              pendingReplayHtml.set(reqId, { resolve, reject, timer });
              try {
                window.postMessage(
                  {
                    __repro: channel,
                    cmd: {
                      type: "EXPORT_REPLAY_HTML",
                      reqId,
                      opts
                    }
                  },
                  "*"
                );
              } catch (err) {
                clearTimeout(timer);
                pendingReplayHtml.delete(reqId);
                reject(err instanceof Error ? err : new Error(String(err)));
              }
            })
        : options.onExportReplayHtml,
    onExtensionTriggerCapture:
      mode === "extension"
        ? (opts) =>
            new Promise<ReproReelTriggerResult>((resolve) => {
              const reqId = nextId("cap");
              const timer = setTimeout(() => {
                pendingTriggers.delete(reqId);
                resolve({
                  ok: false,
                  mode: "extension",
                  error: "triggerCapture timed out waiting for extension bridge"
                });
              }, 20000);
              pendingTriggers.set(reqId, { resolve, timer });
              try {
                window.postMessage(
                  {
                    __repro: channel,
                    cmd: {
                      type: "TRIGGER_CAPTURE",
                      reqId,
                      opts
                    }
                  },
                  "*"
                );
              } catch (err) {
                clearTimeout(timer);
                pendingTriggers.delete(reqId);
                resolve({
                  ok: false,
                  mode: "extension",
                  error: err instanceof Error ? err.message : String(err)
                });
              }
            })
        : undefined
  });

  // Expose frozen read-only window.__REPRO_REEL__ API
  try {
    Object.defineProperty(window, "__REPRO_REEL__", {
      value: store.api,
      writable: false,
      configurable: false,
      enumerable: true
    });
  } catch {
    try {
      window.__REPRO_REEL__ = store.api;
    } catch {
      // ignore
    }
  }

  // Listen for bridge responses & clear commands in extension mode
  if (mode === "extension") {
    try {
      window.addEventListener("message", (event: MessageEvent) => {
        if (event.source !== window) return;
        const data = event.data as
          | {
              __repro?: string;
              fromBridge?: boolean;
              cmd?: { type: string };
              resp?: { reqId: string; result: ReproReelTriggerResult };
              replayResp?: { reqId: string; ok: boolean; html?: string; error?: string };
              canvasResp?: { reqId: string; frame?: CanvasFrameRecord | null };
            }
          | undefined;
        if (!data || data.__repro !== channel || !data.fromBridge) return;

        if (data.cmd?.type === "CLEAR_BUFFER") {
          store.clear();
          return;
        }

        if (data.resp?.reqId) {
          const pending = pendingTriggers.get(data.resp.reqId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingTriggers.delete(data.resp.reqId);
            pending.resolve(data.resp.result);
          }
        }

        if (data.replayResp?.reqId) {
          const pending = pendingReplayHtml.get(data.replayResp.reqId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingReplayHtml.delete(data.replayResp.reqId);
            if (data.replayResp.ok && typeof data.replayResp.html === "string") {
              pending.resolve(data.replayResp.html);
            } else {
              pending.reject(
                new Error(data.replayResp.error || "Failed to export replay HTML")
              );
            }
          }
        }

        if (data.canvasResp?.reqId) {
          const pending = pendingCanvasCapture.get(data.canvasResp.reqId);
          if (pending) {
            clearTimeout(pending.timer);
            pendingCanvasCapture.delete(data.canvasResp.reqId);
            pending.resolve(data.canvasResp.frame ?? null);
          }
        }
      });
    } catch {
      // ignore
    }
  }

  const emitToBridge = <K extends "http" | "ws" | "console" | "action", P>(
    track: K,
    safePayload: P,
    ts: number,
    wallTs: number
  ): void => {
    if (mode !== "extension") return;
    try {
      const envelope: CaptureEventEnvelope<K, P> = {
        ts,
        wallTs,
        track,
        payload: safePayload
      };
      window.postMessage({ __repro: channel, envelope }, "*");
    } catch {
      // Never break host page
    }
  };

  if (mode === "extension") {
    try {
      window.postMessage(
        { __repro: channel, meta: { type: "HOOK_READY", wallTs: store.startedAt } },
        "*"
      );
    } catch {
      // ignore
    }
  }

  // 1. Hook window.fetch
  try {
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function reproPatchedFetch(
        input: RequestInfo | URL,
        init?: RequestInit
      ): Promise<Response> {
        const startSample = store.clock.now();
        const startedAt = startSample.wallTs;
        const startPerf = startSample.perfTs;
        let method = "GET";
        let url = "";
        let reqHeaders: Record<string, string> = {};
        let reqBodyInfo: { text?: string; truncated?: boolean } = {};

        try {
          if (input instanceof Request) {
            url = input.url;
            method = (init?.method || input.method || "GET").toUpperCase();
            reqHeaders = {
              ...extractHeaders(input.headers),
              ...extractHeaders(init?.headers)
            };
          } else {
            const rawUrl = typeof input === "string" ? input : input.toString();
            url = resolveAbsoluteUrl(rawUrl);
            method = (init?.method || "GET").toUpperCase();
            reqHeaders = extractHeaders(init?.headers);
          }
          if (init?.body !== undefined) {
            reqBodyInfo = serializeBody(init.body, BUFFER_LIMITS.HTTP_BODY_MAX_BYTES);
          }
        } catch {
          // Never interfere with fetch call
        }

        const promise = origFetch.apply(this, [input, init]);

        promise.then(
          (response) => {
            try {
              const durationMs = Math.round(performance.now() - startPerf);
              const resHeaders = extractHeaders(response.headers);
              const contentType = response.headers.get("content-type");
              const isOpaque =
                response.type === "opaque" || response.type === "opaqueredirect";

              const finish = (responseBody?: string, resTruncated?: boolean) => {
                const rawRecord: HttpRecord = {
                  id: nextId("fetch"),
                  source: "fetch",
                  method,
                  url,
                  requestHeaders: reqHeaders,
                  requestBody: reqBodyInfo.text,
                  status: response.status,
                  statusText: response.statusText,
                  ...(isOpaque ? { opaque: true } : {}),
                  durationMs,
                  responseHeaders: resHeaders,
                  responseBody,
                  truncated: Boolean(reqBodyInfo.truncated || resTruncated),
                  startedAt,
                  ts: startPerf
                };
                const safe = store.pushHttp(rawRecord);
                emitToBridge("http", safe, startPerf, startedAt);
              };

              if (isOpaque) {
                finish(undefined, false);
                return;
              }

              if (isBinaryOrStreamContentType(contentType)) {
                finish(`[Skipped binary/stream: ${contentType}]`, false);
                return;
              }

              const cloned = response.clone();
              cloned
                .text()
                .then((txt) => {
                  const trunc = truncateText(txt, BUFFER_LIMITS.HTTP_BODY_MAX_BYTES);
                  finish(trunc.text, trunc.truncated);
                })
                .catch(() => {
                  finish(undefined, false);
                });
            } catch {
              // Ignore telemetry errors
            }
          },
          (err: unknown) => {
            try {
              const durationMs = Math.round(performance.now() - startPerf);
              const rawRecord: HttpRecord = {
                id: nextId("fetch"),
                source: "fetch",
                method,
                url,
                requestHeaders: reqHeaders,
                requestBody: reqBodyInfo.text,
                status: 0,
                durationMs,
                responseHeaders: {},
                error: err instanceof Error ? err.message : String(err),
                truncated: Boolean(reqBodyInfo.truncated),
                startedAt,
                ts: startPerf
              };
              const safe = store.pushHttp(rawRecord);
              emitToBridge("http", safe, startPerf, startedAt);
            } catch {
              // Ignore
            }
          }
        );

        return promise;
      };
    }
  } catch {
    // Ignore fetch hook failure
  }

  // 2. Hook XMLHttpRequest
  try {
    interface ReproXhrMeta {
      method: string;
      url: string;
      headers: Record<string, string>;
      body?: string;
      bodyTruncated?: boolean;
      startedAt: number;
      startPerf: number;
    }
    const xhrMetaMap = new WeakMap<XMLHttpRequest, ReproXhrMeta>();
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function reproXhrOpen(
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ): void {
      try {
        const rawUrl = typeof url === "string" ? url : url.toString();
        const openSample = store.clock.now();
        xhrMetaMap.set(this, {
          method: String(method || "GET").toUpperCase(),
          url: resolveAbsoluteUrl(rawUrl),
          headers: {},
          startedAt: openSample.wallTs,
          startPerf: openSample.perfTs
        });
      } catch {
        // ignore
      }
      if (arguments.length <= 2) {
        return origOpen.call(this, method, url, true);
      }
      return origOpen.call(this, method, url, async ?? true, username, password);
    };

    XMLHttpRequest.prototype.setRequestHeader = function reproXhrSetHeader(
      name: string,
      value: string
    ): void {
      try {
        const meta = xhrMetaMap.get(this);
        if (meta) {
          meta.headers[name] = value;
        }
      } catch {
        // ignore
      }
      return origSetRequestHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function reproXhrSend(
      body?: Parameters<typeof origSend>[0]
    ): void {
      try {
        const meta = xhrMetaMap.get(this);
        if (meta) {
          const sendSample = store.clock.now();
          meta.startedAt = sendSample.wallTs;
          meta.startPerf = sendSample.perfTs;
          if (body !== undefined && body !== null) {
            const info = serializeBody(body, BUFFER_LIMITS.HTTP_BODY_MAX_BYTES);
            meta.body = info.text;
            meta.bodyTruncated = info.truncated;
          }

          let done = false;
          const onDone = (errorLabel?: string) => {
            if (done) return;
            done = true;
            try {
              const durationMs = Math.round(performance.now() - meta.startPerf);
              const resHeaders: Record<string, string> = {};
              try {
                const rawHeaders = this.getAllResponseHeaders();
                if (rawHeaders) {
                  for (const line of rawHeaders.trim().split(/[\r\n]+/)) {
                    const idx = line.indexOf(":");
                    if (idx > 0) {
                      const k = line.slice(0, idx).trim();
                      const v = line.slice(idx + 1).trim();
                      resHeaders[k] = v;
                    }
                  }
                }
              } catch {
                // ignore
              }

              let responseBody: string | undefined;
              let resTruncated = false;
              const ct = resHeaders["content-type"] || resHeaders["Content-Type"];
              if (isBinaryOrStreamContentType(ct)) {
                responseBody = `[Skipped binary/stream: ${ct}]`;
              } else if (this.responseType === "" || this.responseType === "text") {
                try {
                  const rawTxt = this.responseText;
                  if (rawTxt) {
                    const t = truncateText(rawTxt, BUFFER_LIMITS.HTTP_BODY_MAX_BYTES);
                    responseBody = t.text;
                    resTruncated = t.truncated;
                  }
                } catch {
                  // ignore
                }
              } else {
                responseBody = `[responseType=${this.responseType}]`;
              }

              const rawRecord: HttpRecord = {
                id: nextId("xhr"),
                source: "xhr",
                method: meta.method,
                url: meta.url,
                requestHeaders: meta.headers,
                requestBody: meta.body,
                status: this.status,
                statusText: this.statusText,
                durationMs,
                responseHeaders: resHeaders,
                responseBody,
                error: errorLabel,
                truncated: Boolean(meta.bodyTruncated || resTruncated),
                startedAt: meta.startedAt,
                ts: meta.startPerf
              };
              const safe = store.pushHttp(rawRecord);
              emitToBridge("http", safe, meta.startPerf, meta.startedAt);
            } catch {
              // ignore
            }
          };

          this.addEventListener("load", () => onDone(undefined), { once: true });
          this.addEventListener("error", () => onDone("XHR Network Error"), { once: true });
          this.addEventListener("timeout", () => onDone("XHR Timeout"), { once: true });
          this.addEventListener("abort", () => onDone("XHR Aborted"), { once: true });
        }
      } catch {
        // ignore
      }
      return origSend.call(this, body);
    };
  } catch {
    // Ignore XHR hook failure
  }

  // 3. Hook window.WebSocket (preserving static constants & prototype chain)
  try {
    const OrigWebSocket = window.WebSocket;
    if (typeof OrigWebSocket === "function") {
      const PatchedWebSocket = new Proxy(OrigWebSocket, {
        construct(target, args: [string | URL, (string | string[])?], newTarget) {
          const ws: WebSocket = Reflect.construct(target, args, newTarget);
          try {
            const socketId = nextId("ws");
            const wsUrl = typeof args[0] === "string" ? args[0] : String(args[0]);

            const emitWs = (
              kind: WsFrameRecord["kind"],
              extra: Partial<WsFrameRecord> = {}
            ) => {
              const sample = store.clock.now();
              const wallTs = sample.wallTs;
              const ts = sample.perfTs;
              const rawFrame: WsFrameRecord = {
                id: nextId("wsf"),
                socketId,
                url: wsUrl,
                kind,
                wallTs,
                ts,
                ...extra
              };
              const safe = store.pushWs(rawFrame);
              emitToBridge("ws", safe, ts, wallTs);
            };

            ws.addEventListener("open", () => {
              emitWs("open");
            });

            ws.addEventListener("message", (event: MessageEvent) => {
              try {
                const info = serializeBody(event.data, BUFFER_LIMITS.WS_PAYLOAD_MAX_BYTES);
                emitWs("message", {
                  payload: info.text,
                  truncated: info.truncated
                });
              } catch {
                // ignore
              }
            });

            ws.addEventListener("close", (event: CloseEvent) => {
              emitWs("close", {
                code: event.code,
                reason: event.reason || undefined
              });
            });

            ws.addEventListener("error", () => {
              emitWs("error");
            });

            const origSend = ws.send.bind(ws);
            ws.send = function reproWsSend(
              data: string | ArrayBufferLike | Blob | ArrayBufferView
            ): void {
              try {
                const info = serializeBody(data, BUFFER_LIMITS.WS_PAYLOAD_MAX_BYTES);
                emitWs("send", {
                  payload: info.text,
                  truncated: info.truncated
                });
              } catch {
                // ignore
              }
              return origSend(data);
            };
          } catch {
            // Never interfere with WebSocket construction
          }
          return ws;
        }
      });

      window.WebSocket = PatchedWebSocket;
    }
  } catch {
    // Ignore WebSocket hook failure
  }

  // 4. Hook console.error, console.warn, window error, unhandledrejection
  try {
    const origError = console.error;
    const origWarn = console.warn;

    console.error = function reproConsoleError(...args: unknown[]): void {
      try {
        const message = args.map(safeFormatArg).join(" ");
        const errArg = args.find((a) => a instanceof Error) as Error | undefined;
        const sample = store.clock.now();
        const wallTs = sample.wallTs;
        const ts = sample.perfTs;
        const rawRec: ConsoleRecord = {
          id: nextId("con"),
          level: "error",
          message: truncateText(message, 4096).text,
          stack: errArg?.stack ? truncateText(errArg.stack, 4096).text : undefined,
          wallTs,
          ts
        };
        const safe = store.pushConsole(rawRec);
        emitToBridge("console", safe, ts, wallTs);
      } catch {
        // ignore
      }
      return origError.apply(console, args);
    };

    console.warn = function reproConsoleWarn(...args: unknown[]): void {
      try {
        const message = args.map(safeFormatArg).join(" ");
        const sample = store.clock.now();
        const wallTs = sample.wallTs;
        const ts = sample.perfTs;
        const rawRec: ConsoleRecord = {
          id: nextId("con"),
          level: "warn",
          message: truncateText(message, 4096).text,
          wallTs,
          ts
        };
        const safe = store.pushConsole(rawRec);
        emitToBridge("console", safe, ts, wallTs);
      } catch {
        // ignore
      }
      return origWarn.apply(console, args);
    };

    window.addEventListener(
      "error",
      (event: ErrorEvent) => {
        try {
          const sample = store.clock.now();
          const wallTs = sample.wallTs;
          const ts = sample.perfTs;
          let message = event.message || "";
          let source = event.filename
            ? `${event.filename}:${event.lineno}:${event.colno}`
            : undefined;
          if (!message && event.target && event.target !== window) {
            const el = event.target as HTMLElement & { src?: string; href?: string };
            const tag = el.tagName ? el.tagName.toLowerCase() : "resource";
            const resUrl = el.src || el.href || "";
            message = `Resource load error <${tag}>${resUrl ? `: ${resUrl}` : ""}`;
            if (resUrl && !source) source = resUrl;
          }
          const rawRec: ConsoleRecord = {
            id: nextId("err"),
            level: "window_error",
            message: truncateText(message || "Window Error", 4096).text,
            stack: event.error instanceof Error ? event.error.stack : undefined,
            source,
            wallTs,
            ts
          };
          const safe = store.pushConsole(rawRec);
          emitToBridge("console", safe, ts, wallTs);
        } catch {
          // ignore
        }
      },
      { capture: true }
    );

    window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
      try {
        const sample = store.clock.now();
        const wallTs = sample.wallTs;
        const ts = sample.perfTs;
        const reason = event.reason;
        const rawRec: ConsoleRecord = {
          id: nextId("rej"),
          level: "unhandledrejection",
          message: truncateText(
            reason instanceof Error ? reason.message : safeFormatArg(reason),
            4096
          ).text,
          stack: reason instanceof Error ? reason.stack : undefined,
          wallTs,
          ts
        };
        const safe = store.pushConsole(rawRec);
        emitToBridge("console", safe, ts, wallTs);
      } catch {
        // ignore
      }
    });
  } catch {
    // Ignore console/error hook failure
  }

  // 5. Capture native browser CSP violations (securitypolicyviolation + ReportingObserver)
  try {
    const recentCsp = new Map<string, number>();
    const CSP_DEDUP_WINDOW_MS = 2000;

    const recordCsp = (input: CspViolationInput): void => {
      if (store.isDisabled()) return;
      try {
        const sample = store.clock.now();
        const wallTs = sample.wallTs;
        const ts = sample.perfTs;
        const { record, dedupKey } = formatCspViolationRecord(input, wallTs, ts);

        const lastTs = recentCsp.get(dedupKey);
        if (lastTs !== undefined && wallTs - lastTs < CSP_DEDUP_WINDOW_MS) {
          return;
        }
        recentCsp.set(dedupKey, wallTs);
        if (recentCsp.size > 100) {
          for (const [k, v] of recentCsp) {
            if (wallTs - v >= CSP_DEDUP_WINDOW_MS) recentCsp.delete(k);
          }
        }

        const safe = store.pushConsole(record);
        emitToBridge("console", safe, ts, wallTs);
      } catch {
        // ignore
      }
    };

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener(
        "securitypolicyviolation",
        (event: SecurityPolicyViolationEvent) => {
          recordCsp({
            effectiveDirective: event.effectiveDirective,
            violatedDirective: event.violatedDirective,
            blockedURI: event.blockedURI,
            disposition: event.disposition,
            sourceFile: event.sourceFile,
            lineNumber: event.lineNumber,
            columnNumber: event.columnNumber
          });
        },
        { capture: true }
      );
    }

    const globalReportingObserver = (
      window as unknown as {
        ReportingObserver?: new (
          cb: (reports: Array<{ type?: string; body?: CspViolationInput }>) => void,
          opts?: { types?: string[]; buffered?: boolean }
        ) => { observe(): void };
      }
    ).ReportingObserver;

    if (typeof globalReportingObserver === "function") {
      try {
        const observer = new globalReportingObserver(
          (reports) => {
            for (const report of reports) {
              if (report?.type === "csp-violation" && report.body) {
                recordCsp(report.body);
              }
            }
          },
          { types: ["csp-violation"], buffered: true }
        );
        observer.observe();
      } catch {
        // ReportingObserver unsupported or disallowed
      }
    }
  } catch {
    // Ignore CSP hook failure
  }

  // 6. Capture key user operations (capture-phase, Shadow DOM, same-origin iframes, SPA routes)
  try {
    actionCaptureController = installActionCapture(window, {
      clock: store.clock,
      isDisabled: () => store.isDisabled(),
      onAction: (action) => {
        const safe = store.pushAction(action);
        emitToBridge("action", safe, safe.ts, safe.wallTs);
        options.onAction?.(safe);
      }
    });
  } catch {
    // Ignore action capture failure
  }

  return store;
}
