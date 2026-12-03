import { cpSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";
import { generateIcons } from "./generate-icons.mjs";
import { zipDirectory } from "./zip_dir.mjs";

const rootDir = resolve(process.cwd());
const distDir = resolve(rootDir, "dist");
const agentDistDir = resolve(distDir, "agent");
const releaseDir = resolve(rootDir, "release");

const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
const version = pkg.version;

const NODE_BUILTINS = [
  "node:fs",
  "node:path",
  "node:url",
  "node:zlib",
  "node:child_process",
  "node:crypto",
  "node:os"
];

async function buildSingleScript({
  name,
  entry,
  format,
  outDir = distDir,
  fileName = `${name}.js`,
  external = []
}) {
  await build({
    root: rootDir,
    publicDir: false,
    configFile: false,
    logLevel: "warn",
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: "esbuild",
      target: "es2022",
      lib: {
        entry: resolve(rootDir, entry),
        name: name.replace(/[^a-zA-Z0-9_]/g, "_"),
        formats: [format],
        fileName: () => fileName
      },
      rollupOptions: {
        external,
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });
}

async function buildPopup() {
  await build({
    root: resolve(rootDir, "src/popup"),
    base: "./",
    configFile: false,
    logLevel: "warn",
    build: {
      outDir: resolve(distDir, "popup"),
      emptyOutDir: true,
      sourcemap: false,
      minify: "esbuild",
      target: "es2022",
      rollupOptions: {
        input: resolve(rootDir, "src/popup/index.html"),
        output: {
          entryFileNames: "popup.js",
          chunkFileNames: "chunks/[name].js",
          assetFileNames: "[name][extname]"
        }
      }
    }
  });
}

async function main() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(releaseDir, { recursive: true });

  console.log(`[build] Building ReproReel v${version} (Chrome MV3 Extension + AI Agent Suite)...`);

  // === Target 1: Chrome MV3 Extension ===
  await buildSingleScript({
    name: "main_hook",
    entry: "src/inject/main_hook.ts",
    format: "iife"
  });
  await buildSingleScript({
    name: "bridge",
    entry: "src/inject/bridge.ts",
    format: "iife"
  });
  await buildSingleScript({
    name: "background",
    entry: "src/background/service_worker.ts",
    format: "es"
  });
  await buildPopup();

  cpSync(resolve(rootDir, "manifest.json"), resolve(distDir, "manifest.json"));
  generateIcons(resolve(rootDir, "public/icons"));
  cpSync(resolve(rootDir, "public/icons"), resolve(distDir, "icons"), {
    recursive: true
  });

  // Package prebuilt Chrome extension release zip BEFORE writing dist/agent/ so zip stays 100% clean
  const releaseZipPath = resolve(releaseDir, `repro-reel-ext-v${version}.zip`);
  rmSync(releaseZipPath, { force: true });
  zipDirectory(distDir, releaseZipPath);

  // === Target 2: Zero-Extension Standalone AI Agent Suite (dist/agent/) ===
  mkdirSync(agentDistDir, { recursive: true });

  // 2a. Zero-dependency browser init-script IIFE (window.__REPRO_REEL__)
  await buildSingleScript({
    name: "agent_init",
    entry: "src/agent/agent_init.ts",
    format: "iife",
    outDir: agentDistDir,
    fileName: "agent-init.js"
  });

  // 2b. Zero-native-dependency Node ESM CLI + library (watermark PNG + ZIP + report.md)
  await buildSingleScript({
    name: "pack_evidence",
    entry: "src/agent/pack_evidence.ts",
    format: "es",
    outDir: agentDistDir,
    fileName: "pack-evidence.mjs",
    external: NODE_BUILTINS
  });

  // 2c. Ready-to-import Playwright Test helper (attachReproReel / captureEvidence / runStep / captureCanvasFrame)
  await buildSingleScript({
    name: "playwright_helper",
    entry: "src/agent/playwright_helper.ts",
    format: "es",
    outDir: agentDistDir,
    fileName: "playwright-helper.mjs",
    external: NODE_BUILTINS
  });

  // 2d. Zero-CDN Shared Offline Viewer (repro-reel-viewer.html) for pure-data .repro.gz playback
  const { pathToFileURL } = await import("node:url");
  const { writeFileSync } = await import("node:fs");
  const packMod = await import(pathToFileURL(resolve(agentDistDir, "pack-evidence.mjs")).href);
  const viewerPath = resolve(agentDistDir, "repro-reel-viewer.html");
  writeFileSync(viewerPath, packMod.buildSharedViewerHtml(), "utf8");

  const zipStat = statSync(releaseZipPath);
  const initStat = statSync(resolve(agentDistDir, "agent-init.js"));
  const packStat = statSync(resolve(agentDistDir, "pack-evidence.mjs"));
  const helperStat = statSync(resolve(agentDistDir, "playwright-helper.mjs"));
  const viewerStat = statSync(viewerPath);

  console.log(
    `[build] Done!\n` +
      `  • Chrome MV3 Release ZIP : ${releaseZipPath} (${(zipStat.size / 1024).toFixed(1)} KB)\n` +
      `  • Agent Init Script IIFE : ${resolve(agentDistDir, "agent-init.js")} (${(initStat.size / 1024).toFixed(1)} KB)\n` +
      `  • Agent Pack CLI / Lib   : ${resolve(agentDistDir, "pack-evidence.mjs")} (${(packStat.size / 1024).toFixed(1)} KB)\n` +
      `  • Playwright Helper      : ${resolve(agentDistDir, "playwright-helper.mjs")} (${(helperStat.size / 1024).toFixed(1)} KB)\n` +
      `  • Shared Offline Viewer  : ${viewerPath} (${(viewerStat.size / 1024).toFixed(1)} KB)`
  );
}

main().catch((err) => {
  console.error("[build] Failed:", err);
  process.exit(1);
});
