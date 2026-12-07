import type {
  CanvasFrameRecord,
  RrwebEventLike,
  TimelineAnomaly,
  TimelineCorrection,
  TimelineValidationReport
} from "./types";

function readPerfNow(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    const val = performance.now();
    if (Number.isFinite(val)) return val;
  }
  return 0;
}

export interface ClockSample {
  /** Monotonically non-decreasing wall-clock timestamp in ms */
  wallTs: number;
  /** High-resolution monotonic performance.now() timestamp in ms */
  perfTs: number;
  /** Strictly increasing per-session sequence number (1, 2, 3, ...) */
  seq: number;
}

/**
 * Single-source monotonic clock anchored to page initialization time.
 * Eliminates wall-clock backward jumps (NTP/VM skew) and guarantees
 * deterministic ordering via strictly increasing `seq` across all tracks.
 */
export class MonotonicClock {
  private readonly originWallMs: number;
  private readonly originPerfMs: number;
  private readonly clockOriginMs: number;
  private lastWallTs: number;
  private seq = 0;

  constructor(opts?: { originWallMs?: number; originPerfMs?: number }) {
    const perfNow = opts?.originPerfMs ?? readPerfNow();
    const wallNow = opts?.originWallMs ?? Date.now();
    this.originPerfMs = Number.isFinite(perfNow) ? perfNow : 0;
    this.originWallMs = Number.isFinite(wallNow) ? wallNow : Date.now();
    this.clockOriginMs = Math.round(this.originWallMs - this.originPerfMs);
    this.lastWallTs = this.originWallMs;
  }

  now(): ClockSample {
    const perfTs = readPerfNow();
    const elapsed = Math.max(0, perfTs - this.originPerfMs);
    const derivedWall = Math.round(this.originWallMs + elapsed);
    const wallTs = derivedWall >= this.lastWallTs ? derivedWall : this.lastWallTs;
    this.lastWallTs = wallTs;
    this.seq += 1;
    return { wallTs, perfTs, seq: this.seq };
  }

  /**
   * Maps a known `perfTs` (e.g. captured at operation trigger) onto this clock's wall timeline.
   */
  wallFromPerf(perfTs: number): number {
    if (!Number.isFinite(perfTs)) return this.now().wallTs;
    return Math.round(this.clockOriginMs + perfTs);
  }

  nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  getOriginWallMs(): number {
    return this.originWallMs;
  }

  getClockOriginMs(): number {
    return this.clockOriginMs;
  }

  getLastWallTs(): number {
    return this.lastWallTs;
  }
}

export interface CanvasTimelineValidationOptions {
  /** Page clockOriginMs (wallMs - perfMs) used to detect & fix wall/perf skew */
  clockOriginMs?: number;
  /** Optional lower bound of the recording window (ms) */
  minTs?: number;
  /** Optional upper bound of the recording window (ms) */
  maxTs?: number;
  /** Max tolerated divergence between wall `ts` and `clockOriginMs + perfTs` (default: 2000ms) */
  maxSkewMs?: number;
  /** Max tolerated out-of-bounds margin outside [minTs, maxTs] before clamping (default: 15000ms) */
  boundsToleranceMs?: number;
  /** If true, drops frames with invalid dataUrl (default: true) */
  dropInvalidFrames?: boolean;
}

export interface NormalizedCanvasTimelineResult {
  frames: CanvasFrameRecord[];
  report: TimelineValidationReport;
}

function isValidTimestamp(ts: unknown): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && ts > 0;
}

function isValidPerfTs(perfTs: unknown): perfTs is number {
  return typeof perfTs === "number" && Number.isFinite(perfTs) && perfTs >= 0;
}

function isValidSeq(seq: unknown): seq is number {
  return typeof seq === "number" && Number.isFinite(seq) && seq > 0;
}

/**
 * Validates, deterministically sorts, and auto-corrects a K-line keyframe timeline:
 * 1. Drops structurally invalid frames (non-image dataUrl) when `dropInvalidFrames` is true.
 * 2. Prefers `captureStartedAt` over async completion `ts` when present.
 * 3. Recovers invalid/missing timestamps via `clockOriginMs + perfTs` or neighbor interpolation.
 * 4. Detects & corrects wall-clock vs `perfTs` skew (> `maxSkewMs`).
 * 5. Detects & corrects out-of-order / backward-jumped frames using `(seq, ts, perfTs, origIdx)`.
 * 6. Clamps wildly out-of-bounds timestamps against recording window `[minTs, maxTs]`.
 * 7. Guarantees monotonically non-decreasing `ts` across all output frames and records
 *    traceable `timelineCorrection` metadata + a structured `TimelineValidationReport`.
 */
export function validateAndNormalizeCanvasFrames(
  rawFrames: readonly CanvasFrameRecord[],
  opts: CanvasTimelineValidationOptions = {}
): NormalizedCanvasTimelineResult {
  const dropInvalidFrames = opts.dropInvalidFrames !== false;
  const maxSkewMs = opts.maxSkewMs ?? 2_000;
  const boundsToleranceMs = opts.boundsToleranceMs ?? 15_000;
  const clockOriginMs = isValidTimestamp(opts.clockOriginMs) ? opts.clockOriginMs : undefined;
  const minTs = isValidTimestamp(opts.minTs) ? opts.minTs : undefined;
  const maxTs = isValidTimestamp(opts.maxTs) ? opts.maxTs : undefined;

  const anomalies: TimelineAnomaly[] = [];
  let droppedCount = 0;
  let correctedCount = 0;
  let reorderedCount = 0;

  interface WorkingEntry {
    origIdx: number;
    frame: CanvasFrameRecord;
    effectiveTs: number | null;
    originalTs: number;
    corrections: string[];
  }

  const working: WorkingEntry[] = [];

  for (let i = 0; i < rawFrames.length; i++) {
    const f = rawFrames[i];
    if (
      !f ||
      typeof f !== "object" ||
      (dropInvalidFrames &&
        (typeof f.dataUrl !== "string" || !f.dataUrl.startsWith("data:image/")))
    ) {
      droppedCount += 1;
      anomalies.push({
        kind: "invalid_frame",
        index: i,
        frameId: f && typeof f === "object" ? f.id : undefined,
        detail: "Dropped frame with missing or non-image dataUrl"
      });
      continue;
    }

    const originalTs = f.ts;
    const corrections: string[] = [];
    let effectiveTs: number | null = null;

    // Prefer captureStartedAt when valid and earlier than completion ts
    if (isValidTimestamp(f.captureStartedAt)) {
      if (isValidTimestamp(f.ts) && f.ts > f.captureStartedAt) {
        effectiveTs = f.captureStartedAt;
        corrections.push("capture_start_alignment");
        anomalies.push({
          kind: "clock_skew",
          index: i,
          frameId: f.id,
          originalTs: f.ts,
          correctedTs: effectiveTs,
          detail: `Aligned completion ts (${f.ts}) to captureStartedAt (${f.captureStartedAt})`
        });
      } else {
        effectiveTs = f.captureStartedAt;
      }
    } else if (isValidTimestamp(f.ts)) {
      effectiveTs = f.ts;
    } else {
      // Invalid or missing ts -> try reconstructing from clockOriginMs + perfTs
      if (clockOriginMs !== undefined && isValidPerfTs(f.perfTs)) {
        effectiveTs = Math.round(clockOriginMs + f.perfTs);
        corrections.push("invalid_timestamp");
        anomalies.push({
          kind: "invalid_timestamp",
          index: i,
          frameId: f.id,
          originalTs,
          correctedTs: effectiveTs,
          detail: "Reconstructed invalid timestamp from clockOriginMs + perfTs"
        });
      } else {
        effectiveTs = null;
      }
    }

    // Check clock skew between wall ts and clockOriginMs + perfTs
    if (
      effectiveTs !== null &&
      clockOriginMs !== undefined &&
      isValidPerfTs(f.perfTs)
    ) {
      const expectedTs = Math.round(clockOriginMs + f.perfTs);
      if (Math.abs(effectiveTs - expectedTs) > maxSkewMs) {
        anomalies.push({
          kind: "clock_skew",
          index: i,
          frameId: f.id,
          originalTs: effectiveTs,
          correctedTs: expectedTs,
          detail: `Wall ts (${effectiveTs}) drifted ${effectiveTs - expectedTs}ms from monotonic clock (${expectedTs})`
        });
        effectiveTs = expectedTs;
        corrections.push("clock_skew");
      }
    }

    working.push({
      origIdx: i,
      frame: { ...f },
      effectiveTs,
      originalTs,
      corrections
    });
  }

  // Recover any remaining null timestamps via neighbor interpolation or fallback
  for (let i = 0; i < working.length; i++) {
    if (working[i].effectiveTs !== null) continue;
    let prevValid: number | null = null;
    for (let p = i - 1; p >= 0; p--) {
      if (working[p].effectiveTs !== null) {
        prevValid = working[p].effectiveTs;
        break;
      }
    }
    let nextValid: number | null = null;
    for (let n = i + 1; n < working.length; n++) {
      if (working[n].effectiveTs !== null) {
        nextValid = working[n].effectiveTs;
        break;
      }
    }
    let recovered: number;
    if (prevValid !== null && nextValid !== null) {
      recovered = Math.round((prevValid + nextValid) / 2);
    } else if (prevValid !== null) {
      recovered = prevValid + 1;
    } else if (nextValid !== null) {
      recovered = Math.max(1, nextValid - 1);
    } else if (minTs !== undefined) {
      recovered = minTs;
    } else {
      recovered = Date.now();
    }
    working[i].effectiveTs = recovered;
    working[i].corrections.push("invalid_timestamp");
    anomalies.push({
      kind: "invalid_timestamp",
      index: working[i].origIdx,
      frameId: working[i].frame.id,
      originalTs: working[i].originalTs,
      correctedTs: recovered,
      detail: "Interpolated missing/invalid timestamp from neighbors"
    });
  }

  // Bounds check against recording window [minTs, maxTs] if provided
  if (minTs !== undefined || maxTs !== undefined) {
    for (const entry of working) {
      const curTs = entry.effectiveTs!;
      if (minTs !== undefined && curTs < minTs - boundsToleranceMs) {
        anomalies.push({
          kind: "out_of_bounds",
          index: entry.origIdx,
          frameId: entry.frame.id,
          originalTs: curTs,
          correctedTs: minTs,
          detail: `Frame ts (${curTs}) precedes recording window start (${minTs}) by > ${boundsToleranceMs}ms`
        });
        entry.effectiveTs = minTs;
        entry.corrections.push("out_of_bounds");
      } else if (maxTs !== undefined && curTs > maxTs + boundsToleranceMs) {
        anomalies.push({
          kind: "out_of_bounds",
          index: entry.origIdx,
          frameId: entry.frame.id,
          originalTs: curTs,
          correctedTs: maxTs,
          detail: `Frame ts (${curTs}) exceeds recording window end (${maxTs}) by > ${boundsToleranceMs}ms`
        });
        entry.effectiveTs = maxTs;
        entry.corrections.push("out_of_bounds");
      }
    }
  }

  // Decide authoritative sort order:
  // If ALL frames carry a valid monotonic `seq` from the same session, `seq` reflects true trigger order.
  // Otherwise sort stably by (effectiveTs, perfTs, seq, origIdx).
  const allHaveSeq = working.length > 0 && working.every((e) => isValidSeq(e.frame.seq));
  const uniqueSeqs = allHaveSeq
    ? new Set(working.map((e) => e.frame.seq)).size === working.length
    : false;

  const sorted = working.slice().sort((a, b) => {
    if (allHaveSeq && uniqueSeqs) {
      return (a.frame.seq as number) - (b.frame.seq as number);
    }
    const tsDiff = (a.effectiveTs as number) - (b.effectiveTs as number);
    if (tsDiff !== 0) return tsDiff;
    const aPerf = isValidPerfTs(a.frame.perfTs) ? a.frame.perfTs : Number.MAX_SAFE_INTEGER;
    const bPerf = isValidPerfTs(b.frame.perfTs) ? b.frame.perfTs : Number.MAX_SAFE_INTEGER;
    if (aPerf !== bPerf) return aPerf - bPerf;
    const aSeq = isValidSeq(a.frame.seq) ? a.frame.seq : Number.MAX_SAFE_INTEGER;
    const bSeq = isValidSeq(b.frame.seq) ? b.frame.seq : Number.MAX_SAFE_INTEGER;
    if (aSeq !== bSeq) return aSeq - bSeq;
    return a.origIdx - b.origIdx;
  });

  // Count reorderings relative to input order
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i].origIdx < sorted[i - 1].origIdx) {
      reorderedCount += 1;
      anomalies.push({
        kind: "out_of_order",
        index: sorted[i].origIdx,
        frameId: sorted[i].frame.id,
        originalTs: sorted[i].originalTs,
        correctedTs: sorted[i].effectiveTs!,
        detail: `Frame reordered to match chronological timeline (position ${sorted[i].origIdx} -> ${i})`
      });
    }
  }

  // Enforce monotonic non-decreasing timestamps after ordering
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const prevTs = prev.effectiveTs as number;
    const curTs = cur.effectiveTs as number;
    if (curTs < prevTs) {
      anomalies.push({
        kind: "backward_jump",
        index: cur.origIdx,
        frameId: cur.frame.id,
        originalTs: curTs,
        correctedTs: prevTs,
        detail: `Clamped backward timestamp jump (${curTs} < ${prevTs}) to preserve monotonic sequence`
      });
      cur.effectiveTs = prevTs;
      cur.corrections.push("backward_jump");
    }
  }

  const normalizedFrames: CanvasFrameRecord[] = sorted.map((entry) => {
    const finalTs = entry.effectiveTs as number;
    const wasCorrected =
      entry.corrections.length > 0 || finalTs !== entry.originalTs;

    if (wasCorrected) {
      correctedCount += 1;
      const correction: TimelineCorrection = {
        originalTs: entry.originalTs,
        reason: Array.from(new Set(entry.corrections)).join(",") || "normalized"
      };
      return {
        ...entry.frame,
        ts: finalTs,
        timelineCorrection: entry.frame.timelineCorrection ?? correction
      };
    }

    return {
      ...entry.frame,
      ts: finalTs
    };
  });

  const report: TimelineValidationReport = {
    valid: droppedCount === 0 && correctedCount === 0 && reorderedCount === 0,
    totalInput: rawFrames.length,
    totalOutput: normalizedFrames.length,
    droppedCount,
    correctedCount,
    reorderedCount,
    anomalies
  };

  return { frames: normalizedFrames, report };
}

/**
 * Normalizes rrweb event timestamps while STRICTLY preserving emission order
 * (DOM incremental mutations must never be reordered). Clamps any invalid or
 * backward-jumped timestamps so rrweb Replayer never stalls or skips frames.
 */
export function validateAndNormalizeRrwebEvents(
  rawEvents: readonly RrwebEventLike[]
): { events: RrwebEventLike[]; report: TimelineValidationReport } {
  const anomalies: TimelineAnomaly[] = [];
  let correctedCount = 0;
  let lastValidTs: number | null = null;

  // Find first valid timestamp as anchor for any leading invalid events
  let firstValidTs: number | null = null;
  for (const ev of rawEvents) {
    if (ev && isValidTimestamp(ev.timestamp)) {
      firstValidTs = ev.timestamp;
      break;
    }
  }

  const out: RrwebEventLike[] = [];
  for (let i = 0; i < rawEvents.length; i++) {
    const ev = rawEvents[i];
    if (!ev || typeof ev !== "object") continue;

    let ts = ev.timestamp;
    if (!isValidTimestamp(ts)) {
      const fixed = lastValidTs ?? firstValidTs ?? Date.now();
      anomalies.push({
        kind: "invalid_timestamp",
        index: i,
        originalTs: ts,
        correctedTs: fixed,
        detail: "Replaced invalid rrweb event timestamp"
      });
      ts = fixed;
      correctedCount += 1;
    } else if (lastValidTs !== null && ts < lastValidTs) {
      anomalies.push({
        kind: "backward_jump",
        index: i,
        originalTs: ts,
        correctedTs: lastValidTs,
        detail: `Clamped rrweb backward timestamp (${ts} < ${lastValidTs})`
      });
      ts = lastValidTs;
      correctedCount += 1;
    }

    lastValidTs = ts;
    out.push(ts === ev.timestamp ? ev : { ...ev, timestamp: ts });
  }

  return {
    events: out,
    report: {
      valid: correctedCount === 0,
      totalInput: rawEvents.length,
      totalOutput: out.length,
      droppedCount: rawEvents.length - out.length,
      correctedCount,
      reorderedCount: 0,
      anomalies
    }
  };
}
