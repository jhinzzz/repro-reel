import { describe, expect, it, vi } from "vitest";
import {
  MonotonicClock,
  validateAndNormalizeCanvasFrames,
  validateAndNormalizeRrwebEvents
} from "./timeline";
import type { CanvasFrameRecord, RrwebEventLike } from "./types";

function makeFrame(
  id: string,
  overrides: Partial<CanvasFrameRecord> = {}
): CanvasFrameRecord {
  return {
    id,
    ts: 1_700_000_000_000,
    rect: {
      x: 0,
      y: 0,
      width: 800,
      height: 400,
      dpr: 2,
      viewportW: 1280,
      viewportH: 800
    },
    dataUrl: `data:image/jpeg;base64,${id}`,
    bytes: 1024,
    reason: "interaction",
    ...overrides
  };
}

describe("MonotonicClock", () => {
  it("produces strictly increasing seq and never regresses wallTs even if performance.now() or system Date.now() jumps backward", () => {
    let perf = 100;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({
        originWallMs: 1_700_000_010_000,
        originPerfMs: 100
      });

      const t1 = clock.now();
      expect(t1.seq).toBe(1);
      expect(t1.wallTs).toBe(1_700_000_010_000);
      expect(t1.perfTs).toBe(100);
      expect(clock.getClockOriginMs()).toBe(1_700_000_009_900);

      // Advance perf by 50ms -> wall advances exactly 50ms regardless of Date.now()
      perf = 150;
      const t2 = clock.now();
      expect(t2.seq).toBe(2);
      expect(t2.wallTs).toBe(1_700_000_010_050);
      expect(t2.perfTs).toBe(150);
      expect(t2.wallTs).toBeGreaterThan(t1.wallTs);

      // Even if perf somehow regresses, wallTs never goes backward and seq increments
      perf = 120;
      const t3 = clock.now();
      expect(t3.seq).toBe(3);
      expect(t3.wallTs).toBeGreaterThanOrEqual(t2.wallTs);
    } finally {
      perfSpy.mockRestore();
    }
  });
});

describe("validateAndNormalizeCanvasFrames", () => {
  it("aligns ts back to captureStartedAt when async screenshot/canvas export drifted completion time", () => {
    const base = 1_700_000_000_000;
    const f1 = makeFrame("f1", {
      seq: 1,
      captureStartedAt: base + 100,
      ts: base + 420, // +320ms async screenshot lag
      perfTs: 100
    });
    const f2 = makeFrame("f2", {
      seq: 2,
      captureStartedAt: base + 500,
      ts: base + 500,
      perfTs: 500
    });

    const { frames, report } = validateAndNormalizeCanvasFrames([f1, f2], {
      clockOriginMs: base
    });

    expect(frames).toHaveLength(2);
    expect(frames[0].ts).toBe(base + 100);
    expect(frames[0].timelineCorrection).toMatchObject({
      originalTs: base + 420
    });
    expect(frames[1].ts).toBe(base + 500);
    expect(frames[1].timelineCorrection).toBeUndefined();
    expect(report.correctedCount).toBe(1);
    expect(report.anomalies.some((a) => a.kind === "clock_skew")).toBe(true);
  });

  it("reorders async out-of-order frames deterministically and preserves monotonic sequence", () => {
    const base = 1_700_000_000_000;
    // Frame 2 arrived before Frame 1 due to slower PNG/Canvas encode on Frame 1
    const f2 = makeFrame("f2", { seq: 2, ts: base + 300, perfTs: 300 });
    const f1 = makeFrame("f1", { seq: 1, ts: base + 100, perfTs: 100 });
    const f3 = makeFrame("f3", { seq: 3, ts: base + 500, perfTs: 500 });

    const { frames, report } = validateAndNormalizeCanvasFrames([f2, f1, f3], {
      clockOriginMs: base
    });

    expect(frames.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    expect(report.reorderedCount).toBeGreaterThan(0);
    expect(report.anomalies.some((a) => a.kind === "out_of_order")).toBe(true);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].ts).toBeGreaterThanOrEqual(frames[i - 1].ts);
    }
  });

  it("recovers NaN / non-positive timestamps via clockOriginMs + perfTs and neighbor interpolation", () => {
    const base = 1_700_000_000_000;
    const f1 = makeFrame("f1", { seq: 1, ts: base + 100, perfTs: 100 });
    const f2 = makeFrame("f2", { seq: 2, ts: Number.NaN, perfTs: 250 });
    const f3 = makeFrame("f3", { seq: 3, ts: -50 }); // no perfTs -> interpolates from f2

    const { frames, report } = validateAndNormalizeCanvasFrames([f1, f2, f3], {
      clockOriginMs: base
    });

    expect(frames).toHaveLength(3);
    expect(frames[1].ts).toBe(base + 250);
    expect(frames[1].timelineCorrection).toBeDefined();
    expect(frames[2].ts).toBeGreaterThanOrEqual(frames[1].ts);
    expect(frames[2].timelineCorrection).toBeDefined();
    expect(report.correctedCount).toBe(2);
    expect(report.anomalies.some((a) => a.kind === "invalid_timestamp")).toBe(true);
  });

  it("detects and repairs wall-clock vs perfTs clock skew exceeding maxSkewMs", () => {
    const base = 1_700_000_000_000;
    const f1 = makeFrame("f1", {
      seq: 1,
      ts: base + 20_000, // 19.5s skewed from clockOriginMs + perfTs
      perfTs: 500
    });

    const { frames, report } = validateAndNormalizeCanvasFrames([f1], {
      clockOriginMs: base,
      maxSkewMs: 2_000
    });

    expect(frames[0].ts).toBe(base + 500);
    expect(frames[0].timelineCorrection).toBeDefined();
    expect(report.anomalies.some((a) => a.kind === "clock_skew")).toBe(true);
  });

  it("clamps backward jumps when seq is strictly increasing but ts regressed", () => {
    const base = 1_700_000_000_000;
    const f1 = makeFrame("f1", { seq: 1, ts: base + 1_000 });
    const f2 = makeFrame("f2", { seq: 2, ts: base + 800 }); // regressed by 200ms

    const { frames, report } = validateAndNormalizeCanvasFrames([f1, f2]);

    expect(frames.map((f) => f.id)).toEqual(["f1", "f2"]);
    expect(frames[1].ts).toBe(base + 1_000);
    expect(frames[1].timelineCorrection).toBeDefined();
    expect(report.anomalies.some((a) => a.kind === "backward_jump")).toBe(true);
  });

  it("clamps out-of-bounds frames and drops frames with invalid dataUrl", () => {
    const base = 1_700_000_000_000;
    const valid = makeFrame("ok", { seq: 1, ts: base + 50_000 }); // way past maxTs
    const invalid = makeFrame("bad", { dataUrl: "https://evil.example/a.png" });

    const { frames, report } = validateAndNormalizeCanvasFrames([valid, invalid], {
      minTs: base,
      maxTs: base + 5_000,
      boundsToleranceMs: 0
    });

    expect(frames).toHaveLength(1);
    expect(frames[0].id).toBe("ok");
    expect(frames[0].ts).toBe(base + 5_000);
    expect(frames[0].timelineCorrection).toBeDefined();
    expect(report.droppedCount).toBe(1);
    expect(report.anomalies.some((a) => a.kind === "invalid_frame")).toBe(true);
    expect(report.anomalies.some((a) => a.kind === "out_of_bounds")).toBe(true);
  });
});

describe("validateAndNormalizeRrwebEvents", () => {
  it("preserves DOM mutation order while clamping backward or invalid timestamps", () => {
    const events: RrwebEventLike[] = [
      { type: 4, timestamp: 1000, data: {} },
      { type: 2, timestamp: 1200, data: {} },
      { type: 3, timestamp: 1150, data: { source: 0 } }, // backward jump
      { type: 3, timestamp: Number.NaN, data: { source: 2 } }, // invalid ts
      { type: 3, timestamp: 1500, data: { source: 5 } }
    ];

    const { events: normalized, report } = validateAndNormalizeRrwebEvents(events);

    expect(normalized).toHaveLength(5);
    // Order of DOM mutations must remain intact
    expect(normalized.map((e) => e.type)).toEqual([4, 2, 3, 3, 3]);
    expect(normalized[2].timestamp).toBe(1200);
    expect(normalized[3].timestamp).toBe(1200);
    expect(normalized[4].timestamp).toBe(1500);
    expect(report.correctedCount).toBe(2);
    expect(report.anomalies.map((a) => a.kind)).toEqual(["backward_jump", "invalid_timestamp"]);
  });
});
