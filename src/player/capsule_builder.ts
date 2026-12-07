import replayerJsRaw from "../../node_modules/@rrweb/replay/dist/replay.umd.min.cjs?raw";
import replayerCssRaw from "../../node_modules/@rrweb/replay/dist/style.min.css?raw";
import {
  formatJiraMarkdown,
  type JiraFormatOptions
} from "../capture/jira_formatter";
import { redactRrwebEvents, RRWEB_EVENT_TYPE } from "../capture/rrweb_ring";
import { uint8ToBase64 } from "../capture/zip";
import {
  buildRedactedCurl,
  DEFAULT_REDACT_OPTIONS,
  redactEvidenceSnapshot
} from "../redact/whitelist";
import {
  validateAndNormalizeCanvasFrames,
  validateAndNormalizeRrwebEvents
} from "../shared/timeline";
import type {
  EvidenceSnapshot,
  CanvasFrameRecord,
  RrwebEventLike,
  StepRecord
} from "../shared/types";
import { renderReplayPlayerHtml } from "./player_template";

export interface ReplayCapsuleOptions extends JiraFormatOptions {
  /** Real viewport keyframe screenshot Data URL (JPEG/WebP/PNG, containing K-line Canvas) */
  keyframeDataUrl?: string;
  /** Optional explicit K-line frames (overrides snapshot.canvasFrames when provided) */
  canvasFrames?: CanvasFrameRecord[];
  /** Optional explicit test steps (overrides snapshot.steps when provided) */
  steps?: StepRecord[];
}

export interface ReplayCapsulePayloadResult {
  jsonStr: string;
  rawBytes: Uint8Array;
  gzipBytes: Uint8Array | null;
  compressed: boolean;
  reportMarkdown: string;
  redactedSnapshot: EvidenceSnapshot;
  domEventCount: number;
  canvasFrameCount: number;
  stepCount: number;
}

export interface ReplayCapsuleResult {
  html: string;
  sizeBytes: number;
  compressed: boolean;
  payloadRawBytes: number;
  payloadGzipBytes: number;
  reportMarkdown: string;
  redactedSnapshot: EvidenceSnapshot;
  domEventCount: number;
  canvasFrameCount: number;
  stepCount: number;
}

export interface ReplayDataGzipResult {
  gzipBytes: Uint8Array;
  rawBytes: number;
  compressed: boolean;
  reportMarkdown: string;
  redactedSnapshot: EvidenceSnapshot;
  domEventCount: number;
  canvasFrameCount: number;
  stepCount: number;
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") {
    return null;
  }
  try {
    const stream = new Blob([input as unknown as BlobPart])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    const outBuf = await new Response(stream).arrayBuffer();
    return new Uint8Array(outBuf);
  } catch {
    return null;
  }
}

const CSS_REF_PREFIX = "__REPRO_CSS_REF__:";
const MIN_DEDUP_CSS_LEN = 1024;

function deduplicateRrwebCss(events: RrwebEventLike[]): {
  events: RrwebEventLike[];
  cssTable: string[];
} {
  const cssTable: string[] = [];
  const indexByText = new Map<string, number>();

  function intern(css: string): string {
    if (css.length < MIN_DEDUP_CSS_LEN) return css;
    let idx = indexByText.get(css);
    if (idx === undefined) {
      idx = cssTable.length;
      cssTable.push(css);
      indexByText.set(css, idx);
    }
    return `${CSS_REF_PREFIX}${idx}`;
  }

  function walk(node: unknown): unknown {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(walk);
    const obj = node as Record<string, unknown>;
    let changed = false;
    let nextObj = obj;

    if (
      typeof obj.textContent === "string" &&
      obj.textContent.length >= MIN_DEDUP_CSS_LEN &&
      (obj.isStyle === true || obj.tagName === "style")
    ) {
      nextObj = { ...obj, textContent: intern(obj.textContent) };
      changed = true;
    }

    if (
      obj.attributes &&
      typeof obj.attributes === "object" &&
      !Array.isArray(obj.attributes)
    ) {
      const attrs = obj.attributes as Record<string, unknown>;
      if (
        typeof attrs._cssText === "string" &&
        attrs._cssText.length >= MIN_DEDUP_CSS_LEN
      ) {
        if (!changed) {
          nextObj = { ...obj };
          changed = true;
        }
        nextObj.attributes = { ...attrs, _cssText: intern(attrs._cssText) };
      }
    }

    if (Array.isArray(obj.childNodes)) {
      const nextChildren = obj.childNodes.map(walk);
      if (!changed) {
        nextObj = { ...obj, childNodes: nextChildren };
      } else {
        nextObj.childNodes = nextChildren;
      }
    }

    return nextObj;
  }

  const dedupedEvents = events.map((ev) => {
    if (
      ev &&
      ev.type === RRWEB_EVENT_TYPE.FullSnapshot &&
      ev.data &&
      typeof ev.data === "object"
    ) {
      const d = ev.data as Record<string, unknown>;
      if ("node" in d) {
        return {
          ...ev,
          data: {
            ...d,
            node: walk(d.node)
          }
        };
      }
    }
    return ev;
  });

  return { events: dedupedEvents, cssTable };
}

/**
 * Prepares the redacted, offline-sanitized capsule payload (JSON + gzip bytes)
 * shared by both single-file `.html` capsules and pure-data `.repro.gz` exports.
 */
export async function buildCapsulePayload(
  rawSnapshot: EvidenceSnapshot,
  rawRrwebEvents: RrwebEventLike[],
  options: ReplayCapsuleOptions = DEFAULT_REDACT_OPTIONS
): Promise<ReplayCapsulePayloadResult> {
  const redactOpts = {
    maskWalletAddress: options.maskWalletAddress !== false
  };

  // Strip embedded rrwebEvents & canvasFrames from snapshot so we don't duplicate them
  const {
    rrwebEvents: _ignoredRrweb,
    canvasFrames: snapshotCanvasFrames,
    steps: snapshotSteps,
    ...snapshotCore
  } = rawSnapshot;

  const mergedSteps = options.steps ?? snapshotSteps ?? [];
  const mergedCanvasFrames = options.canvasFrames ?? snapshotCanvasFrames ?? [];

  const redactedSnapshot = redactEvidenceSnapshot(
    {
      ...snapshotCore,
      ...(mergedSteps.length > 0 ? { steps: mergedSteps } : {})
    },
    redactOpts
  );

  const reportMarkdown = formatJiraMarkdown(redactedSnapshot, {
    ...redactOpts,
    title: options.title
  });

  // Precompute redacted cURL per HTTP record for 1-click copy in the offline player
  const curls: Record<string, string> = {};
  for (const r of redactedSnapshot.http) {
    curls[r.id] = buildRedactedCurl(r, redactOpts, redactedSnapshot.page.origin);
  }

  // Redact + offline-sanitize rrweb events (guarantees 0 credential leaks & 0 external requests)
  const safeEventsRaw = redactRrwebEvents(rawRrwebEvents, redactOpts, true);
  const rrwebNorm = validateAndNormalizeRrwebEvents(safeEventsRaw);
  const safeEvents = rrwebNorm.events;
  if (safeEvents.length === 1) {
    // rrweb Replayer requires >= 2 events to initialize cleanly
    safeEvents.push({
      type: RRWEB_EVENT_TYPE.Custom,
      timestamp: safeEvents[0].timestamp + 100,
      data: { tag: "repro-reel-end", payload: {} }
    });
  }

  const { events: dedupedEvents, cssTable } = deduplicateRrwebCss(safeEvents);

  // Derive timeline window bounds for out-of-bounds keyframe clamping
  const timelineMinTs =
    safeEvents.length >= 2 ? safeEvents[0].timestamp : undefined;
  const timelineMaxTs =
    safeEvents.length >= 2 ? safeEvents[safeEvents.length - 1].timestamp : undefined;
  const canvasNorm = validateAndNormalizeCanvasFrames(mergedCanvasFrames, {
    clockOriginMs: redactedSnapshot.timeline?.clockOriginMs,
    minTs: timelineMinTs !== undefined ? timelineMinTs - 5_000 : undefined,
    maxTs: timelineMaxTs !== undefined ? timelineMaxTs + 5_000 : undefined
  });
  const sortedCanvasFrames = canvasNorm.frames;

  const safeSteps = redactedSnapshot.steps ?? [];
  const safeActions = redactedSnapshot.actions ?? [];
  const hasDiagnostics =
    canvasNorm.report.totalInput > 0 || rrwebNorm.report.anomalies.length > 0;

  const capsulePayload = {
    format: "repro-v1.0",
    version: redactedSnapshot.version,
    snapshot: {
      ...redactedSnapshot,
      curls
    },
    rrwebEvents: dedupedEvents,
    ...(cssTable.length > 0 ? { cssTable } : {}),
    canvasFrames: sortedCanvasFrames,
    steps: safeSteps,
    ...(safeActions.length > 0 ? { actions: safeActions } : {}),
    ...(hasDiagnostics
      ? {
          timelineDiagnostics: {
            canvas: canvasNorm.report,
            rrweb: rrwebNorm.report
          }
        }
      : {}),
    reportMarkdown,
    keyframeDataUrl: options.keyframeDataUrl || ""
  };

  const jsonStr = JSON.stringify(capsulePayload);
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(jsonStr);
  const compressedBytes = await gzipBytes(rawBytes);

  return {
    jsonStr,
    rawBytes,
    gzipBytes: compressedBytes,
    compressed: compressedBytes !== null,
    reportMarkdown,
    redactedSnapshot,
    domEventCount: safeEvents.length,
    canvasFrameCount: sortedCanvasFrames.length,
    stepCount: safeSteps.length
  };
}

/**
 * Builds a pure-data `.repro.gz` binary payload (zero player shell duplication)
 * for use with the shared offline viewer (`repro-reel-viewer.html`).
 */
export async function buildReplayDataGzip(
  rawSnapshot: EvidenceSnapshot,
  rawRrwebEvents: RrwebEventLike[],
  options: ReplayCapsuleOptions = DEFAULT_REDACT_OPTIONS
): Promise<ReplayDataGzipResult> {
  const built = await buildCapsulePayload(rawSnapshot, rawRrwebEvents, options);
  const bytes = built.gzipBytes ?? built.rawBytes;
  return {
    gzipBytes: bytes,
    rawBytes: built.rawBytes.byteLength,
    compressed: built.compressed,
    reportMarkdown: built.reportMarkdown,
    redactedSnapshot: built.redactedSnapshot,
    domEventCount: built.domEventCount,
    canvasFrameCount: built.canvasFrameCount,
    stepCount: built.stepCount
  };
}

/**
 * Builds a 100% offline, zero-CDN, self-contained 4-track synchronized
 * Time Machine HTML replay capsule (gzip+base64 payload).
 */
export async function buildReplayCapsuleHtml(
  rawSnapshot: EvidenceSnapshot,
  rawRrwebEvents: RrwebEventLike[],
  options: ReplayCapsuleOptions = DEFAULT_REDACT_OPTIONS
): Promise<ReplayCapsuleResult> {
  const built = await buildCapsulePayload(rawSnapshot, rawRrwebEvents, options);
  const payloadData =
    built.compressed && built.gzipBytes ? uint8ToBase64(built.gzipBytes) : built.jsonStr;
  const payloadEncoding = built.compressed ? "gzip+base64" : "json";

  const pageTitle =
    options.title ||
    `ReproReel 时光机 · ${built.redactedSnapshot.ticketId || "general"} · ${built.redactedSnapshot.page.hostname || ""}${built.redactedSnapshot.page.pathname || ""}`;

  const html = renderReplayPlayerHtml({
    mode: "embedded",
    title: pageTitle,
    replayerCss: replayerCssRaw,
    replayerJs: replayerJsRaw,
    payloadData,
    payloadEncoding
  });

  const htmlBytes = new TextEncoder().encode(html);

  return {
    html,
    sizeBytes: htmlBytes.byteLength,
    compressed: built.compressed,
    payloadRawBytes: built.rawBytes.byteLength,
    payloadGzipBytes: built.gzipBytes ? built.gzipBytes.byteLength : built.rawBytes.byteLength,
    reportMarkdown: built.reportMarkdown,
    redactedSnapshot: built.redactedSnapshot,
    domEventCount: built.domEventCount,
    canvasFrameCount: built.canvasFrameCount,
    stepCount: built.stepCount
  };
}

/**
 * Builds the zero-CDN standalone shared offline viewer (`repro-reel-viewer.html`)
 * that can open and switch between 1 or multiple `.repro.gz` / `.json` recordings.
 */
export function buildSharedViewerHtml(
  title = "ReproReel v1.0 · 共享离线时光机播放器 (.repro.gz)"
): string {
  return renderReplayPlayerHtml({
    mode: "viewer",
    title,
    replayerCss: replayerCssRaw,
    replayerJs: replayerJsRaw,
    payloadData: "",
    payloadEncoding: "json"
  });
}
