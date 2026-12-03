import { describe, expect, it } from "vitest";
import {
  CAPTURE_BOUNDARY_DISCLAIMER,
  formatAllRedactedCurls,
  formatJiraMarkdown
} from "./jira_formatter";
import { buildArchiveFilename, buildWatermarkText } from "./screenshot";
import type { EvidenceSnapshot } from "../shared/types";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

function makeSnapshot(): EvidenceSnapshot {
  return {
    version: "0.1.0",
    capturedAt: "2026-12-03T02:30:00.000Z",
    capturedAtMs: new Date("2026-12-03T10:30:00+08:00").getTime(),
    ticketId: "ISSUE-1042",
    page: {
      url: "https://staging.example.com/perpetual/BTC-USDC?token=should_hide",
      origin: "https://staging.example.com",
      hostname: "staging.example.com",
      pathname: "/perpetual/BTC-USDC",
      title: "ExampleApp Perp",
      userAgent: "Mozilla/5.0 Chrome/131.0",
      viewport: { width: 1440, height: 900, devicePixelRatio: 2 }
    },
    http: [
      {
        id: "h1",
        source: "fetch",
        method: "GET",
        url: "https://staging.example.com/api/v1/ticker",
        requestHeaders: { Accept: "application/json" },
        status: 200,
        durationMs: 32,
        responseHeaders: { "Content-Type": "application/json" },
        responseBody: JSON.stringify({ code: 0, baseToken: "BTC", markPrice: "62000.50" }),
        startedAt: 1733194000000,
        ts: 100
      },
      {
        id: "h2",
        source: "fetch",
        method: "POST",
        url: "https://staging.example.com/api/v1/order",
        requestHeaders: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SAMPLE_JWT}`,
          "x-custom-sig": "0xsecret_sig"
        },
        requestBody: JSON.stringify({
          baseToken: "BTC",
          quoteToken: "USDC",
          liqPrice: "58000.00"
        }),
        status: 500,
        durationMs: 140,
        responseHeaders: { "Content-Type": "application/json" },
        responseBody: JSON.stringify({ code: 5001, msg: "margin engine timeout" }),
        startedAt: 1733194001000,
        ts: 200
      }
    ],
    ws: Array.from({ length: 12 }, (_, idx) => ({
      id: `ws-${idx}`,
      socketId: "s1",
      url: "wss://staging.example.com/ws",
      kind: "message" as const,
      payload: JSON.stringify({ seq: idx + 1, pos_size: idx === 11 ? "0" : "0.5" }),
      wallTs: 1733194000000 + idx * 100,
      ts: 300 + idx * 100
    })),
    console: [
      {
        id: "c1",
        level: "error",
        message: "TypeError: Cannot read properties of undefined (reading 'size')",
        stack: "TypeError: ...\n  at PositionRow.tsx:42:11",
        wallTs: 1733194001500,
        ts: 450
      }
    ],
    captureScopeNote: "test"
  };
}

describe("jira_formatter", () => {
  it("renders ticket metadata, abnormal HTTP with redacted cURL, console stack, last 10 WS frames, and boundary disclaimer", () => {
    const md = formatJiraMarkdown(makeSnapshot());

    expect(md).toContain("ISSUE-1042");
    expect(md).toContain("staging.example.com");
    expect(md).toContain("/perpetual/BTC-USDC");
    expect(md).not.toContain("should_hide");
    expect(md).not.toContain(SAMPLE_JWT);
    expect(md).not.toContain("0xsecret_sig");

    // Abnormal HTTP section
    expect(md).toContain("失败 / 异常 HTTP 请求（1 条）");
    expect(md).toContain("HTTP 500");
    expect(md).toContain("Authorization: [REDACTED_HEADER]");
    expect(md).toContain("x-custom-sig: [REDACTED_HEADER]");
    expect(md).toContain('"baseToken":"BTC"');
    expect(md).toContain('"liqPrice":"58000.00"');

    // Console section
    expect(md).toContain("Cannot read properties of undefined");
    expect(md).toContain("PositionRow.tsx:42:11");

    // WS section capped to last 10 of 12
    expect(md).toContain("展示最近 10 / 12 帧");
    expect(md).not.toContain('"seq":1,');
    expect(md).toContain('"seq":12');

    // Boundary disclaimer
    expect(md).toContain(CAPTURE_BOUNDARY_DISCLAIMER);
    expect(md).toContain("不含跨域认证/支付 iframe");
  });

  it("formatAllRedactedCurls exports all HTTP requests safely redacted", () => {
    const txt = formatAllRedactedCurls(makeSnapshot());
    expect(txt).toContain("# Total Requests: 2");
    expect(txt).toContain("/api/v1/ticker");
    expect(txt).toContain("/api/v1/order");
    expect(txt).not.toContain(SAMPLE_JWT);
  });

  it("excludes no-cors opaque responses (status=0) from abnormal HTTP alerts while keeping real network failures", () => {
    const snap = makeSnapshot();
    snap.http = [
      {
        id: "ga-opaque",
        source: "fetch",
        method: "POST",
        url: "https://www.google-analytics.com/g/collect?v=2",
        requestHeaders: {},
        status: 0,
        opaque: true,
        durationMs: 120,
        responseHeaders: {},
        startedAt: 1733194000000,
        ts: 100
      },
      {
        id: "net-fail",
        source: "fetch",
        method: "GET",
        url: "/dex/apis/papi/v1/timestamp",
        requestHeaders: { Accept: "application/json" },
        status: 0,
        error: "TypeError: Failed to fetch",
        durationMs: 50,
        responseHeaders: {},
        startedAt: 1733194000500,
        ts: 150
      }
    ];

    const md = formatJiraMarkdown(snap);
    expect(md).toContain("失败 / 异常 HTTP 请求（1 条）");
    expect(md).not.toContain("google-analytics.com");
    expect(md).toContain("curl -X GET 'https://staging.example.com/dex/apis/papi/v1/timestamp'");

    const curls = formatAllRedactedCurls(snap);
    expect(curls).toContain("status=opaque(no-cors)");
    expect(curls).toContain("curl -X GET 'https://staging.example.com/dex/apis/papi/v1/timestamp'");
  });
});

describe("screenshot helpers", () => {
  it("formats structured archive paths for screenshot and bundle modes", () => {
    const dt = new Date(2026, 11, 3, 14, 5, 9); // 2026-12-03 14:05:09 local
    const shotPath = buildArchiveFilename("screenshot", {
      timestamp: dt,
      ticketId: "ISSUE-1042",
      pathname: "/perpetual/BTC-USDC"
    });
    const zipPath = buildArchiveFilename("bundle", {
      timestamp: dt,
      ticketId: "ISSUE-1042",
      pathname: "/perpetual/BTC-USDC"
    });
    expect(shotPath).toBe("ReproReel-Evidence/2026-12-03_ISSUE-1042/140509_perpetual_BTC-USDC.png");
    expect(zipPath).toBe("ReproReel-Evidence/2026-12-03_ISSUE-1042/bug_140509_perpetual_BTC-USDC.zip");
  });

  it("builds watermark text containing timestamp, host, route, ticket, and version", () => {
    const text = buildWatermarkText({
      timestamp: new Date(2026, 11, 3, 14, 5, 9),
      hostname: "staging.example.com",
      pathname: "/perpetual/BTC-USDC",
      ticketId: "ISSUE-1042",
      version: "0.1.0"
    });
    expect(text).toContain("2026-12-03 14:05:09");
    expect(text).toContain("staging.example.com");
    expect(text).toContain("/perpetual/BTC-USDC");
    expect(text).toContain("ISSUE-1042");
    expect(text).toContain("ReproReel v0.1");
  });
});
