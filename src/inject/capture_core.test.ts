import { describe, expect, it, vi } from "vitest";
import { createCaptureStore, formatCspViolationRecord } from "./capture_core";
import type { PageMeta } from "../shared/types";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const SAMPLE_PRIVKEY =
  "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const SAMPLE_WALLET = "0x8a3f90b7c21d4e6f8a0123456789abcdef0191c2";

function mockPageMeta(): PageMeta {
  return {
    url: "https://staging.example.com/perpetual/BTC-USDC?token=page_url_secret",
    origin: "https://staging.example.com",
    hostname: "staging.example.com",
    pathname: "/perpetual/BTC-USDC",
    title: "ExampleApp Perp",
    userAgent: "Playwright/1.56",
    viewport: { width: 1280, height: 800, devicePixelRatio: 1 }
  };
}

describe("window.__REPRO_REEL__ core store & zero-secret-in-memory invariant", () => {
  it("redacts all credentials immediately at ingest BEFORE storing in memory buffers", () => {
    const store = createCaptureStore({
      mode: "init-script",
      getPageMeta: mockPageMeta
    });

    store.pushHttp({
      id: "h1",
      source: "fetch",
      method: "POST",
      url: "https://staging.example.com/api/v1/order?access_token=raw_q_tok&symbol=BTC-USDC",
      requestHeaders: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SAMPLE_JWT}`,
        "x-api-secret": "0xraw_hmac_sig",
        "x-session-token": "raw_session_tok",
        Cookie: "sid=raw_cookie"
      },
      requestBody: JSON.stringify({
        baseToken: "BTC",
        liqPrice: "58000.50",
        signature: "0xraw_body_sig",
        privKey: SAMPLE_PRIVKEY,
        wallet: SAMPLE_WALLET
      }),
      status: 500,
      durationMs: 95,
      responseHeaders: {
        "Content-Type": "application/json",
        "Set-Cookie": "sid=raw_set_cookie"
      },
      responseBody: JSON.stringify({
        code: 0,
        errCode: "MARGIN_ERR",
        jwt: SAMPLE_JWT
      }),
      startedAt: 1733194000000,
      ts: 100
    });

    store.pushWs({
      id: "w1",
      socketId: "s1",
      url: "wss://staging.example.com/ws?token=raw_ws_tok",
      kind: "message",
      payload: JSON.stringify({
        channel: "positions",
        code: 0,
        baseToken: "BTC",
        authToken: "raw_ws_auth",
        secretKey: SAMPLE_PRIVKEY
      }),
      wallTs: 1733194000100,
      ts: 150
    });

    store.pushConsole({
      id: "c1",
      level: "error",
      message: `Auth failed Bearer raw_bearer_999888777 for alice@example.com 13812345678`,
      stack: `at login (https://staging.example.com/app.js?api_key=raw_stack_key:12:3)`,
      wallTs: 1733194000200,
      ts: 200
    });

    // Inspect INTERNAL ring buffers directly: ZERO raw secrets may exist in memory!
    const internalDump = JSON.stringify({
      http: store.httpBuffer.toArray(),
      ws: store.wsBuffer.toArray(),
      console: store.consoleBuffer.toArray()
    });

    const forbiddenSecrets = [
      SAMPLE_JWT,
      SAMPLE_PRIVKEY,
      "raw_q_tok",
      "0xraw_hmac_sig",
      "raw_session_tok",
      "raw_cookie",
      "raw_set_cookie",
      "0xraw_body_sig",
      "raw_ws_tok",
      "raw_ws_auth",
      "raw_bearer_999888777",
      "alice@example.com",
      "13812345678",
      "raw_stack_key"
    ];
    for (const s of forbiddenSecrets) {
      expect(internalDump).not.toContain(s);
    }

    // Protected exchange business fields are preserved in memory
    const storedHttp = store.httpBuffer.toArray()[0];
    expect(storedHttp.requestBody).toContain('"baseToken":"BTC"');
    expect(storedHttp.requestBody).toContain('"liqPrice":"58000.50"');
    expect(storedHttp.responseBody).toContain('"code":0');
  });

  it("exposes frozen API with status(), getEvidence(), formatJira(), clear(), and init-script triggerCapture()", async () => {
    const store = createCaptureStore({
      mode: "init-script",
      getPageMeta: mockPageMeta
    });

    expect(Object.isFrozen(store.api)).toBe(true);

    store.pushHttp({
      id: "h-ok",
      source: "fetch",
      method: "GET",
      url: "https://staging.example.com/api/v1/ticker",
      requestHeaders: { Accept: "application/json" },
      status: 200,
      durationMs: 12,
      responseHeaders: { "Content-Type": "application/json" },
      responseBody: JSON.stringify({ code: 0, baseToken: "BTC" }),
      startedAt: 1733194000000,
      ts: 10
    });

    store.pushHttp({
      id: "h-err",
      source: "fetch",
      method: "POST",
      url: "https://staging.example.com/api/v1/order",
      requestHeaders: { Authorization: `Bearer ${SAMPLE_JWT}` },
      requestBody: JSON.stringify({ wallet: SAMPLE_WALLET, baseToken: "BTC" }),
      status: 502,
      durationMs: 88,
      responseHeaders: {},
      responseBody: JSON.stringify({ code: 5002, msg: "bad gateway" }),
      startedAt: 1733194000500,
      ts: 50
    });

    store.pushConsole({
      id: "c-warn",
      level: "warn",
      message: "minor deprecation",
      wallTs: 1733194000600,
      ts: 60
    });
    store.pushConsole({
      id: "c-err",
      level: "error",
      message: `crash for ${SAMPLE_WALLET}`,
      wallTs: 1733194000700,
      ts: 70
    });

    const st = store.api.status();
    expect(st.ready).toBe(true);
    expect(st.mode).toBe("init-script");
    expect(st.url).not.toContain("page_url_secret");
    expect(st.counts).toEqual({
      http: 2,
      ws: 0,
      console: 2,
      dom: 0,
      steps: 0,
      canvasFrames: 0
    });

    // getEvidence default masks wallet & includes cURL
    const ev = store.api.getEvidence({ ticket: "BUG-777" });
    expect(ev.ticketId).toBe("BUG-777");
    expect(ev.http).toHaveLength(2);
    expect(ev.http[1].curl).toContain("Authorization: [REDACTED_HEADER]");
    expect(ev.http[1].curl).toContain("0x8a3f...91c2");
    expect(ev.http[1].curl).not.toContain(SAMPLE_WALLET);

    // onlyErrors filters out HTTP 200 and console.warn
    const errOnly = store.api.getEvidence({ onlyErrors: true, maskWallet: false });
    expect(errOnly.http).toHaveLength(1);
    expect(errOnly.http[0].status).toBe(502);
    expect(errOnly.console).toHaveLength(1);
    expect(errOnly.console[0].level).toBe("error");
    expect(errOnly.console[0].message).toContain(SAMPLE_WALLET);

    // formatJira with custom title
    const md = store.api.formatJira({ ticket: "BUG-777", title: "强平后仓位未清空" });
    expect(md).toContain("## 强平后仓位未清空（ReproReel v1.0.0）");
    expect(md).toContain("BUG-777");

    // triggerCapture in init-script mode
    const trig = await store.api.triggerCapture({
      mode: "bundle",
      ticket: "BUG-777",
      title: "Agent Bug"
    });
    expect(trig.ok).toBe(true);
    expect(trig.mode).toBe("init-script");
    expect(trig.evidence?.ticketId).toBe("BUG-777");
    expect(trig.reportMarkdown).toContain("Agent Bug");
    expect(trig.hint).toContain("pack-evidence.mjs");

    // clear() empties all buffers
    expect(store.api.clear()).toEqual({ ok: true });
    expect(store.api.status().counts).toEqual({
      http: 0,
      ws: 0,
      console: 0,
      dom: 0,
      steps: 0,
      canvasFrames: 0
    });
  });

  it("supports markStep, setCanvasOverlayMode, and pushCanvasFrame with redaction", () => {
    const onStep = vi.fn();
    const onSetCanvasOverlayMode = vi.fn();
    const store = createCaptureStore({
      mode: "init-script",
      getPageMeta: mockPageMeta,
      onStep,
      onSetCanvasOverlayMode
    });

    const s1 = store.api.markStep("打开 BTC.PERP 页面", "pass");
    const s2 = store.api.markStep("断言失败", "fail", `Bearer ${SAMPLE_JWT}`);
    expect(s1.index).toBe(1);
    expect(s1.status).toBe("pass");
    expect(s2.index).toBe(2);
    expect(s2.detail).not.toContain(SAMPLE_JWT);
    expect(onStep).toHaveBeenCalledTimes(2);

    const kStatus = store.api.setCanvasOverlayMode(true, { intervalMs: 1800 });
    expect(kStatus.enabled).toBe(true);
    expect(kStatus.intervalMs).toBe(1800);
    expect(onSetCanvasOverlayMode).toHaveBeenCalledWith(true, { intervalMs: 1800 });

    const kf = store.api.pushCanvasFrame({
      ts: Date.now(),
      rect: { x: 0, y: 50, width: 800, height: 500, dpr: 2, viewportW: 1440, viewportH: 900 },
      dataUrl: "data:image/jpeg;base64,/9j/4AAQ",
      bytes: 18500,
      reason: "step"
    });
    expect(kf.id).toBeTruthy();

    const ev = store.api.getEvidence();
    expect(ev.steps).toHaveLength(2);
    expect(ev.canvasFrames).toHaveLength(1);
    expect(store.api.status().counts.steps).toBe(2);
    expect(store.api.status().counts.canvasFrames).toBe(1);
  });

  it("delegates triggerCapture to extension bridge when mode === 'extension'", async () => {
    const onExtTrigger = vi.fn().mockResolvedValue({
      ok: true,
      mode: "extension",
      filename: "ReproReel-Evidence/2026-12-03_BUG-88/bug_110000_perpetual.zip",
      reportMarkdown: "## mock",
      counts: { http: 1, ws: 2, console: 0 }
    });

    const store = createCaptureStore({
      mode: "extension",
      getPageMeta: mockPageMeta,
      onExtensionTriggerCapture: onExtTrigger
    });

    const res = await store.api.triggerCapture({
      mode: "bundle",
      caseId: "BUG-88",
      title: "Extension Trigger"
    });
    expect(onExtTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "bundle", ticket: "BUG-88", title: "Extension Trigger" })
    );
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("extension");
    expect(res.filename).toContain("BUG-88");
  });

  it("supports disable()/enable() lifecycle and stops recording while disabled", () => {
    const onDisable = vi.fn();
    const onEnable = vi.fn();
    const store = createCaptureStore({
      mode: "init-script",
      getPageMeta: mockPageMeta,
      onDisable,
      onEnable
    });

    store.pushConsole({
      id: "c-before",
      level: "error",
      message: "before disable",
      wallTs: 1733194000000,
      ts: 10
    });
    expect(store.api.status().counts.console).toBe(1);
    expect(store.api.disabled).toBe(false);

    expect(store.api.disable()).toEqual({ ok: true, disabled: true });
    expect(onDisable).toHaveBeenCalledTimes(1);
    expect(store.api.disabled).toBe(true);
    expect(store.api.status().disabled).toBe(true);
    expect(store.api.status().counts.console).toBe(0);

    // Pushes while disabled are ignored
    store.pushConsole({
      id: "c-during",
      level: "error",
      message: "while disabled",
      wallTs: 1733194000100,
      ts: 20
    });
    expect(store.api.status().counts.console).toBe(0);

    expect(store.api.enable()).toEqual({ ok: true, disabled: false });
    expect(onEnable).toHaveBeenCalledTimes(1);
    expect(store.api.disabled).toBe(false);

    store.pushConsole({
      id: "c-after",
      level: "error",
      message: "after enable",
      wallTs: 1733194000200,
      ts: 30
    });
    expect(store.api.status().counts.console).toBe(1);
  });

  it("formats and redacts CSP violation records with level='csp_violation' and Jira summary", () => {
    const store = createCaptureStore({
      mode: "init-script",
      getPageMeta: mockPageMeta
    });

    const { record, dedupKey } = formatCspViolationRecord({
      effectiveDirective: "script-src",
      blockedURI: "https://evil.example/a.js?token=secret123",
      disposition: "enforce",
      sourceFile: "https://app.example.com/main.js?email=qa@example.com",
      lineNumber: 42,
      columnNumber: 7
    });

    expect(record.level).toBe("csp_violation");
    expect(record.message).toContain("script-src");
    expect(record.message).not.toContain("secret123");
    expect(record.message).not.toContain("qa@example.com");
    expect(dedupKey).toContain("script-src|");

    store.pushConsole(record);
    const md = store.api.formatJira({ ticket: "BUG-CSP-1" });
    expect(md).toContain("含 CSP 1 条");
    expect(md).toContain("[CSP_VIOLATION]");
  });
});
