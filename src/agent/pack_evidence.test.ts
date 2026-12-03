import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendWatermarkBarToPng,
  decodePng,
  encodePng
} from "./node_png_watermark";
import { packEvidence } from "./pack_evidence";
import type { EvidenceSnapshot } from "../shared/types";

function makeSolidPng(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 20;
    rgba[i + 1] = 30;
    rgba[i + 2] = 50;
    rgba[i + 3] = 255;
  }
  return encodePng(width, height, rgba);
}

describe("pure Node PNG watermark renderer & packEvidence", () => {
  it("expands PNG height by +40px without altering original pixels", () => {
    const raw = makeSolidPng(640, 360);
    const out = appendWatermarkBarToPng(
      raw,
      "2026-12-03 11:10:00 (UTC+08:00) | staging.example.com | /perpetual/BTC-USDC | ISSUE-99 | ReproReel v0.1"
    );

    expect(out.width).toBe(640);
    expect(out.height).toBe(400);

    const decoded = decodePng(out.pngBytes);
    expect(decoded.width).toBe(640);
    expect(decoded.height).toBe(400);
    // Top-left original pixel untouched
    expect(decoded.rgba[0]).toBe(20);
    expect(decoded.rgba[1]).toBe(30);
    expect(decoded.rgba[2]).toBe(50);
    // Accent line at y=360 is cyan (#38bdf8)
    const accentIdx = 360 * 640 * 4;
    expect(decoded.rgba[accentIdx]).toBe(0x38);
    expect(decoded.rgba[accentIdx + 1]).toBe(0xbd);
    expect(decoded.rgba[accentIdx + 2]).toBe(0xf8);
  });

  it("packEvidence writes identical ReproReel-Evidence PNG, ZIP (valid via unzip -t), and jira.md", () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-pack-test-"));
    try {
      const rawPng = makeSolidPng(1000, 500);
      const snap: EvidenceSnapshot = {
        version: "0.1.0",
        capturedAt: "2026-12-03T03:15:00.000Z",
        capturedAtMs: new Date(2026, 11, 3, 11, 15, 0).getTime(),
        ticketId: "BUG-AGENT-1",
        page: {
          url: "https://staging.example.com/perpetual/ETH-USDC",
          origin: "https://staging.example.com",
          hostname: "staging.example.com",
          pathname: "/perpetual/ETH-USDC",
          title: "ExampleApp ETH",
          userAgent: "Playwright",
          viewport: { width: 1000, height: 500, devicePixelRatio: 1 }
        },
        http: [
          {
            id: "h1",
            source: "fetch",
            method: "POST",
            url: "https://staging.example.com/api/v1/order",
            requestHeaders: {
              "Content-Type": "application/json",
              Authorization: "Bearer super_secret_token_value"
            },
            requestBody: JSON.stringify({ baseToken: "ETH", liqPrice: "2900.00" }),
            status: 500,
            durationMs: 42,
            responseHeaders: { "Content-Type": "application/json" },
            responseBody: JSON.stringify({ code: 5001, msg: "failed" }),
            startedAt: 1733195700000,
            ts: 100
          }
        ],
        ws: [],
        console: [],
        captureScopeNote: "test"
      };

      const res = packEvidence({
        screenshot: rawPng,
        evidence: snap,
        mode: "bundle",
        ticket: "BUG-AGENT-1",
        title: "Playwright Agent 捕获测试",
        outDir: dir
      });

      expect(res.ok).toBe(true);
      expect(res.width).toBe(1000);
      expect(res.height).toBe(540);
      expect(res.screenshotPath && existsSync(res.screenshotPath)).toBe(true);
      expect(res.zipPath && existsSync(res.zipPath)).toBe(true);
      expect(res.jiraPath && existsSync(res.jiraPath)).toBe(true);

      // Verify ZIP integrity with real system unzip -t
      const unzipOut = execFileSync("unzip", ["-t", res.zipPath!], { encoding: "utf8" });
      expect(unzipOut).toContain("screenshot.png");
      expect(unzipOut).toContain("evidence.json");
      expect(unzipOut).toContain("jira.md");
      expect(unzipOut).toContain("requests.curl.txt");
      expect(unzipOut).toContain("No errors detected");

      const jiraText = readFileSync(res.jiraPath!, "utf8");
      expect(jiraText).toContain("Playwright Agent 捕获测试");
      expect(jiraText).toContain("Authorization: [REDACTED_HEADER]");
      expect(jiraText).not.toContain("super_secret_token_value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("packEvidenceAsync supports format='data' producing pure gzipped .repro.gz without HTML shell", async () => {
    const { packEvidenceAsync } = await import("./pack_evidence");
    const dir = mkdtempSync(join(tmpdir(), "qa-pack-data-"));
    try {
      const snap: EvidenceSnapshot = {
        version: "1.0.0",
        capturedAt: "2026-12-03T04:00:00.000Z",
        capturedAtMs: new Date(2026, 11, 3, 12, 0, 0).getTime(),
        ticketId: "BUG-DATA-1",
        page: {
          url: "https://app.example.com/perpetual/BTC.PERP_USDC",
          origin: "https://app.example.com",
          hostname: "app.example.com",
          pathname: "/perpetual/BTC.PERP_USDC",
          title: "BTC.PERP_USDC",
          userAgent: "Playwright",
          viewport: { width: 1440, height: 900, devicePixelRatio: 1 }
        },
        http: [],
        ws: [],
        console: [],
        steps: [
          {
            id: "s1",
            index: 1,
            title: "打开交易页",
            status: "pass",
            ts: 100,
            wallTs: 1764734400100
          }
        ],
        captureScopeNote: "test"
      };

      const explicitOut = join(dir, "custom.repro.gz");
      const res = await packEvidenceAsync({
        evidence: snap,
        mode: "replay",
        format: "data",
        ticket: "BUG-DATA-1",
        outFile: explicitOut
      });

      expect(res.ok).toBe(true);
      expect(res.format).toBe("data");
      expect(res.dataPath).toBe(explicitOut);
      expect(existsSync(explicitOut)).toBe(true);
      expect(res.counts.steps).toBe(1);

      const bytes = readFileSync(explicitOut);
      expect(bytes[0]).toBe(0x1f);
      expect(bytes[1]).toBe(0x8b);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validatePackCliArgs allows --format data --mode replay without --screenshot and rejects missing --evidence", async () => {
    const { validatePackCliArgs } = await import("./pack_evidence");

    // #5 fix: --format data --mode replay without --screenshot MUST succeed when --evidence is given
    const okDataReplay = validatePackCliArgs({
      format: "data",
      mode: "replay",
      evidence: "/tmp/ev.json"
    });
    expect(okDataReplay.ok).toBe(true);
    expect(okDataReplay.formatArg).toBe("data");
    expect(okDataReplay.modeArg).toBe("replay");

    // Missing both --screenshot and --evidence in data mode -> explicit error
    const missingBoth = validatePackCliArgs({
      format: "data",
      mode: "replay"
    });
    expect(missingBoth.ok).toBe(false);
    expect(missingBoth.error).toContain("--evidence");

    // Non-data mode without --screenshot -> explicit error
    const missingShot = validatePackCliArgs({
      mode: "replay",
      evidence: "/tmp/ev.json"
    });
    expect(missingShot.ok).toBe(false);
    expect(missingShot.error).toContain("--screenshot");
  });
});
