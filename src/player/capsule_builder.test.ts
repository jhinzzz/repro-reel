import { describe, expect, it } from "vitest";
import { RRWEB_EVENT_TYPE } from "../capture/rrweb_ring";
import type { EvidenceSnapshot, RrwebEventLike } from "../shared/types";
import { buildReplayCapsuleHtml } from "./capsule_builder";

async function gunzipBase64ToJson(b64: string): Promise<Record<string, unknown>> {
  const bytes = Buffer.from(b64, "base64");
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const text = await new Response(stream).text();
  return JSON.parse(text) as Record<string, unknown>;
}

describe("buildReplayCapsuleHtml (offline 4-track HTML capsule)", () => {
  const SECRET_JWT =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI5OTk5In0.AbCdEfGhIjKlMnOpQrStUvWxYz";
  const SECRET_PRIVKEY = "0x" + "deadbeef".repeat(8);
  const USER_WALLET = "0x8a3f1111222233334444555566667777888891c2";

  const baseSnapshot: EvidenceSnapshot = {
    version: "1.0.0",
    capturedAt: "2026-12-03T04:00:00.000Z",
    capturedAtMs: 1764734400000,
    ticketId: "BUG-REPLAY-1",
    page: {
      url: `https://app.example.com/perpetual/BTC.PERP_USDC?token=raw_secret`,
      origin: "https://app.example.com",
      hostname: "app.example.com",
      pathname: "/perpetual/BTC.PERP_USDC",
      title: "BTC.PERP_USDC | ExampleApp",
      userAgent: "Chrome/135",
      viewport: { width: 1440, height: 900, devicePixelRatio: 1 }
    },
    http: [
      {
        id: "h1",
        source: "fetch",
        method: "POST",
        url: "https://app.example.com/api/v1/order",
        requestHeaders: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SECRET_JWT}`,
          Cookie: "session=super_cookie_secret"
        },
        requestBody: JSON.stringify({
          symbol: "BTC.PERP_USDC",
          wallet: USER_WALLET,
          privateKey: SECRET_PRIVKEY
        }),
        status: 500,
        durationMs: 88,
        responseHeaders: { "Content-Type": "application/json" },
        responseBody: JSON.stringify({ code: 5001, msg: "margin insufficient" }),
        startedAt: 1764734395000,
        ts: 5000
      }
    ],
    ws: [
      {
        id: "w1",
        socketId: "ws1",
        url: "wss://ws.example.com/market",
        kind: "message",
        payload: JSON.stringify({
          channel: "ticker",
          symbol: "BTC.PERP_USDC",
          price: "95120.5",
          userWallet: USER_WALLET
        }),
        wallTs: 1764734396000,
        ts: 6000
      }
    ],
    console: [
      {
        id: "c1",
        level: "error",
        message: `Order failed with Bearer ${SECRET_JWT}`,
        wallTs: 1764734397000,
        ts: 7000
      }
    ],
    timeline: {
      clockOriginMs: 1764734390000,
      rrwebEnabled: true,
      bucketCount: 2,
      eventCount: 3,
      durationMs: 10000
    },
    captureScopeNote: "test scope"
  };

  const sampleEvents: RrwebEventLike[] = [
    {
      type: RRWEB_EVENT_TYPE.Meta,
      timestamp: 1764734390000,
      data: {
        href: "https://app.example.com/perpetual/BTC.PERP_USDC",
        width: 1440,
        height: 900
      }
    },
    {
      type: RRWEB_EVENT_TYPE.FullSnapshot,
      timestamp: 1764734390010,
      data: {
        node: {
          type: 0,
          id: 1,
          childNodes: [
            {
              type: 2,
              id: 2,
              tagName: "div",
              attributes: {},
              childNodes: [
                {
                  type: 3,
                  id: 3,
                  textContent: `BTC.PERP_USDC wallet=${USER_WALLET} pk=${SECRET_PRIVKEY}`
                }
              ]
            }
          ]
        }
      }
    }
  ];

  it("generates zero-CDN offline HTML with gzip+base64 payload and 100% secret redaction", async () => {
    const res = await buildReplayCapsuleHtml(baseSnapshot, sampleEvents, {
      maskWalletAddress: true,
      title: "ExampleApp BTC 离线时光机测试",
      keyframeDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg=="
    });

    expect(res.compressed).toBe(true);
    expect(res.sizeBytes).toBeLessThan(3 * 1024 * 1024);
    expect(res.domEventCount).toBe(2);

    // 1. Zero external script/stylesheet/CDN tags
    expect(res.html).not.toMatch(/<script[^>]+src=/i);
    expect(res.html).not.toMatch(/<link[^>]+href=/i);
    expect(res.html).toContain('data-encoding="gzip+base64"');
    expect(res.html).toContain("ExampleApp BTC 离线时光机测试");

    // 2. Zero raw secrets in HTML
    expect(res.html).not.toContain(SECRET_JWT);
    expect(res.html).not.toContain(SECRET_PRIVKEY);
    expect(res.html).not.toContain("super_cookie_secret");
    expect(res.html).not.toContain("raw_secret");
    expect(res.html).not.toContain(USER_WALLET);

    // 3. Round-trip decompress gzip+base64 payload & verify integrity + redaction
    const match = /<script id="repro-capsule-data"[^>]*>([\s\S]*?)<\/script>/.exec(res.html);
    expect(match).not.toBeNull();
    const decoded = await gunzipBase64ToJson(match![1].trim());
    const decodedStr = JSON.stringify(decoded);

    expect(decodedStr).not.toContain(SECRET_JWT);
    expect(decodedStr).not.toContain(SECRET_PRIVKEY);
    expect(decodedStr).not.toContain("super_cookie_secret");
    expect(decodedStr).not.toContain(USER_WALLET);
    expect(decodedStr).toContain("[REDACTED_PRIVKEY]");
    expect(decodedStr).toContain("0x8a3f...91c2");
    expect(decodedStr).toContain("BTC.PERP_USDC");
    expect(decoded.keyframeDataUrl).toBe("data:image/jpeg;base64,/9j/4AAQSkZJRg==");
    expect(Array.isArray(decoded.rrwebEvents)).toBe(true);
    expect((decoded.rrwebEvents as unknown[]).length).toBe(2);

    // 4. Verify all executable inline <script> blocks have valid JS syntax
    const scriptBlocks = [...res.html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    expect(scriptBlocks.length).toBe(3); // data + rrwebReplay + player runtime
    expect(() => new Function(scriptBlocks[1][1])).not.toThrow();
    expect(() => new Function(scriptBlocks[2][1])).not.toThrow();
  });

  it("pads single rrweb event to >=2 events so Replayer never throws", async () => {
    const res = await buildReplayCapsuleHtml(baseSnapshot, [sampleEvents[1]], {
      maskWalletAddress: true
    });
    expect(res.domEventCount).toBe(2);
  });

  it("embeds canvasFrames and redacted steps, and exports valid .repro.gz + shared viewer HTML", async () => {
    const { buildReplayDataGzip, buildSharedViewerHtml } = await import("./capsule_builder");

    const canvasFrames = [
      {
        id: "kf-1",
        ts: 1764734392000,
        rect: { x: 10, y: 60, width: 800, height: 480, dpr: 2, viewportW: 1440, viewportH: 900 },
        dataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
        bytes: 18000,
        reason: "interval"
      }
    ];
    const steps = [
      {
        id: "st-1",
        index: 1,
        title: `切换 15m K 线 wallet=${USER_WALLET}`,
        status: "pass" as const,
        ts: 2000,
        wallTs: 1764734392000
      },
      {
        id: "st-2",
        index: 2,
        title: "模拟断言失败",
        status: "fail" as const,
        ts: 5000,
        wallTs: 1764734395000,
        detail: `Bearer ${SECRET_JWT}`
      }
    ];

    const dataRes = await buildReplayDataGzip(baseSnapshot, sampleEvents, {
      maskWalletAddress: true,
      canvasFrames,
      steps
    });

    expect(dataRes.compressed).toBe(true);
    expect(dataRes.canvasFrameCount).toBe(1);
    expect(dataRes.stepCount).toBe(2);
    // Valid gzip magic header
    expect(dataRes.gzipBytes[0]).toBe(0x1f);
    expect(dataRes.gzipBytes[1]).toBe(0x8b);

    // Round-trip decompress .repro.gz
    const stream = new Blob([dataRes.gzipBytes as unknown as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const decoded = JSON.parse(await new Response(stream).text()) as Record<string, unknown>;
    const decodedStr = JSON.stringify(decoded);
    expect(decodedStr).not.toContain(SECRET_JWT);
    expect(decodedStr).not.toContain(USER_WALLET);
    expect(decodedStr).toContain("0x8a3f...91c2");
    expect((decoded.canvasFrames as unknown[]).length).toBe(1);
    expect((decoded.steps as unknown[]).length).toBe(2);

    // Shared offline viewer HTML
    const viewerHtml = buildSharedViewerHtml();
    expect(viewerHtml).not.toMatch(/<script[^>]+src=/i);
    expect(viewerHtml).not.toMatch(/<link[^>]+href=/i);
    expect(viewerHtml).toContain("viewer-dropzone");
    expect(viewerHtml).toContain("viewer-file-input");
    expect(viewerHtml).not.toContain('id="repro-capsule-data"');

    const viewerScripts = [...viewerHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    expect(viewerScripts.length).toBe(2); // rrwebReplay + player runtime
    expect(() => new Function(viewerScripts[0][1])).not.toThrow();
    expect(() => new Function(viewerScripts[1][1])).not.toThrow();
  });

  it("normalizes out-of-order/drifted canvasFrames and backward rrwebEvents while redacting actions", async () => {
    const { buildCapsulePayload } = await import("./capsule_builder");

    const base = 1764734390000;
    const unorderedCanvasFrames = [
      {
        id: "kf-2",
        seq: 2,
        ts: base + 4000,
        perfTs: 4000,
        rect: { x: 10, y: 60, width: 800, height: 480, dpr: 2, viewportW: 1440, viewportH: 900 },
        dataUrl: "data:image/jpeg;base64,/9j/frame2",
        bytes: 12000,
        reason: "interaction"
      },
      {
        id: "kf-1",
        seq: 1,
        captureStartedAt: base + 1000,
        ts: base + 1450, // +450ms capture-complete offset
        perfTs: 1000,
        rect: { x: 10, y: 60, width: 800, height: 480, dpr: 2, viewportW: 1440, viewportH: 900 },
        dataUrl: "data:image/jpeg;base64,/9j/frame1",
        bytes: 12000,
        reason: "interaction"
      }
    ];

    const backwardEvents = [
      { type: 4, timestamp: base, data: { width: 1280, height: 800 } },
      { type: 2, timestamp: base + 500, data: {} },
      { type: 3, timestamp: base + 300, data: { source: 0 } }, // backward timestamp
      { type: 3, timestamp: base + 5000, data: { source: 2 } }
    ];

    const snapWithActions = {
      ...baseSnapshot,
      actions: [
        {
          id: "act-1",
          seq: 1,
          kind: "input" as const,
          ts: 1200,
          wallTs: base + 1200,
          value: `Bearer ${SECRET_JWT}`,
          url: `https://app.example.com/login?token=raw_tok&wallet=${USER_WALLET}`
        }
      ]
    };

    const built = await buildCapsulePayload(snapWithActions, backwardEvents, {
      maskWalletAddress: true,
      canvasFrames: unorderedCanvasFrames
    });

    const parsed = JSON.parse(built.jsonStr) as {
      canvasFrames: Array<{ id: string; ts: number; timelineCorrection?: { reason: string } }>;
      rrwebEvents: Array<{ timestamp: number }>;
      actions: Array<{ value?: string; url?: string }>;
      timelineDiagnostics?: {
        canvas: { correctedCount: number; reorderedCount: number };
        rrweb: { correctedCount: number };
      };
    };

    // Keyframes must be strictly ordered kf-1 -> kf-2 with captureStartedAt restored
    expect(parsed.canvasFrames.map((f) => f.id)).toEqual(["kf-1", "kf-2"]);
    expect(parsed.canvasFrames[0].ts).toBe(base + 1000);
    expect(parsed.canvasFrames[0].timelineCorrection).toBeDefined();
    expect(parsed.canvasFrames[1].ts).toBe(base + 4000);

    // rrweb timestamps must be monotonically non-decreasing
    for (let i = 1; i < parsed.rrwebEvents.length; i++) {
      expect(parsed.rrwebEvents[i].timestamp).toBeGreaterThanOrEqual(
        parsed.rrwebEvents[i - 1].timestamp
      );
    }

    // Diagnostics recorded
    expect(parsed.timelineDiagnostics?.canvas.correctedCount).toBeGreaterThanOrEqual(1);
    expect(parsed.timelineDiagnostics?.canvas.reorderedCount).toBeGreaterThanOrEqual(1);
    expect(parsed.timelineDiagnostics?.rrweb.correctedCount).toBe(1);

    // Actions redacted
    expect(built.jsonStr).not.toContain(SECRET_JWT);
    expect(built.jsonStr).not.toContain(USER_WALLET);
    expect(parsed.actions).toHaveLength(1);
  });
});
