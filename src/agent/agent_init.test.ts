import { describe, expect, it } from "vitest";
import { shouldInitAgentCapture } from "./agent_init";

function mockWindow(overrides: {
  href?: string;
  protocol?: string;
  isTop?: boolean;
  hookInstalled?: boolean;
  hasApi?: boolean;
  allowAll?: boolean;
  allowedPatterns?: string[];
}): Window {
  const win: Record<string, unknown> = {
    location: {
      href: overrides.href ?? "http://localhost:3000/dashboard",
      protocol: overrides.protocol ?? "http:"
    },
    __reproReelHookInstalled: overrides.hookInstalled ?? false,
    __REPRO_REEL__: overrides.hasApi ? {} : undefined,
    __REPRO_REEL_ALLOW_ALL__: overrides.allowAll,
    __REPRO_REEL_ALLOWED_PATTERNS__: overrides.allowedPatterns
  };
  win.top = overrides.isTop === false ? {} : win;
  return win as unknown as Window;
}

describe("agent_init gatekeepers", () => {
  it("blocks non-top iframes and non-http/https protocols (prevents about:blank rrweb recursion)", () => {
    expect(shouldInitAgentCapture(mockWindow({ isTop: false }))).toBe(false);
    expect(
      shouldInitAgentCapture(mockWindow({ href: "about:blank", protocol: "about:" }))
    ).toBe(false);
    expect(
      shouldInitAgentCapture(
        mockWindow({ href: "blob:https://app.example.com/123", protocol: "blob:" })
      )
    ).toBe(false);
  });

  it("blocks duplicate re-entry BEFORE creating a second rrweb recorder", () => {
    expect(shouldInitAgentCapture(mockWindow({ hookInstalled: true }))).toBe(false);
    expect(shouldInitAgentCapture(mockWindow({ hasApi: true }))).toBe(false);
  });

  it("enforces default localhost/127.0.0.1 allowlist with ALLOW_ALL and ALLOWED_PATTERNS escape hatches", () => {
    expect(
      shouldInitAgentCapture(
        mockWindow({ href: "http://localhost:5173/app", protocol: "http:" })
      )
    ).toBe(true);
    expect(
      shouldInitAgentCapture(
        mockWindow({ href: "https://127.0.0.1:8443/app", protocol: "https:" })
      )
    ).toBe(true);
    expect(
      shouldInitAgentCapture(
        mockWindow({ href: "https://example.com/third-party", protocol: "https:" })
      )
    ).toBe(false);
    expect(
      shouldInitAgentCapture(
        mockWindow({ href: "https://example.com/third-party", protocol: "https:", allowAll: true })
      )
    ).toBe(true);
    expect(
      shouldInitAgentCapture(
        mockWindow({
          href: "https://staging.example.com/dashboard",
          protocol: "https:",
          allowedPatterns: ["*.example.com"]
        })
      )
    ).toBe(true);
    expect(
      shouldInitAgentCapture(
        mockWindow({
          href: "https://evilexample.com/dashboard",
          protocol: "https:",
          allowedPatterns: ["*.example.com"]
        })
      )
    ).toBe(false);
  });
});
