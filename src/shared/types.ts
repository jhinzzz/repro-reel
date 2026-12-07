/**
 * Shared types & unified Event Envelope for ReproReel v1.0.0.
 *
 * Offline 4-track web bug & replay recorder (DOM + Network + WebSocket + Console + Canvas)
 * for humans & AI browser agents.
 */

export const EXTENSION_VERSION = "1.0.0";

export const BUFFER_LIMITS = {
  HTTP: 30,
  WS: 200,
  WS_BUSINESS: 120,
  WS_MARKET: 80,
  WS_MARKET_THROTTLE_MS: 1000,
  CONSOLE: 40,
  STEPS: 200,
  ACTIONS: 200,
  CANVAS_MAX_FRAMES: 20,
  CANVAS_MAX_TOTAL_BYTES: 460 * 1024, // ~460 KB budget
  CANVAS_WINDOW_MS: 32_000,
  CANVAS_DEFAULT_INTERVAL_MS: 1500,
  CANVAS_MAX_WIDTH: 960,
  CANVAS_COMPOSITE_MAX_WIDTH: 800,
  CANVAS_JPEG_QUALITY: 0.62,
  HTTP_BODY_MAX_BYTES: 32 * 1024, // 32KB
  WS_PAYLOAD_MAX_BYTES: 8 * 1024, // 8KB
  RRWEB_MAX_BUCKETS: 3,
  RRWEB_CHECKOUT_MS: 10_000
} as const;

export type EventTrack = "http" | "ws" | "console" | "dom" | "step" | "action";

export interface CaptureEventEnvelope<K extends EventTrack, P> {
  /** Monotonic timestamp in ms (performance.now()) for timeline sync */
  ts: number;
  /** Wall clock timestamp in ms (Date.now()) */
  wallTs: number;
  /** Event track identifier */
  track: K;
  /** Event-specific payload */
  payload: P;
}

export interface HttpRecord {
  id: string;
  source: "fetch" | "xhr";
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  status: number;
  statusText?: string;
  /** True when fetch response.type is "opaque" or "opaqueredirect" (no-cors, status is always 0 by spec) */
  opaque?: boolean;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody?: string;
  error?: string;
  truncated?: boolean;
  /** Wall-clock timestamp when request started */
  startedAt: number;
  /** Monotonic timestamp (performance.now()) */
  ts: number;
}

export type WsEventKind = "open" | "send" | "message" | "close" | "error";

export interface WsFrameRecord {
  id: string;
  socketId: string;
  url: string;
  kind: WsEventKind;
  payload?: string;
  code?: number;
  reason?: string;
  truncated?: boolean;
  wallTs: number;
  ts: number;
}

export type ConsoleLevel =
  | "error"
  | "warn"
  | "window_error"
  | "unhandledrejection"
  | "csp_violation";

export interface ConsoleRecord {
  id: string;
  level: ConsoleLevel;
  message: string;
  stack?: string;
  source?: string;
  wallTs: number;
  ts: number;
}

export type StepStatus = "pass" | "fail" | "warn" | "info";

export interface StepRecord {
  id: string;
  index: number;
  title: string;
  status: StepStatus;
  /** Monotonic timestamp (performance.now()) */
  ts: number;
  /** Wall-clock timestamp (Date.now()) aligned with rrweb event.timestamp */
  wallTs: number;
  /** Monotonic per-session sequence number for deterministic tie-breaking */
  seq?: number;
  detail?: string;
}

export type ActionKind =
  | "click"
  | "dblclick"
  | "pointerdown"
  | "keydown"
  | "input"
  | "change"
  | "submit"
  | "route_change"
  | "touchstart";

export interface ActionTargetMeta {
  tag: string;
  id?: string;
  role?: string;
  testId?: string;
  name?: string;
  type?: string;
  label?: string;
  selector?: string;
  inShadowDom?: boolean;
  inIframe?: boolean;
}

export interface ActionRecord {
  id: string;
  kind: ActionKind;
  /** Monotonic timestamp (performance.now()) */
  ts: number;
  /** Monotonically non-decreasing wall-clock timestamp aligned with rrweb timeline */
  wallTs: number;
  /** Strictly increasing per-session sequence number */
  seq: number;
  target?: ActionTargetMeta;
  /** Key / shortcut (for keydown) */
  key?: string;
  /** Redacted or masked value summary (for input/change) */
  value?: string;
  /** Redacted URL (for route_change) */
  url?: string;
  /** Optional click/pointer viewport coordinates */
  x?: number;
  y?: number;
  /** Optional extra redacted detail */
  detail?: string;
}

export interface TimelineCorrection {
  originalTs: number;
  reason: string;
}

export type TimelineAnomalyKind =
  | "invalid_timestamp"
  | "clock_skew"
  | "out_of_order"
  | "backward_jump"
  | "duplicate_timestamp"
  | "out_of_bounds"
  | "invalid_frame";

export interface TimelineAnomaly {
  kind: TimelineAnomalyKind;
  index: number;
  frameId?: string;
  originalTs?: number;
  correctedTs?: number;
  detail: string;
}

export interface TimelineValidationReport {
  valid: boolean;
  totalInput: number;
  totalOutput: number;
  droppedCount: number;
  correctedCount: number;
  reorderedCount: number;
  anomalies: TimelineAnomaly[];
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
  viewportW: number;
  viewportH: number;
}

export interface CanvasFrameRecord {
  id: string;
  /** Wall-clock timestamp (Date.now()) aligned with rrweb event.timestamp (locked at capture start) */
  ts: number;
  /** Monotonic timestamp (performance.now()) locked at capture start */
  perfTs?: number;
  /** Strictly increasing per-session sequence number */
  seq?: number;
  /** Wall-clock timestamp when frame capture was initiated (before async IPC/encode) */
  captureStartedAt?: number;
  /** Traceable metadata if the timeline validator auto-corrected this frame */
  timelineCorrection?: TimelineCorrection;
  /** Canvas / chart bounding rect in viewport CSS pixels */
  rect: CanvasRect;
  /** Cropped lightweight JPEG/WebP Data URL */
  dataUrl: string;
  /** Approximate decoded image byte length */
  bytes: number;
  /** Trigger reason (interval, interaction, step, manual, fallback) */
  reason?: string;
}

export interface CanvasOverlayModeOptions {
  intervalMs?: number;
}

export type CanvasCaptureMethod = "canvas" | "extension" | "external-required";

export interface CanvasOverlayModeStatus {
  enabled: boolean;
  intervalMs: number;
  frameCount: number;
  totalBytes: number;
  hasChartContainer: boolean;
  captureMethod?: CanvasCaptureMethod;
  hint?: string;
}

export interface PageMeta {
  url: string;
  origin: string;
  hostname: string;
  pathname: string;
  title: string;
  userAgent: string;
  viewport: {
    width: number;
    height: number;
    devicePixelRatio: number;
  };
  hookInstalledAt?: number;
}

/** Minimal structural typing for rrweb 2.x serialized events */
export interface RrwebEventLike {
  type: number;
  data: unknown;
  timestamp: number;
  delay?: number;
}

export interface RrwebStatus {
  recording: boolean;
  bucketCount: number;
  eventCount: number;
  durationMs: number;
  estimatedBytes: number;
  hasFullSnapshot: boolean;
}

export interface EvidenceSnapshot {
  version: string;
  capturedAt: string;
  capturedAtMs: number;
  ticketId: string;
  page: PageMeta;
  http: HttpRecord[];
  ws: WsFrameRecord[];
  console: ConsoleRecord[];
  /** Test step bookmarks from markStep() */
  steps?: StepRecord[];
  /** Captured key user interactions (click/pointerdown/keydown/input/change/submit/route_change) */
  actions?: ActionRecord[];
  /** Low-frequency cropped Canvas / Chart overlay frames */
  canvasFrames?: CanvasFrameRecord[];
  /** Timeline & rrweb 3-bucket metadata */
  timeline?: {
    clockOriginMs: number;
    rrwebEnabled: boolean;
    bucketCount?: number;
    eventCount?: number;
    durationMs?: number;
    canvasValidation?: TimelineValidationReport;
    rrwebValidation?: TimelineValidationReport;
  };
  /** Optional rrweb events when exported together for offline replay */
  rrwebEvents?: RrwebEventLike[];
  captureScopeNote: string;
}

export interface RedactOptions {
  maskWalletAddress: boolean;
}

export interface ExtensionConfig {
  /** Valid Chrome MV3 match patterns (e.g. "*://localhost/*", "*://*.example.com/*") */
  allowedPatterns: string[];
  /** Whether to mask 0x 40-hex wallet addresses (default: true) */
  maskWalletAddress: boolean;
  /** Whether 30s rrweb Time Machine recording is enabled on allowlisted sites (default: true) */
  rrwebEnabled: boolean;
  /** Whether low-frequency cropped Canvas / Chart Overlay capture is enabled (default: false) */
  canvasOverlayEnabled?: boolean;
  /** Canvas / Chart Overlay capture interval in ms (default: 1500) */
  canvasOverlayIntervalMs?: number;
  /** Optional user-configured extra CSS block selectors for rrweb */
  customBlockSelectors?: string[];
  /** Remembered issue / ticket / test case ID */
  lastTicketId: string;
  /** Default patterns already seeded, so new defaults auto-merge once on upgrade */
  seededDefaults?: string[];
}

export interface LocalUsageStats {
  weekKey: string; // e.g. "2026-W49"
  weeklyScreenshots: number;
  weeklyBundles: number;
  weeklyReplays: number;
  totalScreenshots: number;
  totalBundles: number;
  totalReplays: number;
}

export interface BridgeCounts {
  active: boolean;
  http: number;
  ws: number;
  console: number;
  steps?: number;
  actions?: number;
  hookInstalledAt?: number;
  rrweb?: RrwebStatus;
  canvasOverlay?: CanvasOverlayModeStatus;
}

export type CaptureMode = "extension" | "init-script";

export interface ReproReelStatus {
  ready: true;
  disabled?: boolean;
  version: string;
  mode: CaptureMode;
  url: string;
  route: string;
  startedAt: number;
  counts: {
    http: number;
    ws: number;
    console: number;
    dom: number;
    steps: number;
    canvasFrames: number;
    actions?: number;
  };
  wsStats?: {
    business: number;
    market: number;
    throttledDropped: number;
  };
  rrweb: RrwebStatus;
  canvasOverlay: CanvasOverlayModeStatus;
  scopeDisclaimer: string;
}

export interface ReproReelEvidenceOptions {
  maskWallet?: boolean;
  ticket?: string;
  onlyErrors?: boolean;
  wsLimit?: number;
  includeRrweb?: boolean;
  includeCanvasFrames?: boolean;
  includeActions?: boolean;
}

export interface ReproReelReportOptions {
  ticket?: string;
  title?: string;
  maskWallet?: boolean;
}

export interface ReproReelReplayOptions {
  ticket?: string;
  title?: string;
  screenshotDataUrl?: string;
  maskWallet?: boolean;
}

export interface ReproReelTriggerOptions {
  mode?: "screenshot" | "bundle" | "replay" | "data";
  ticket?: string;
  caseId?: string;
  title?: string;
  maskWallet?: boolean;
}

export interface RedactedHttpWithCurl extends HttpRecord {
  curl: string;
}

export interface AgentEvidencePayload extends Omit<EvidenceSnapshot, "http"> {
  mode: CaptureMode;
  meta: PageMeta;
  http: RedactedHttpWithCurl[];
  scopeDisclaimer: string;
}

export interface ReproReelTriggerResult {
  ok: boolean;
  mode: CaptureMode;
  filename?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
  reportMarkdown?: string;
  evidence?: AgentEvidencePayload;
  counts?: {
    http: number;
    ws: number;
    console: number;
    dom?: number;
    steps?: number;
    actions?: number;
    canvasFrames?: number;
  };
  hint?: string;
  error?: string;
}

export interface ReproReelApi {
  readonly disabled?: boolean;
  status(): ReproReelStatus;
  getEvidence(opts?: ReproReelEvidenceOptions): AgentEvidencePayload;
  formatReport(opts?: ReproReelReportOptions): string;
  /** Alias for formatReport() for issue-tracker integrations */
  formatJira(opts?: ReproReelReportOptions): string;
  clear(): { ok: true };
  disable(): { ok: true; disabled: true };
  enable(): { ok: true; disabled: false };
  markStep(title: string, status?: StepStatus, detail?: string): StepRecord;
  setCanvasOverlayMode(
    enabled: boolean,
    opts?: CanvasOverlayModeOptions
  ): CanvasOverlayModeStatus;
  /** Alias for setCanvasOverlayMode() */
  setChartMode(
    enabled: boolean,
    opts?: CanvasOverlayModeOptions
  ): CanvasOverlayModeStatus;
  pushCanvasFrame(
    frame: Omit<CanvasFrameRecord, "id"> & { id?: string }
  ): CanvasFrameRecord;
  captureCanvasFrame(reason?: string): Promise<CanvasFrameRecord | null>;
  exportReplayHtml(opts?: ReproReelReplayOptions): Promise<string>;
  triggerCapture(opts?: ReproReelTriggerOptions): Promise<ReproReelTriggerResult>;
}

/** Messages exchanged between Popup, Service Worker, and Bridge content script */
export type RuntimeMessage =
  | { type: "REPRO_PING" }
  | { type: "REPRO_GET_EVIDENCE"; includeRrweb?: boolean }
  | { type: "REPRO_CLEAR_BUFFER" }
  | { type: "REPRO_TOGGLE_RRWEB"; enabled: boolean }
  | { type: "REPRO_TOGGLE_CANVAS_OVERLAY"; enabled: boolean; intervalMs?: number }
  | { type: "REPRO_BG_GET_STATUS"; tabId?: number }
  | { type: "REPRO_BG_CAPTURE_SCREENSHOT"; tabId?: number; ticketId?: string }
  | {
      type: "REPRO_BG_CAPTURE_BUNDLE";
      tabId?: number;
      ticketId?: string;
      title?: string;
      maskWallet?: boolean;
    }
  | {
      type: "REPRO_BG_CAPTURE_REPLAY";
      tabId?: number;
      ticketId?: string;
      title?: string;
      maskWallet?: boolean;
    }
  | {
      type: "REPRO_BG_CAPTURE_DATA";
      tabId?: number;
      ticketId?: string;
      title?: string;
      maskWallet?: boolean;
    }
  | {
      type: "REPRO_BG_EXPORT_REPLAY_HTML";
      tabId?: number;
      ticketId?: string;
      title?: string;
      screenshotDataUrl?: string;
      maskWallet?: boolean;
    }
  | {
      type: "REPRO_BG_CAPTURE_CANVAS_FRAME";
      rect: CanvasRect;
      reason?: string;
      maxWidth?: number;
      quality?: number;
    }
  | { type: "REPRO_BG_UPDATE_CONFIG"; config: Partial<ExtensionConfig> }
  | { type: "REPRO_BG_TOGGLE_RRWEB"; tabId?: number; enabled: boolean }
  | {
      type: "REPRO_BG_TOGGLE_CANVAS_OVERLAY";
      tabId?: number;
      enabled: boolean;
      intervalMs?: number;
    }
  | { type: "REPRO_BG_ENABLE_CURRENT_HOST"; tabId: number; url: string };
