# ReproReel — AI Browser Agent & Playwright Guide

ReproReel ships a standalone, zero-extension-install runtime (`dist/agent/`) designed for **Playwright**, **Puppeteer**, and **AI Browser Agents**.

---

## 1. Build Artifacts (`dist/agent/`)

Run `npm run build` to generate:

| File | Purpose |
| --- | --- |
| `dist/agent/agent-init.js` | Self-contained IIFE script injected via `addInitScript` before page scripts run. Exposes `window.__REPRO_REEL__`. |
| `dist/agent/playwright-helper.mjs` | High-level ESM helpers (`attachReproReel`, `runStep`, `markStep`, `captureEvidence`, `startCanvasOverlay`, `captureCanvasFrame`). |
| `dist/agent/pack-evidence.mjs` | Node.js library & CLI to package screenshots + evidence JSON into watermarked PNGs, `.repro.gz`, offline `.html`, and `.zip` bundles. |
| `dist/agent/repro-reel-viewer.html` | Standalone 100% offline viewer for `.repro.gz` archives. |

---

## 2. Quick Start with Playwright

```js
import { chromium } from "playwright";
import {
  attachReproReel,
  runStep,
  startCanvasOverlay,
  captureEvidence,
} from "./dist/agent/playwright-helper.mjs";

const browser = await chromium.launch();
const context = await browser.newContext();

// 1. Inject ReproReel before any page script executes
await attachReproReel(context);

const page = await context.newPage();
await page.goto("http://127.0.0.1:3000/dashboard");

// Optional: capture cropped <canvas> chart frames every 3s
const overlay = await startCanvasOverlay(page, { intervalMs: 3000 });

try {
  // 2. Wrap test steps: auto-marks timeline & auto-exports replay on failure
  await runStep(
    page,
    "Submit order form",
    async () => {
      await page.click('[data-testid="submit-btn"]');
      await page.waitForSelector('[data-testid="order-success"]');
    },
    {
      ticket: "BUG-101",
      outDir: "./test-results",
      captureCanvasOverlay: true,
      exportOnFail: true,
      failFormat: "both", // outputs both .html and .repro.gz
    }
  );
} finally {
  overlay.stop();
}

// 3. Or manually export evidence at any point
const result = await captureEvidence(page, {
  mode: "bundle",
  format: "both",
  ticket: "BUG-101",
  title: "Dashboard checkout flow",
  outDir: "./test-results",
});

console.log(result.replayPath, result.dataPath, result.zipPath);
await browser.close();
```

---

## 3. Domain Gate Controls in Agent Mode

When `agent-init.js` is injected directly (outside the Chrome extension), it allows recording on all origins by default (`window.__REPRO_REEL_ALLOW_ALL__ = true`). You can restrict it before `agent-init.js` runs:

```js
await context.addInitScript(() => {
  window.__REPRO_REEL_ALLOW_ALL__ = false;
  window.__REPRO_REEL_ALLOWED_PATTERNS__ = [
    "*://localhost/*",
    "*://127.0.0.1/*",
    "*://staging.example.com/*",
  ];
});
await attachReproReel(context);
```

---

## 4. Browser Runtime API (`window.__REPRO_REEL__`)

| Method | Description |
| --- | --- |
| `status()` | Returns `{ version, active, source, httpCount, wsCount, consoleCount, domEventCount, stepCount, canvasFrameCount, canvasOverlayEnabled }`. |
| `markStep(title, status?, detail?)` | Records a lightweight timeline bookmark (`"info" \| "pass" \| "fail" \| "warn"`). |
| `getEvidence(opts?)` | Returns redacted `AgentEvidencePayload` (`http`, `ws`, `console`, `rrwebEvents`, `steps`, `canvasFrames`, `page`). |
| `formatReport(opts?)` / `formatJira(opts?)` | Formats a Markdown bug report from the current redacted buffer. |
| `setCanvasOverlayMode(enabled, opts?)` | Enables/disables Canvas/Chart overlay tracking (`setChartMode` is an alias). |
| `pushCanvasFrame(frame)` | Pushes a cropped JPEG `CanvasFrameRecord` into the overlay ring buffer. |
| `clear()` | Clears all in-memory buffers. |
| `disable()` / `enable()` | Detaches or re-attaches hooks at runtime. |

---

## 5. CLI Usage (`pack-evidence.mjs`)

If your agent captures `screenshot.png` and `evidence.json` separately (e.g., via MCP browser tools), pack them from the command line:

```bash
# Export both self-contained offline HTML and compact .repro.gz
node dist/agent/pack-evidence.mjs \
  --mode replay \
  --format both \
  --evidence ./evidence.json \
  --screenshot ./screenshot.png \
  --ticket BUG-101 \
  --title "Checkout 500 error" \
  --out-dir ./test-results

# Export pure data archive (.repro.gz) without screenshot
node dist/agent/pack-evidence.mjs \
  --mode data \
  --evidence ./evidence.json \
  --out ./session.repro.gz
```
