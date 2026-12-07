import { record } from "@rrweb/record";
import type { eventWithTime } from "@rrweb/types";
import {
  DEFAULT_REDACT_OPTIONS,
  redactString,
  redactUrl
} from "../redact/whitelist";
import {
  BUFFER_LIMITS,
  type RedactOptions,
  type RrwebEventLike,
  type RrwebStatus
} from "../shared/types";
import { validateAndNormalizeRrwebEvents } from "../shared/timeline";

import {
  CHART_IFRAME_SELECTORS,
  markLargeChartIframes
} from "./canvas_overlay";

/** rrweb EventType numeric constants (from @rrweb/types) */
export const RRWEB_EVENT_TYPE = {
  DomContentLoaded: 0,
  Load: 1,
  FullSnapshot: 2,
  IncrementalSnapshot: 3,
  Meta: 4,
  Custom: 5,
  Plugin: 6
} as const;

/** Default selector blocking heavy/sensitive elements (chart iframes, <canvas>, auth/payment iframes) */
export const DEFAULT_BLOCK_SELECTOR = [
  "canvas",
  "iframe[src*='auth']",
  "iframe[src*='oauth']",
  "video",
  "audio",
  ...CHART_IFRAME_SELECTORS
].join(", ");

const TRANSPARENT_1PX_GIF =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

interface Bucket {
  events: RrwebEventLike[];
  hasFullSnapshot: boolean;
  estimatedBytes: number;
}

/**
 * 3-bucket segmented ring buffer for rrweb 2.x events.
 *
 * Paired with `checkoutEveryNms: 10000`, each checkout emits a Meta (type 4) +
 * FullSnapshot (type 2) pair with `isCheckout = true`. This ring keeps the
 * latest `maxBuckets` (default: 3, ~20–30s window) complete buckets and ALWAYS
 * exports starting from the earliest bucket containing a FullSnapshot,
 * completely eliminating replay white-screens caused by naive fixed-length queues.
 */
export class RrwebBucketRing {
  private readonly maxBuckets: number;
  private buckets: Bucket[] = [];

  constructor(maxBuckets: number = BUFFER_LIMITS.RRWEB_MAX_BUCKETS) {
    if (!Number.isInteger(maxBuckets) || maxBuckets <= 0) {
      throw new Error(`RrwebBucketRing maxBuckets must be a positive integer, got ${maxBuckets}`);
    }
    this.maxBuckets = maxBuckets;
  }

  push(event: RrwebEventLike, isCheckout?: boolean): void {
    const estBytes = estimateEventBytes(event);
    const isMeta = event.type === RRWEB_EVENT_TYPE.Meta;
    const isFull = event.type === RRWEB_EVENT_TYPE.FullSnapshot;

    let current = this.buckets[this.buckets.length - 1];

    // Start a new bucket when:
    // 1. No bucket exists yet
    // 2. Checkout Meta arrives (start of a new checkout pair)
    // 3. Checkout FullSnapshot arrives and the current bucket already has a FullSnapshot
    //    (when checkout emits Meta then FullSnapshot, both stay in the same bucket!)
    // 4. Any other event marked isCheckout when current bucket already has a FullSnapshot
    const shouldStartNewBucket =
      !current ||
      (Boolean(isCheckout) &&
        (isMeta ||
          (isFull && current.hasFullSnapshot) ||
          (!isFull && current.hasFullSnapshot)));

    if (shouldStartNewBucket) {
      current = {
        events: [],
        hasFullSnapshot: false,
        estimatedBytes: 0
      };
      this.buckets.push(current);
      while (this.buckets.length > this.maxBuckets) {
        this.buckets.shift();
      }
    }

    current.events.push(event);
    if (isFull) {
      current.hasFullSnapshot = true;
    }
    current.estimatedBytes += estBytes;
  }

  clear(): void {
    this.buckets = [];
  }

  /**
   * Exports all events starting from the earliest bucket that contains a FullSnapshot.
   * Normalizes timestamps monotonically while preserving exact DOM mutation order.
   */
  exportEvents(): RrwebEventLike[] {
    const startIdx = this.buckets.findIndex((b) => b.hasFullSnapshot);
    if (startIdx === -1) {
      return [];
    }
    const raw: RrwebEventLike[] = [];
    for (let i = startIdx; i < this.buckets.length; i++) {
      raw.push(...this.buckets[i].events);
    }
    return validateAndNormalizeRrwebEvents(raw).events;
  }

  getStatus(recording: boolean): RrwebStatus {
    const validBuckets = this.buckets.filter((b) => b.events.length > 0);
    const startIdx = validBuckets.findIndex((b) => b.hasFullSnapshot);
    const usable = startIdx === -1 ? [] : validBuckets.slice(startIdx);

    let eventCount = 0;
    let estimatedBytes = 0;
    let minTs: number | undefined;
    let maxTs: number | undefined;

    for (const b of usable) {
      eventCount += b.events.length;
      estimatedBytes += b.estimatedBytes;
      for (const ev of b.events) {
        if (typeof ev.timestamp === "number" && Number.isFinite(ev.timestamp)) {
          if (minTs === undefined || ev.timestamp < minTs) minTs = ev.timestamp;
          if (maxTs === undefined || ev.timestamp > maxTs) maxTs = ev.timestamp;
        }
      }
    }

    const durationMs =
      minTs !== undefined && maxTs !== undefined && maxTs >= minTs
        ? maxTs - minTs
        : 0;

    return {
      recording,
      bucketCount: usable.length,
      eventCount,
      durationMs,
      estimatedBytes,
      hasFullSnapshot: usable.length > 0
    };
  }
}

function estimateEventBytes(event: RrwebEventLike): number {
  try {
    // Fast heuristic for incremental events; exact-ish for FullSnapshot
    if (event.type === RRWEB_EVENT_TYPE.FullSnapshot) {
      return JSON.stringify(event).length;
    }
    return JSON.stringify(event).length;
  } catch {
    return 256;
  }
}

export interface RrwebRecorderOptions {
  checkoutEveryNms?: number;
  maxBuckets?: number;
  extraBlockSelectors?: string[];
}

export interface RrwebRecorderController {
  start(): void;
  stop(): void;
  clear(): void;
  isRecording(): boolean;
  getStatus(): RrwebStatus;
  exportEvents(): RrwebEventLike[];
}

/**
 * Creates a controllable rrweb 2.x 3-bucket recorder tuned for high-frequency
 * real-time SPAs: no canvas pixel recording, throttled mouse/scroll,
 * masked inputs, slim DOM snapshots, and safe error isolation.
 */
export function createRrwebRecorder(
  options: RrwebRecorderOptions = {}
): RrwebRecorderController {
  const checkoutEveryNms = options.checkoutEveryNms ?? BUFFER_LIMITS.RRWEB_CHECKOUT_MS;
  const ring = new RrwebBucketRing(options.maxBuckets ?? BUFFER_LIMITS.RRWEB_MAX_BUCKETS);

  const blockSelector =
    options.extraBlockSelectors && options.extraBlockSelectors.length > 0
      ? `${DEFAULT_BLOCK_SELECTOR}, ${options.extraBlockSelectors.join(", ")}`
      : DEFAULT_BLOCK_SELECTOR;

  let stopFn: (() => void) | undefined;
  let recording = false;

  function start(): void {
    if (recording) return;
    if (typeof window === "undefined" || typeof document === "undefined") return;

    try {
      markLargeChartIframes(document);
      stopFn = record({
        emit(event: eventWithTime, isCheckout?: boolean) {
          if (isCheckout) {
            markLargeChartIframes(document);
          }
          ring.push(event as unknown as RrwebEventLike, isCheckout);
        },
        checkoutEveryNms,
        recordCanvas: false,
        recordCrossOriginIframes: false,
        inlineStylesheet: true,
        inlineImages: false,
        collectFonts: false,
        maskAllInputs: true,
        blockClass: "repro-rrweb-block",
        blockSelector,
        recordAfter: "DOMContentLoaded",
        sampling: {
          mousemove: 60,
          mouseInteraction: true,
          scroll: 150,
          media: 800,
          input: "all"
        },
        slimDOMOptions: {
          script: true,
          comment: true,
          headFavicon: true,
          headWhitespace: true,
          headMetaDescKeywords: false,
          headMetaSocial: true,
          headMetaRobots: true,
          headMetaHttpEquiv: true,
          headMetaAuthorship: true,
          headMetaVerification: true
        },
        errorHandler() {
          // Swallow internal rrweb errors so host page is never disrupted
          return true;
        }
      });
      recording = true;
    } catch {
      recording = false;
      stopFn = undefined;
    }
  }

  function stop(): void {
    if (!recording) return;
    try {
      stopFn?.();
    } catch {
      // ignore stop errors
    }
    stopFn = undefined;
    recording = false;
  }

  function clear(): void {
    ring.clear();
    if (recording) {
      // Immediately capture a fresh FullSnapshot so the cleared buffer can still replay
      try {
        record.takeFullSnapshot(true);
      } catch {
        // Retry once DOM is ready if clear() was called during early bootstrap
        if (typeof document !== "undefined" && document.readyState === "loading") {
          document.addEventListener(
            "DOMContentLoaded",
            () => {
              if (recording && !ring.getStatus(recording).hasFullSnapshot) {
                try {
                  record.takeFullSnapshot(true);
                } catch {
                  // ignore
                }
              }
            },
            { once: true }
          );
        }
      }
    }
  }

  return {
    start,
    stop,
    clear,
    isRecording: () => recording,
    getStatus: () => ring.getStatus(recording),
    exportEvents: () => ring.exportEvents()
  };
}

// ============================================================================
// Redaction & Offline Sanitization for rrweb Event Trees
// ============================================================================

const URL_ATTR_KEYS = new Set(["href", "src", "action", "formaction", "data-href", "data-url"]);
const EXTERNAL_URL_RE = /^(?:https?:)?\/\//i;
const CSS_EXTERNAL_URL_RE = /url\(\s*(['"]?)(?:https?:)?\/\/[^)'"]+\1\s*\)/gi;
const CSS_IMPORT_EXTERNAL_RE = /@import\s+(?:url\()?\s*['"]?(?:https?:)?\/\/[^;'")]+['"]?\s*\)?\s*;?/gi;

const STRIP_LINK_RELS = new Set([
  "preload",
  "prefetch",
  "preconnect",
  "dns-prefetch",
  "modulepreload",
  "icon",
  "shortcut icon",
  "apple-touch-icon",
  "manifest"
]);

function redactSerializedNode(
  node: unknown,
  options: RedactOptions,
  offlineSanitize: boolean
): unknown {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    return node.map((item) => redactSerializedNode(item, options, offlineSanitize));
  }

  const obj = node as Record<string, unknown>;
  const out: Record<string, unknown> = { ...obj };
  const tagName = typeof out.tagName === "string" ? out.tagName.toLowerCase() : "";

  // Text node content
  if (typeof out.textContent === "string") {
    let text = redactString(out.textContent, options);
    if (offlineSanitize && (tagName === "style" || out.isStyle)) {
      text = stripExternalCssUrls(text);
    }
    out.textContent = text;
  }

  // Element attributes
  if (out.attributes && typeof out.attributes === "object" && !Array.isArray(out.attributes)) {
    const rawAttrs = out.attributes as Record<string, unknown>;
    const nextAttrs: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(rawAttrs)) {
      const lowerK = k.toLowerCase();
      if (typeof v !== "string") {
        nextAttrs[k] = v;
        continue;
      }

      // Apply value-level redaction first
      let safeVal = URL_ATTR_KEYS.has(lowerK)
        ? redactUrl(v, options)
        : redactString(v, options);

      if (offlineSanitize) {
        if (lowerK === "_csstext" || lowerK === "style") {
          safeVal = stripExternalCssUrls(safeVal);
        } else if (tagName === "link") {
          if (lowerK === "href" && EXTERNAL_URL_RE.test(safeVal.trim())) {
            // Skip external stylesheet/preload href so offline replay makes 0 network requests
            continue;
          }
        } else if (tagName === "img" || tagName === "source") {
          if (lowerK === "src" && EXTERNAL_URL_RE.test(safeVal.trim())) {
            safeVal = TRANSPARENT_1PX_GIF;
          } else if (lowerK === "srcset" && /https?:\/\/|\/\//i.test(safeVal)) {
            continue;
          }
        } else if (
          (lowerK === "src" || lowerK === "poster" || lowerK === "xlink:href") &&
          EXTERNAL_URL_RE.test(safeVal.trim())
        ) {
          continue;
        }
      }

      nextAttrs[k] = safeVal;
    }

    out.attributes = nextAttrs;
  }

  // Safety net: strip heavy internal DOM of TradingView/Chart iframes while preserving outer box
  if (tagName === "iframe" && isChartIframeNode(out)) {
    if (Array.isArray(out.childNodes)) {
      out.childNodes = [];
    }
    if ("contentDocument" in out) {
      delete out.contentDocument;
    }
    return out;
  }

  // Recurse into childNodes (filtering out preload/icon <link> and <script> in offline mode)
  if (Array.isArray(out.childNodes)) {
    const nextChildren: unknown[] = [];
    for (const child of out.childNodes) {
      if (offlineSanitize && shouldDropNodeForOffline(child)) {
        continue;
      }
      nextChildren.push(redactSerializedNode(child, options, offlineSanitize));
    }
    out.childNodes = nextChildren;
  }

  return out;
}

const CHART_IFRAME_ATTR_RE = /tradingview|charting_library|financial\s*chart|tv_chart|echarts|chartjs|chart/i;

function isChartIframeNode(obj: Record<string, unknown>): boolean {
  const attrs = obj.attributes as Record<string, unknown> | undefined;
  if (!attrs || typeof attrs !== "object") return false;
  if (attrs["data-repro-chart-block"] === "1") return true;
  const hay = [
    attrs.id,
    attrs.name,
    attrs.src,
    attrs.title,
    attrs.class
  ]
    .filter((v): v is string => typeof v === "string")
    .join(" ");
  return CHART_IFRAME_ATTR_RE.test(hay);
}

function shouldDropNodeForOffline(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const obj = node as Record<string, unknown>;
  const tag = typeof obj.tagName === "string" ? obj.tagName.toLowerCase() : "";
  if (tag === "script" || tag === "noscript") return true;
  if (tag === "link" && obj.attributes && typeof obj.attributes === "object") {
    const attrs = obj.attributes as Record<string, unknown>;
    const rel = typeof attrs.rel === "string" ? attrs.rel.toLowerCase().trim() : "";
    if (STRIP_LINK_RELS.has(rel)) {
      return true;
    }
    // If it's a stylesheet link WITHOUT inlined _cssText and points to external URL, drop it
    if (
      rel === "stylesheet" &&
      !attrs._cssText &&
      typeof attrs.href === "string" &&
      EXTERNAL_URL_RE.test(attrs.href.trim())
    ) {
      return true;
    }
  }
  return false;
}

function stripExternalCssUrls(cssText: string): string {
  return cssText
    .replace(CSS_IMPORT_EXTERNAL_RE, "")
    .replace(CSS_EXTERNAL_URL_RE, "none");
}

function redactEventData(
  event: RrwebEventLike,
  options: RedactOptions,
  offlineSanitize: boolean
): RrwebEventLike {
  if (!event || typeof event !== "object") return event;
  const data = event.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== "object") {
    return { ...event };
  }

  // Meta event: redact href
  if (event.type === RRWEB_EVENT_TYPE.Meta) {
    return {
      ...event,
      data: {
        ...data,
        href: typeof data.href === "string" ? redactUrl(data.href, options) : data.href
      }
    };
  }

  // FullSnapshot: redact serialized DOM tree
  if (event.type === RRWEB_EVENT_TYPE.FullSnapshot) {
    return {
      ...event,
      data: {
        ...data,
        node: redactSerializedNode(data.node, options, offlineSanitize)
      }
    };
  }

  // IncrementalSnapshot: redact mutations, text changes, attribute updates, input values
  if (event.type === RRWEB_EVENT_TYPE.IncrementalSnapshot) {
    const nextData: Record<string, unknown> = { ...data };

    // Input event (source === 5)
    if (typeof nextData.text === "string") {
      nextData.text = redactString(nextData.text, options);
    }

    // Mutation: texts
    if (Array.isArray(nextData.texts)) {
      nextData.texts = nextData.texts.map((t) => {
        if (!t || typeof t !== "object") return t;
        const item = t as Record<string, unknown>;
        return {
          ...item,
          value: typeof item.value === "string" ? redactString(item.value, options) : item.value
        };
      });
    }

    // Mutation: attributes
    if (Array.isArray(nextData.attributes)) {
      nextData.attributes = nextData.attributes.map((a) => {
        if (!a || typeof a !== "object") return a;
        const item = a as Record<string, unknown>;
        if (!item.attributes || typeof item.attributes !== "object") return item;
        const rawAttrs = item.attributes as Record<string, unknown>;
        const nextAttrs: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rawAttrs)) {
          const lowerK = k.toLowerCase();
          if (typeof v === "string") {
            let safe = URL_ATTR_KEYS.has(lowerK)
              ? redactUrl(v, options)
              : redactString(v, options);
            if (offlineSanitize) {
              if (lowerK === "style" || lowerK === "_csstext") {
                safe = stripExternalCssUrls(safe);
              } else if (
                (lowerK === "src" || lowerK === "poster") &&
                EXTERNAL_URL_RE.test(safe.trim())
              ) {
                safe = TRANSPARENT_1PX_GIF;
              } else if (lowerK === "srcset" && /https?:\/\/|\/\//i.test(safe)) {
                continue;
              }
            }
            nextAttrs[k] = safe;
          } else {
            nextAttrs[k] = v;
          }
        }
        return { ...item, attributes: nextAttrs };
      });
    }

    // Mutation: adds
    if (Array.isArray(nextData.adds)) {
      nextData.adds = nextData.adds
        .filter((add) => {
          if (!offlineSanitize || !add || typeof add !== "object") return true;
          return !shouldDropNodeForOffline((add as Record<string, unknown>).node);
        })
        .map((add) => {
          if (!add || typeof add !== "object") return add;
          const item = add as Record<string, unknown>;
          return {
            ...item,
            node: redactSerializedNode(item.node, options, offlineSanitize)
          };
        });
    }

    return {
      ...event,
      data: nextData
    };
  }

  return { ...event };
}

/**
 * Redacts all sensitive values (private keys, JWTs, Bearer tokens, emails,
 * phones, and configurable 0x wallet addresses) across an array of rrweb events.
 */
export function redactRrwebEvents(
  events: RrwebEventLike[],
  options: RedactOptions = DEFAULT_REDACT_OPTIONS,
  offlineSanitize = false
): RrwebEventLike[] {
  return events.map((ev) => redactEventData(ev, options, offlineSanitize));
}
