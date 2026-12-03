import { describe, expect, it } from "vitest";
import {
  ALLOWED_HEADERS,
  buildRedactedCurl,
  isSensitiveKey,
  redactBody,
  redactEvidenceSnapshot,
  redactHeaders,
  redactHttpRecord,
  redactJsonValue,
  redactString,
  redactUrl,
  redactWsFrame
} from "./whitelist";
import type { EvidenceSnapshot, HttpRecord, WsFrameRecord } from "../shared/types";

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IlZlbGlvUUEifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const SAMPLE_PRIVKEY =
  "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const SAMPLE_WALLET = "0x8a3f90b7c21d4e6f8a0123456789abcdef0191c2";

describe("whitelist redaction - strict HTTP headers", () => {
  it("01. redacts Authorization header", () => {
    const out = redactHeaders({ Authorization: `Bearer ${SAMPLE_JWT}` });
    expect(out.Authorization).toBe("[REDACTED_HEADER]");
  });

  it("02. redacts x-custom-sig custom signature header", () => {
    const out = redactHeaders({ "x-custom-sig": "0xabcdef123456" });
    expect(out["x-custom-sig"]).toBe("[REDACTED_HEADER]");
  });

  it("03. redacts x-privy-token and any x-privy-* header", () => {
    const out = redactHeaders({
      "x-privy-token": SAMPLE_JWT,
      "X-Privy-App-Id": "clx12345"
    });
    expect(out["x-privy-token"]).toBe("[REDACTED_HEADER]");
    expect(out["X-Privy-App-Id"]).toBe("[REDACTED_HEADER]");
  });

  it("04. redacts Cookie and Set-Cookie headers", () => {
    const out = redactHeaders({
      Cookie: "sid=abc123; csrf=xyz",
      "Set-Cookie": "sid=new_secret; HttpOnly"
    });
    expect(out.Cookie).toBe("[REDACTED_HEADER]");
    expect(out["Set-Cookie"]).toBe("[REDACTED_HEADER]");
  });

  it("05. redacts X-Custom-Auth and X-Api-Key unknown headers by default (allowlist)", () => {
    const out = redactHeaders({
      "X-Custom-Auth": "super-secret",
      "X-Api-Key": "pk_live_123456",
      "X-Arbitrary-Header": "unknown-value"
    });
    expect(out["X-Custom-Auth"]).toBe("[REDACTED_HEADER]");
    expect(out["X-Api-Key"]).toBe("[REDACTED_HEADER]");
    expect(out["X-Arbitrary-Header"]).toBe("[REDACTED_HEADER]");
  });

  it("06. preserves all 11 allowlisted safe headers case-insensitively", () => {
    const input: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "X-Request-Id": "req-998877",
      "X-Trace-Id": "trace-112233",
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      Date: "Thu, 03 Dec 2026 02:30:00 GMT",
      "Cache-Control": "no-cache",
      "User-Agent": "Mozilla/5.0 Chrome/131.0",
      "CF-Ray": "8a1b2c3d4e5f-SJC",
      "Content-Length": "256"
    };
    const out = redactHeaders(input);
    expect(ALLOWED_HEADERS.size).toBe(11);
    for (const [k, v] of Object.entries(input)) {
      expect(out[k]).toBe(v);
    }
  });

  it("07. still applies value-level fallback inside allowlisted headers", () => {
    const out = redactHeaders({
      "X-Request-Id": `req-${SAMPLE_JWT}`,
      "User-Agent": `Agent/${SAMPLE_PRIVKEY}`
    });
    expect(out["X-Request-Id"]).toBe("req-[REDACTED_JWT]");
    expect(out["User-Agent"]).toBe("Agent/[REDACTED_PRIVKEY]");
  });
});

describe("whitelist redaction - JSON & Query precise credential interception", () => {
  it("08. redacts exact credential keys (token, secret, password, sig, mnemonic, otp)", () => {
    const out = redactJsonValue({
      token: "tok_123",
      secret: "sec_456",
      password: "P@ssword!",
      sig: "0xdeadbeef",
      mnemonic: "word1 word2 word3",
      otp: "654321",
      passphrase: "my-passphrase"
    }) as Record<string, unknown>;

    expect(out.token).toBe("[REDACTED]");
    expect(out.secret).toBe("[REDACTED]");
    expect(out.password).toBe("[REDACTED]");
    expect(out.sig).toBe("[REDACTED]");
    expect(out.mnemonic).toBe("[REDACTED]");
    expect(out.otp).toBe("[REDACTED]");
    expect(out.passphrase).toBe("[REDACTED]");
  });

  it("09. redacts compound credential keys with underscores and hyphens", () => {
    const out = redactJsonValue({
      access_token: "acc-1",
      "refresh-token": "ref-2",
      "api-secret": "sec-3",
      session_token: "sess-4",
      sms_code: "889900",
      verify_code: "112233",
      api_key: "key-5",
      private_key: "pk-6",
      csrf_token: "csrf-7"
    }) as Record<string, unknown>;

    for (const val of Object.values(out)) {
      expect(val).toBe("[REDACTED]");
    }
  });

  it("10. redacts nested JSON objects and arrays recursively", () => {
    const out = redactJsonValue({
      data: {
        users: [
          {
            id: 1,
            auth: {
              jwt_token: SAMPLE_JWT,
              sessionId: "sess_999"
            }
          }
        ]
      }
    }) as { data: { users: Array<{ id: number; auth: Record<string, unknown> }> } };

    expect(out.data.users[0].id).toBe(1);
    expect(out.data.users[0].auth).toBe("[REDACTED]");
  });

  it("11. redacts sensitive keys in deeply nested array items", () => {
    const out = redactJsonValue({
      orders: [
        { orderId: "ord-1", signature: "0x1111", markPrice: "62100.50" },
        { orderId: "ord-2", api_secret: "0x2222", liqPrice: "58000.00" }
      ]
    }) as { orders: Array<Record<string, unknown>> };

    expect(out.orders[0].orderId).toBe("ord-1");
    expect(out.orders[0].signature).toBe("[REDACTED]");
    expect(out.orders[0].markPrice).toBe("62100.50");
    expect(out.orders[1].orderId).toBe("ord-2");
    expect(out.orders[1].api_secret).toBe("[REDACTED]");
    expect(out.orders[1].liqPrice).toBe("58000.00");
  });

  it("12. redacts sensitive URL query parameters while preserving benign params", () => {
    const out = redactUrl(
      `https://staging.example.com/api/v1/orders?symbol=BTC-USDT&access_token=abc123&sig=0x999&limit=20&api_key=k1`
    );
    const u = new URL(out);
    expect(u.searchParams.get("symbol")).toBe("BTC-USDT");
    expect(u.searchParams.get("limit")).toBe("20");
    expect(u.searchParams.get("access_token")).toBe("[REDACTED]");
    expect(u.searchParams.get("sig")).toBe("[REDACTED]");
    expect(u.searchParams.get("api_key")).toBe("[REDACTED]");
  });

  it("13. redacts embedded URL basic-auth credentials", () => {
    const out = redactUrl("https://qauser:supersecret@dev.example.com/api/ping");
    expect(out).not.toContain("qauser");
    expect(out).not.toContain("supersecret");
    expect(out).toContain("REDACTED");
  });

  it("14. redacts form-urlencoded request bodies", () => {
    const out = redactBody(
      "symbol=ETH-USDT&password=MySecret123&sms_code=445566&code=0",
      { maskWalletAddress: true },
      "application/x-www-form-urlencoded"
    );
    const params = new URLSearchParams(out);
    expect(params.get("symbol")).toBe("ETH-USDT");
    expect(params.get("code")).toBe("0");
    expect(params.get("password")).toBe("[REDACTED]");
    expect(params.get("sms_code")).toBe("[REDACTED]");
  });

  it("15. handles email and phone keys with partial masking when values match format", () => {
    const out = redactJsonValue({
      email: "zhangsan@example.com",
      phone: "13812345678",
      mobile: "+86 13987654321"
    }) as Record<string, unknown>;
    expect(out.email).toBe("zh***@example.com");
    expect(out.phone).toBe("138****5678");
    expect(out.mobile).toBe("+86 139****4321");
  });
});

describe("whitelist redaction - value-level fallback scanning", () => {
  it("16. redacts 64-hex private key inside an innocent field", () => {
    const out = redactJsonValue({ note: `debug key ${SAMPLE_PRIVKEY}` }) as Record<string, string>;
    expect(out.note).toBe("debug key [REDACTED_PRIVKEY]");
  });

  it("17. redacts JWT embedded inside arbitrary text", () => {
    const out = redactString(`failed to verify: ${SAMPLE_JWT} at step 2`);
    expect(out).toBe("failed to verify: [REDACTED_JWT] at step 2");
  });

  it("18. redacts Bearer token inside arbitrary log text", () => {
    const out = redactString("header was Bearer sk_test_998877665544332211");
    expect(out).toBe("header was Bearer [REDACTED]");
  });

  it("19. partially masks email addresses in plain text", () => {
    expect(redactString("contact alice.qa@example.com now")).toBe(
      "contact al***@example.com now"
    );
  });

  it("20. partially masks 1-char local part email addresses", () => {
    expect(redactString("a@b.io")).toBe("a***@b.io");
  });

  it("21. partially masks 11-digit mainland phone numbers with and without +86", () => {
    expect(redactString("tel: 13800138000")).toBe("tel: 138****8000");
    expect(redactString("tel: +86-15912345678")).toBe("tel: +86-159****5678");
  });

  it("22. masks 0x 40-hex wallet address by default", () => {
    expect(redactString(`owner=${SAMPLE_WALLET}`)).toBe("owner=0x8a3f...91c2");
  });

  it("23. preserves 0x 40-hex wallet address when maskWalletAddress is false", () => {
    expect(redactString(`owner=${SAMPLE_WALLET}`, { maskWalletAddress: false })).toBe(
      `owner=${SAMPLE_WALLET}`
    );
  });

  it("24. distinguishes 64-hex private key from 40-hex wallet address in same string", () => {
    const out = redactString(`pk=${SAMPLE_PRIVKEY} addr=${SAMPLE_WALLET}`);
    expect(out).toBe("pk=[REDACTED_PRIVKEY] addr=0x8a3f...91c2");
  });

  it("25. redacts JWT and wallet address embedded inside URL query values with benign keys", () => {
    const out = redactUrl(
      `https://staging.example.com/api/v1/account?state=${SAMPLE_JWT}&owner=${SAMPLE_WALLET}`
    );
    expect(out).not.toContain(SAMPLE_JWT);
    expect(out).not.toContain(SAMPLE_WALLET);
    expect(out).toContain("REDACTED_JWT");
    expect(out).toContain("0x8a3f...91c2");
  });
});

describe("whitelist redaction - positive non-false-positive protection (PerpDEX/Exchange fields)", () => {
  it("26. preserves {" + '"code": 0, "msg": "ok"' + "} and errCode verbatim", () => {
    const payload = { code: 0, errCode: "NONE", msg: "ok" };
    expect(redactJsonValue(payload)).toEqual(payload);
  });

  it("27. preserves baseToken, quoteToken, marginToken, tokenSymbol, tokenDecimals", () => {
    const payload = {
      baseToken: "BTC",
      quoteToken: "USDC",
      marginToken: "USDC",
      tokenSymbol: "WBTC",
      tokenDecimals: 8
    };
    expect(redactJsonValue(payload)).toEqual(payload);
  });

  it("28. preserves tokenAddress (public ERC-20 contract) even when maskWalletAddress=true", () => {
    const usdcContract = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
    const payload = {
      tokenSymbol: "USDC",
      tokenAddress: usdcContract,
      tokenDecimals: 6
    };
    expect(redactJsonValue(payload, { maskWalletAddress: true })).toEqual(payload);
  });

  it("29. preserves symbolKey, orderId, liqPrice, markPrice, indexPrice, size", () => {
    const payload = {
      symbolKey: "BTC-USDC-PERP",
      orderId: "ord_20261203_0001",
      liqPrice: "58123.4500",
      markPrice: "62075.5000",
      indexPrice: "62070.1200",
      size: "0.500"
    };
    expect(redactJsonValue(payload)).toEqual(payload);
  });

  it("30. verifies isSensitiveKey returns false for all protected exchange fields", () => {
    const safeKeys = [
      "code",
      "errCode",
      "baseToken",
      "quoteToken",
      "tokenSymbol",
      "tokenAddress",
      "tokenDecimals",
      "marginToken",
      "symbolKey",
      "orderId",
      "liqPrice",
      "markPrice"
    ];
    for (const k of safeKeys) {
      expect(isSensitiveKey(k)).toBe(false);
    }
  });

  it("31. does not corrupt 11-digit order timestamps or numeric IDs that do not start with 1[3-9]", () => {
    expect(redactString("ts=1733194000000 order=20261203999")).toBe(
      "ts=1733194000000 order=20261203999"
    );
  });
});

describe("whitelist redaction - cURL, WS frames, and full EvidenceSnapshot", () => {
  const sampleHttp: HttpRecord = {
    id: "http-1",
    source: "fetch",
    method: "POST",
    url: `https://staging.example.com/api/v1/order?access_token=secret_q&symbol=BTC-USDC`,
    requestHeaders: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SAMPLE_JWT}`,
      "x-custom-sig": "0x9999deadbeef",
      "X-Request-Id": "req-42"
    },
    requestBody: JSON.stringify({
      baseToken: "BTC",
      quoteToken: "USDC",
      liqPrice: "58000.50",
      signature: "0xsecret_order_sig",
      wallet: SAMPLE_WALLET
    }),
    status: 500,
    durationMs: 128,
    responseHeaders: {
      "Content-Type": "application/json",
      "Set-Cookie": "session=evil_cookie",
      "CF-Ray": "8a1b2c-SJC"
    },
    responseBody: JSON.stringify({
      code: 0,
      errCode: "INSUFFICIENT_MARGIN",
      debugJwt: SAMPLE_JWT
    }),
    startedAt: 1733194000000,
    ts: 120.5
  };

  it("32. buildRedactedCurl strips all credentials and keeps safe headers & business fields", () => {
    const curl = buildRedactedCurl(sampleHttp);
    expect(curl).toContain("curl -X POST 'https://staging.example.com/api/v1/order");
    expect(curl).toContain("Content-Type: application/json");
    expect(curl).toContain("X-Request-Id: req-42");
    expect(curl).toContain("Authorization: [REDACTED_HEADER]");
    expect(curl).toContain("x-custom-sig: [REDACTED_HEADER]");
    expect(curl).toContain('"baseToken":"BTC"');
    expect(curl).toContain('"liqPrice":"58000.50"');
    expect(curl).toContain('"signature":"[REDACTED]"');
    expect(curl).toContain("0x8a3f...91c2");
    expect(curl).not.toContain(SAMPLE_JWT);
    expect(curl).not.toContain("secret_q");
    expect(curl).not.toContain("0xsecret_order_sig");
  });

  it("33. redactHttpRecord redacts response Set-Cookie and response body JWT while keeping code: 0", () => {
    const safe = redactHttpRecord(sampleHttp);
    expect(safe.responseHeaders["Set-Cookie"]).toBe("[REDACTED_HEADER]");
    expect(safe.responseHeaders["CF-Ray"]).toBe("8a1b2c-SJC");
    const parsed = JSON.parse(safe.responseBody ?? "{}") as Record<string, unknown>;
    expect(parsed.code).toBe(0);
    expect(parsed.errCode).toBe("INSUFFICIENT_MARGIN");
    expect(parsed.debugJwt).toBe("[REDACTED_JWT]");
  });

  it("34. redactWsFrame redacts JWT/privkey/sig in WS payload while preserving position fields", () => {
    const frame: WsFrameRecord = {
      id: "ws-1",
      socketId: "sock-1",
      url: "wss://staging.example.com/ws?token=ws_secret_123",
      kind: "message",
      payload: JSON.stringify({
        channel: "positions",
        code: 0,
        baseToken: "ETH",
        markPrice: "3420.15",
        authToken: "secret_ws_tok",
        priv: SAMPLE_PRIVKEY
      }),
      wallTs: 1733194000100,
      ts: 220.4
    };
    const safe = redactWsFrame(frame);
    expect(safe.url).toContain("token=%5BREDACTED%5D");
    const parsed = JSON.parse(safe.payload ?? "{}") as Record<string, unknown>;
    expect(parsed.code).toBe(0);
    expect(parsed.baseToken).toBe("ETH");
    expect(parsed.markPrice).toBe("3420.15");
    expect(parsed.authToken).toBe("[REDACTED]");
    expect(parsed.priv).toBe("[REDACTED_PRIVKEY]");
  });

  it("35. redactEvidenceSnapshot redacts page URL, HTTP, WS, and Console records holistically", () => {
    const snap: EvidenceSnapshot = {
      version: "0.1.0",
      capturedAt: "2026-12-03T10:30:00.000Z",
      capturedAtMs: 1733194000000,
      ticketId: "ISSUE-1042",
      page: {
        url: `https://staging.example.com/perpetual/BTC-USDC?token=url_secret`,
        origin: "https://staging.example.com",
        hostname: "staging.example.com",
        pathname: "/perpetual/BTC-USDC",
        title: "ExampleApp Perp",
        userAgent: "Chrome/131",
        viewport: { width: 1440, height: 900, devicePixelRatio: 2 }
      },
      http: [sampleHttp],
      ws: [],
      console: [
        {
          id: "c-1",
          level: "error",
          message: `Auth failed for ${SAMPLE_WALLET} with Bearer tok_999888777`,
          stack: `at login (https://staging.example.com/app.js?api_key=abc:10:2)`,
          wallTs: 1733194000200,
          ts: 300.1
        }
      ],
      captureScopeNote: "test"
    };

    const safe = redactEvidenceSnapshot(snap);
    expect(safe.page.url).not.toContain("url_secret");
    expect(safe.console[0].message).toBe("Auth failed for 0x8a3f...91c2 with Bearer [REDACTED]");
    expect(safe.console[0].stack).not.toContain("api_key=abc");
    expect(safe.http[0].requestHeaders.Authorization).toBe("[REDACTED_HEADER]");
  });
});
