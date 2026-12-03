---
name: repro-reel
description: Attach ReproReel 4-track web flight recorder (DOM rrweb + fetch/XHR + WebSocket + Console/CSP + Canvas overlay) to Playwright or AI browser agents and export redacted, 100% offline replay bundles (.html / .repro.gz / .zip).
---

# ReproReel Agent Skill

Use this skill whenever you need an AI browser agent or Playwright test to capture synchronized, redacted, 100% offline bug-reproduction evidence without installing a browser extension.

## Prerequisites

Build the agent bundle once from the `repro-reel` repository:

```bash
npm install
npm run build
```

This produces:
- `dist/agent/agent-init.js` — Browser init-script (`window.__REPRO_REEL__`)
- `dist/agent/playwright-helper.mjs` — Playwright helper module
- `dist/agent/pack-evidence.mjs` — Evidence packer (ESM + CLI)
- `dist/agent/repro-reel-viewer.html` — Standalone offline viewer for `.repro.gz`

## Standard Workflow

1. **Inject before navigation**:
   ```js
   import { attachReproReel, runStep, captureEvidence } from "./dist/agent/playwright-helper.mjs";
   await attachReproReel(context);
   ```
2. **Verify injection** (optional health check):
   ```js
   const status = await page.evaluate(() => window.__REPRO_REEL__?.status());
   // Expect: status.active === true, status.source === "init-script"
   ```
3. **Annotate steps & auto-export on failure**:
   - Use `runStep(page, stepName, fn, { ticket, outDir, exportOnFail: true, failFormat: "both" })` for multi-step flows.
   - For pages with `<canvas>` charts (ECharts, Chart.js, TradingView), set `captureCanvasOverlay: true` or call `startCanvasOverlay(page)`.
4. **Export evidence manually**:
   ```js
   const result = await captureEvidence(page, {
     mode: "replay",
     format: "both",
     ticket: "BUG-101",
     title: "Failure summary",
     outDir: "./test-results",
   });
   ```
5. **CLI packing** (when driving a browser via MCP or external runner):
   - Dump `await page.evaluate(() => window.__REPRO_REEL__.getEvidence({ includeRrweb: true }))` to `evidence.json`.
   - Run:
     ```bash
     node dist/agent/pack-evidence.mjs --mode replay --format both --evidence evidence.json --screenshot screenshot.png --out-dir ./test-results
     ```

## Safety & Privacy Rules

- ReproReel automatically applies fail-closed redaction (`specs/redaction-policy.v1.json`) to strip tokens, cookies, passwords, JWTs, and API secrets before export.
- Never disable redaction when exporting artifacts intended for external sharing.
- If a page is sensitive or outside test scope, call `window.__REPRO_REEL__.disable()` immediately.
