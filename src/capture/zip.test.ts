import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, createZip } from "./zip";
import { buildEvidenceBundle } from "./packager";
import type { EvidenceSnapshot } from "../shared/types";

describe("zip builder", () => {
  it("computes IEEE 802.3 CRC32 accurately for '123456789'", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it("produces a valid standard ZIP readable by system unzip -t", () => {
    const zipBytes = createZip([
      { name: "hello.txt", data: "Hello ReproReel 中文测试" },
      { name: "binary.bin", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }
    ]);

    // Check PK\x03\x04 local header magic
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);

    // Verify with real system `unzip -t`
    const dir = mkdtempSync(join(tmpdir(), "qa-zip-test-"));
    try {
      const zipPath = join(dir, "test.zip");
      writeFileSync(zipPath, zipBytes);
      const out = execFileSync("unzip", ["-t", zipPath], { encoding: "utf8" });
      expect(out).toContain("hello.txt");
      expect(out).toContain("binary.bin");
      expect(out).toContain("No errors detected");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("buildEvidenceBundle packages all 4 required artifacts into a valid ZIP", () => {
    const snap: EvidenceSnapshot = {
      version: "0.1.0",
      capturedAt: "2026-12-03T02:30:00.000Z",
      capturedAtMs: 1733194000000,
      ticketId: "ISSUE-99",
      page: {
        url: "https://staging.example.com/perpetual/BTC-USDC",
        origin: "https://staging.example.com",
        hostname: "staging.example.com",
        pathname: "/perpetual/BTC-USDC",
        title: "ExampleApp",
        userAgent: "Chrome",
        viewport: { width: 1280, height: 800, devicePixelRatio: 1 }
      },
      http: [],
      ws: [],
      console: [],
      captureScopeNote: "scope"
    };

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bundle = buildEvidenceBundle(snap, fakePng);
    expect(bundle.zipDataUrl.startsWith("data:application/zip;base64,")).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "qa-bundle-test-"));
    try {
      const zipPath = join(dir, "bundle.zip");
      writeFileSync(zipPath, bundle.zipBytes);
      const out = execFileSync("unzip", ["-l", zipPath], { encoding: "utf8" });
      expect(out).toContain("screenshot.png");
      expect(out).toContain("evidence.json");
      expect(out).toContain("jira.md");
      expect(out).toContain("requests.curl.txt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pure-JS scripts/zip_dir.mjs packages nested directories into a valid compressed ZIP", async () => {
    const { mkdirSync } = await import("node:fs");
    // @ts-expect-error plain ESM build helper
    const { zipDirectory } = await import("../../scripts/zip_dir.mjs");
    const dir = mkdtempSync(join(tmpdir(), "qa-zipdir-test-"));
    try {
      const srcDir = join(dir, "ext");
      mkdirSync(join(srcDir, "icons"), { recursive: true });
      writeFileSync(join(srcDir, "manifest.json"), JSON.stringify({ version: "1.0.0" }));
      writeFileSync(join(srcDir, "icons", "icon16.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      const outZip = join(dir, "repro-reel-ext-v1.0.0.zip");
      const info = zipDirectory(srcDir, outZip);
      expect(info.fileCount).toBe(2);
      expect(info.sizeBytes).toBeGreaterThan(50);

      const pyOut = execFileSync("python3", ["-m", "zipfile", "-t", outZip], { encoding: "utf8" });
      expect(pyOut).toContain("Done testing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
