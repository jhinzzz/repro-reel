import { describe, expect, it } from "vitest";
import {
  redactRrwebEvents,
  RRWEB_EVENT_TYPE,
  RrwebBucketRing
} from "./rrweb_ring";
import type { RrwebEventLike } from "../shared/types";

function makeMeta(ts: number, href = "https://app.example.com/perpetual/BTC.PERP_USDC"): RrwebEventLike {
  return {
    type: RRWEB_EVENT_TYPE.Meta,
    timestamp: ts,
    data: { href, width: 1440, height: 900 }
  };
}

function makeFullSnapshot(ts: number, label: string): RrwebEventLike {
  return {
    type: RRWEB_EVENT_TYPE.FullSnapshot,
    timestamp: ts,
    data: {
      node: {
        type: 0,
        id: 1,
        childNodes: [
          {
            type: 2,
            id: 2,
            tagName: "div",
            attributes: { "data-bucket": label },
            childNodes: [{ type: 3, id: 3, textContent: `bucket-${label}` }]
          }
        ]
      },
      initialOffset: { left: 0, top: 0 }
    }
  };
}

function makeIncremental(ts: number, text: string): RrwebEventLike {
  return {
    type: RRWEB_EVENT_TYPE.IncrementalSnapshot,
    timestamp: ts,
    data: {
      source: 0,
      texts: [{ id: 3, value: text }],
      attributes: [],
      removes: [],
      adds: []
    }
  };
}

describe("RrwebBucketRing (3-bucket segmented ring buffer)", () => {
  it("exports cleanly when only 1 bucket (<10s) has been recorded", () => {
    const ring = new RrwebBucketRing(3);
    ring.push(makeMeta(1000), false);
    ring.push(makeFullSnapshot(1001, "b1"), false);
    ring.push(makeIncremental(2500, "price 95000"), false);
    ring.push(makeIncremental(4000, "price 95100"), false);

    const exported = ring.exportEvents();
    expect(exported).toHaveLength(4);
    expect(exported[0].type).toBe(RRWEB_EVENT_TYPE.Meta);
    expect(exported[1].type).toBe(RRWEB_EVENT_TYPE.FullSnapshot);

    const status = ring.getStatus(true);
    expect(status.recording).toBe(true);
    expect(status.bucketCount).toBe(1);
    expect(status.eventCount).toBe(4);
    expect(status.durationMs).toBe(3000);
    expect(status.hasFullSnapshot).toBe(true);
  });

  it("keeps Meta + FullSnapshot checkout pair in the same bucket and evicts oldest beyond 3 buckets", () => {
    const ring = new RrwebBucketRing(3);

    // Bucket 1 (t=0s..9s)
    ring.push(makeMeta(0), false);
    ring.push(makeFullSnapshot(1, "b1"), false);
    ring.push(makeIncremental(5000, "b1-inc"), false);

    // Bucket 2 (t=10s..19s) — checkout emits Meta(true) then FullSnapshot(true)
    ring.push(makeMeta(10000), true);
    ring.push(makeFullSnapshot(10001, "b2"), true);
    ring.push(makeIncremental(15000, "b2-inc"), false);

    // Bucket 3 (t=20s..29s)
    ring.push(makeMeta(20000), true);
    ring.push(makeFullSnapshot(20001, "b3"), true);
    ring.push(makeIncremental(25000, "b3-inc"), false);

    expect(ring.getStatus(true).bucketCount).toBe(3);

    // Bucket 4 (t=30s..35s) — must evict Bucket 1, keeping Buckets 2, 3, 4
    ring.push(makeMeta(30000), true);
    ring.push(makeFullSnapshot(30001, "b4"), true);
    ring.push(makeIncremental(35000, "b4-inc"), false);

    const status = ring.getStatus(true);
    expect(status.bucketCount).toBe(3);
    expect(status.durationMs).toBe(25000); // 10000 -> 35000

    const exported = ring.exportEvents();
    // Must start with Bucket 2's Meta + FullSnapshot (never white-screens!)
    expect(exported[0].type).toBe(RRWEB_EVENT_TYPE.Meta);
    expect(exported[0].timestamp).toBe(10000);
    expect(exported[1].type).toBe(RRWEB_EVENT_TYPE.FullSnapshot);
    expect(JSON.stringify(exported[1])).toContain("bucket-b2");
    expect(JSON.stringify(exported)).not.toContain("bucket-b1");
    expect(JSON.stringify(exported)).toContain("bucket-b4");
  });

  it("ignores leading incremental events before first FullSnapshot", () => {
    const ring = new RrwebBucketRing(3);
    ring.push(makeIncremental(100, "orphan"), false);
    expect(ring.exportEvents()).toEqual([]);
    expect(ring.getStatus(true).hasFullSnapshot).toBe(false);
  });
});

describe("redactRrwebEvents & offline sanitization", () => {
  const PRIVKEY = "0x" + "a1b2c3d4".repeat(8);
  const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjQyfQ.signaturePart1234567890";
  const WALLET = "0x8a3f1111222233334444555566667777888891c2";

  it("redacts private keys, JWTs, Bearer tokens, emails, phones, and wallet addresses across DOM trees", () => {
    const events: RrwebEventLike[] = [
      makeMeta(
        1000,
        `https://app.example.com/trade?token=secret123&wallet=${WALLET}`
      ),
      {
        type: RRWEB_EVENT_TYPE.FullSnapshot,
        timestamp: 1001,
        data: {
          node: {
            type: 0,
            id: 1,
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "div",
                attributes: {
                  "data-auth": `Bearer ${JWT}`,
                  "data-wallet": WALLET
                },
                childNodes: [
                  {
                    type: 3,
                    id: 3,
                    textContent: `key=${PRIVKEY} email=alice.tester@example.com phone=13812345678`
                  }
                ]
              }
            ]
          }
        }
      },
      {
        type: RRWEB_EVENT_TYPE.IncrementalSnapshot,
        timestamp: 2000,
        data: {
          source: 0,
          texts: [{ id: 3, value: `jwt=${JWT} addr=${WALLET}` }],
          attributes: [
            { id: 2, attributes: { title: `priv=${PRIVKEY}` } }
          ],
          adds: []
        }
      }
    ];

    const safe = redactRrwebEvents(events, { maskWalletAddress: true }, false);
    const serialized = JSON.stringify(safe);

    expect(serialized).not.toContain(PRIVKEY);
    expect(serialized).not.toContain(JWT);
    expect(serialized).not.toContain("secret123");
    expect(serialized).not.toContain("alice.tester@example.com");
    expect(serialized).not.toContain("13812345678");
    expect(serialized).not.toContain(WALLET);

    expect(serialized).toContain("[REDACTED_PRIVKEY]");
    expect(serialized).toContain("[REDACTED_JWT]");
    expect(serialized).toContain("al***@example.com");
    expect(serialized).toContain("138****5678");
    expect(serialized).toContain("0x8a3f...91c2");
  });

  it("neutralizes external network URLs when offlineSanitize=true while preserving inlined CSS", () => {
    const events: RrwebEventLike[] = [
      {
        type: RRWEB_EVENT_TYPE.FullSnapshot,
        timestamp: 1000,
        data: {
          node: {
            type: 2,
            id: 1,
            tagName: "html",
            attributes: {},
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "head",
                attributes: {},
                childNodes: [
                  {
                    type: 2,
                    id: 3,
                    tagName: "link",
                    attributes: {
                      rel: "stylesheet",
                      href: "https://cdn.example.com/app.css",
                      _cssText: "body{background:url(https://cdn.example.com/bg.png);color:#fff}"
                    }
                  },
                  {
                    type: 2,
                    id: 4,
                    tagName: "link",
                    attributes: { rel: "preload", href: "https://cdn.example.com/font.woff2" }
                  },
                  {
                    type: 2,
                    id: 5,
                    tagName: "script",
                    attributes: { src: "https://cdn.example.com/app.js" }
                  }
                ]
              },
              {
                type: 2,
                id: 6,
                tagName: "img",
                attributes: {
                  src: "https://app.example.com/btc.png",
                  srcset: "https://app.example.com/btc@2x.png 2x"
                }
              }
            ]
          }
        }
      }
    ];

    const sanitized = redactRrwebEvents(events, { maskWalletAddress: true }, true);
    const json = JSON.stringify(sanitized);

    expect(json).not.toContain("https://cdn.example.com");
    expect(json).not.toContain("https://app.example.com/btc.png");
    expect(json).toContain("color:#fff");
    expect(json).toContain("data:image/gif;base64,");
  });

  it("strips heavy TradingView / Chart iframe subtrees while keeping outer placeholder", () => {
    const events: RrwebEventLike[] = [
      {
        type: RRWEB_EVENT_TYPE.FullSnapshot,
        timestamp: 2000,
        data: {
          node: {
            type: 0,
            id: 1,
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "iframe",
                attributes: {
                  id: "tradingview_abc123",
                  title: "Financial Chart",
                  src: "/charting_library/en-tv-chart.html",
                  style: "width:100%;height:520px;"
                },
                childNodes: [
                  {
                    type: 0,
                    id: 3,
                    childNodes: [
                      {
                        type: 2,
                        id: 4,
                        tagName: "div",
                        attributes: { class: "chart-markup-table" },
                        childNodes: [
                          { type: 3, id: 5, textContent: "huge-internal-chart-dom-payload" }
                        ]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        }
      }
    ];

    const sanitized = redactRrwebEvents(events, { maskWalletAddress: true }, true);
    const json = JSON.stringify(sanitized);

    expect(json).not.toContain("huge-internal-chart-dom-payload");
    expect(json).not.toContain("chart-markup-table");
    expect(json).toContain("tradingview_abc123");
    expect(json).toContain("height:520px");
  });
});

