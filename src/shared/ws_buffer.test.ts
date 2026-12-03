import { describe, expect, it } from "vitest";
import type { WsFrameRecord } from "./types";
import {
  extractWsChannel,
  isNoisyMarketWsFrame,
  NOISY_WS_CHANNELS,
  PriorityWsBuffer
} from "./ws_buffer";

function makeFrame(overrides: Partial<WsFrameRecord>): WsFrameRecord {
  return {
    id: overrides.id ?? `wsf-${Math.random().toString(36).slice(2)}`,
    socketId: overrides.socketId ?? "ws-1",
    url: overrides.url ?? "wss://stream.example.com/v1",
    kind: overrides.kind ?? "message",
    payload: overrides.payload,
    wallTs: overrides.wallTs ?? 1_700_000_000_000,
    ts: overrides.ts ?? 100,
    ...overrides
  };
}

describe("PriorityWsBuffer (dual-pool WS protection & throttling)", () => {
  it("keeps business/control frames intact even under heavy high-frequency stream flood", () => {
    const buf = new PriorityWsBuffer({
      businessCapacity: 120,
      marketCapacity: 80,
      marketThrottleMs: 1000
    });

    const t0 = 1_700_000_000_000;
    buf.push(makeFrame({ id: "open-1", kind: "open", wallTs: t0 }));
    buf.push(
      makeFrame({
        id: "sub-1",
        kind: "send",
        payload: JSON.stringify({ op: "subscribe", channel: "order.book", symbol: "BTC-USD" }),
        wallTs: t0 + 10
      })
    );
    buf.push(
      makeFrame({
        id: "acct-1",
        kind: "message",
        payload: JSON.stringify({ channel: "account.updates", data: { status: "filled" } }),
        wallTs: t0 + 20
      })
    );

    // Flood 500 high-frequency stream frames over 20 seconds (every 40ms)
    for (let i = 0; i < 500; i++) {
      const ch = i % 3 === 0 ? "order.book" : i % 3 === 1 ? "tickers" : "depth";
      buf.push(
        makeFrame({
          id: `mkt-${i}`,
          kind: "message",
          payload: JSON.stringify({ channel: ch, px: 90000 + i }),
          wallTs: t0 + 100 + i * 40
        })
      );
    }

    const frames = buf.toArray();
    const ids = frames.map((f) => f.id);

    // Business frames MUST survive
    expect(ids).toContain("open-1");
    expect(ids).toContain("sub-1");
    expect(ids).toContain("acct-1");

    const stats = buf.getStats();
    expect(stats.business).toBe(3);
    expect(stats.market).toBeGreaterThanOrEqual(50);
    expect(stats.market).toBeLessThanOrEqual(80);
    expect(stats.throttledDropped).toBeGreaterThan(400);

    // Output must be sorted chronologically by wallTs
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].wallTs).toBeGreaterThanOrEqual(frames[i - 1].wallTs);
    }
  });

  it("throttles noisy channels per socketId+channel and supports extraNoisyChannels", () => {
    const buf = new PriorityWsBuffer({
      marketThrottleMs: 1000,
      extraNoisyChannels: ["metrics.cpu"]
    });
    const t0 = 1_700_000_000_000;

    // 3 pings within 500ms on same socket -> only 1 kept
    expect(buf.push(makeFrame({ kind: "send", payload: "ping", wallTs: t0 }))).toBe(true);
    expect(buf.push(makeFrame({ kind: "send", payload: "ping", wallTs: t0 + 200 }))).toBe(false);
    expect(buf.push(makeFrame({ kind: "send", payload: "ping", wallTs: t0 + 1050 }))).toBe(true);

    // Different socketId on same channel is throttled independently
    expect(
      buf.push(makeFrame({ socketId: "ws-2", kind: "send", payload: "ping", wallTs: t0 + 100 }))
    ).toBe(true);

    // Custom extraNoisyChannels entry is also throttled
    expect(
      buf.push(
        makeFrame({
          kind: "message",
          payload: JSON.stringify({ channel: "metrics.cpu", value: 42 }),
          wallTs: t0
        })
      )
    ).toBe(true);
    expect(
      buf.push(
        makeFrame({
          kind: "message",
          payload: JSON.stringify({ channel: "metrics.cpu", value: 43 }),
          wallTs: t0 + 100
        })
      )
    ).toBe(false);

    expect(buf.getStats()).toEqual({
      total: 4,
      business: 0,
      market: 4,
      throttledDropped: 2
    });
  });

  it("classifies subscription acks and business error payloads on noisy channels as business frames", () => {
    const ack = makeFrame({
      kind: "message",
      payload: JSON.stringify({ channel: "order.book", event: "subscribed" })
    });
    const errPayload = makeFrame({
      kind: "message",
      payload: JSON.stringify({ channel: "kline", code: 4001, msg: "invalid symbol" })
    });
    const normalTick = makeFrame({
      kind: "message",
      payload: JSON.stringify({ channel: "kline", data: [1, 2, 3] })
    });

    expect(isNoisyMarketWsFrame(ack).noisy).toBe(false);
    expect(isNoisyMarketWsFrame(errPayload).noisy).toBe(false);
    expect(isNoisyMarketWsFrame(normalTick).noisy).toBe(true);
    expect(extractWsChannel(normalTick.payload)).toBe("kline");
    expect(NOISY_WS_CHANNELS.has("mark.price")).toBe(true);
    expect(NOISY_WS_CHANNELS.has("candles")).toBe(true);
  });
});
