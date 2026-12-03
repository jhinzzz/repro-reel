import { describe, expect, it } from "vitest";
import { CanvasFrameRing, findActiveCanvasFrame } from "./canvas_overlay";
import type { CanvasFrameRecord } from "../shared/types";

function makeFrame(id: string, ts: number, bytes = 20_000): CanvasFrameRecord {
  return {
    id,
    ts,
    rect: {
      x: 40,
      y: 120,
      width: 800,
      height: 450,
      dpr: 2,
      viewportW: 1440,
      viewportH: 900
    },
    dataUrl: `data:image/jpeg;base64,${id}`,
    bytes,
    reason: "interval"
  };
}

describe("CanvasFrameRing & findActiveCanvasFrame", () => {
  it("enforces sliding window, maxFrames, and byte budget while retaining at least 2 frames", () => {
    const ring = new CanvasFrameRing({
      maxFrames: 5,
      maxTotalBytes: 60_000,
      windowMs: 10_000
    });

    ring.push(makeFrame("f1", 1000, 20_000));
    ring.push(makeFrame("f2", 3000, 20_000));
    ring.push(makeFrame("f3", 5000, 20_000));
    expect(ring.size).toBe(3);

    // 4th frame pushes total bytes to 80_000 > 60_000 -> evicts f1
    ring.push(makeFrame("f4", 7000, 20_000));
    expect(ring.toArray().map((f) => f.id)).toEqual(["f2", "f3", "f4"]);

    // Frame far ahead in time prunes frames outside 10s window
    ring.push(makeFrame("f5", 20_000, 10_000));
    ring.push(makeFrame("f6", 21_000, 10_000));
    expect(ring.toArray().map((f) => f.id)).toEqual(["f5", "f6"]);
  });

  it("binary-searches the active frame for any timeline timestamp", () => {
    const frames = [
      makeFrame("f1", 10_000),
      makeFrame("f2", 12_000),
      makeFrame("f3", 15_000),
      makeFrame("f4", 20_000)
    ];

    expect(findActiveCanvasFrame(frames, 9_000)?.frame.id).toBe("f1");
    expect(findActiveCanvasFrame(frames, 7_000)).toBeNull();
    expect(findActiveCanvasFrame(frames, 10_000)?.frame.id).toBe("f1");
    expect(findActiveCanvasFrame(frames, 12_000)?.frame.id).toBe("f2");
    expect(findActiveCanvasFrame(frames, 14_999)?.frame.id).toBe("f2");
    expect(findActiveCanvasFrame(frames, 15_001)?.frame.id).toBe("f3");
    expect(findActiveCanvasFrame(frames, 25_000)?.frame.id).toBe("f4");
    expect(findActiveCanvasFrame(frames, 25_000)?.index).toBe(3);
  });
});
