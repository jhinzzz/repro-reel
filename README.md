# ReproReel

> **Offline 4-Track Web Bug & Replay Recorder for Humans & AI Browser Agents**

**ReproReel** is a lightweight, zero-backend flight recorder for web applications. It runs as a **Chrome MV3 Extension** for manual QA / developers, or as a **Playwright / AI Browser Agent init-script** for automated tests — capturing synchronized **DOM replay + Network (fetch/XHR) + WebSocket + Console/CSP errors + Canvas/Chart overlay frames**, automatically redacting secrets, and exporting **100% offline** replay bundles.

---

## Key Features

- **4-Track Synchronized Recording**
  - **DOM Replay (`rrweb`)**: Sliding ring buffer (default 90s, configurable up to 600s) with automatic CSS stylesheet deduplication to keep file sizes small.
  - **Network (`fetch` / `XHR`)**: Captures URL, method, status, duration, headers, request/response bodies, and `x-request-id` / `traceparent`.
  - **WebSocket Dual-Pool**: Splits traffic into a **Business Pool** (never dropped by market/realtime noise) and a **Noisy Pool** (throttled for channels like `ticker`, `orderbook`, `kline`, `depth`, `heartbeat`; extensible via configuration).
  - **Console, Exceptions & CSP**: Captures `console.log/warn/error`, uncaught exceptions, unhandled promise rejections, and `securitypolicyviolation` events.
- **Canvas / Chart Overlay Frames**
  - Standard DOM recorders leave `<canvas>` charts blank. ReproReel optionally captures cropped low-frequency JPEG frames of `<canvas>` / same-origin iframe charts (ECharts, Chart.js, TradingView, etc.) and composites them synchronously onto the replay timeline.
- **Fail-Closed Secret Redaction**
  - All exports pass through a built-in redaction policy ([`specs/redaction-policy.v1.json`](specs/redaction-policy.v1.json)) that strips `Authorization`, `Cookie`, JWTs, API keys, private keys, passwords, and sensitive headers while preserving diagnostic fields (`traceId`, `requestId`, `status`, error codes).
- **100% Offline Playback**
  - **Self-contained HTML**: Double-click to open in any browser — zero external CDN calls, zero backend required.
  - **Compact `.repro.gz` + Shared Viewer**: Export tiny `.repro.gz` archives and drop them into `repro-reel-viewer.html`.
- **Dual Mode: Chrome Extension & AI Browser Agent**
  - **Human QA / Dev**: Chrome MV3 extension with safe-by-default allowlist (`localhost` / `127.0.0.1`), one-click domain enablement, and `Alt+Shift+E` (`Option+Shift+E`) instant export.
  - **AI Agents & Playwright**: Inject `dist/agent/agent-init.js` via `page.addInitScript()`, mark steps with `window.__REPRO_REEL__.markStep(...)`, and pack offline evidence with `dist/agent/pack-evidence.mjs`.

---

## Architecture

```mermaid
flowchart LR
    subgraph Page["Web Page (MAIN World)"]
        DOM["rrweb Ring Buffer"]
        NET["fetch / XHR Hook"]
        WS["WebSocket Dual-Pool"]
        CON["Console / Error / CSP"]
        CVS["Canvas / Chart Overlay"]
    end

    Page --> Core["window.__REPRO_REEL__"]
    Core --> Redact["Fail-Closed Redactor\n(specs/redaction-policy.v1.json)"]

    Redact --> Ext["Chrome MV3 Extension\n(Popup + Service Worker)"]
    Redact --> Agent["Playwright / AI Agent\n(pack-evidence.mjs)"]

    Ext --> Out1["Offline Replay HTML"]
    Ext --> Out2["Compact .repro.gz"]
    Ext --> Out3["Evidence ZIP Bundle"]
    Agent --> Out1
    Agent --> Out2
```

---

## Quick Start

### Option 1: Install Prebuilt Chrome Extension (Recommended for QA / Devs)

1. Download **`repro-reel-ext-v1.0.0.zip`** from the [v1.0.0 Release](https://github.com/jhinzzz/repro-reel/releases/tag/v1.0.0) and unzip it.
   - Direct download: [`repro-reel-ext-v1.0.0.zip`](https://github.com/jhinzzz/repro-reel/releases/download/v1.0.0/repro-reel-ext-v1.0.0.zip)
   - Standalone offline viewer: [`repro-reel-viewer.html`](https://github.com/jhinzzz/repro-reel/releases/download/v1.0.0/repro-reel-viewer.html)
2. Open `chrome://extensions/` in Chrome / Edge / Brave.
3. Enable **Developer mode** (top right) → click **Load unpacked** → select the unzipped folder (containing `manifest.json`).
4. By default, ReproReel only activates on `localhost` and `127.0.0.1`. On any other test site, click the ReproReel toolbar icon and click **Enable for this domain & reload**.
5. Reproduce a bug, then click **Export Offline Replay** (or press `Alt+Shift+E` / `Option+Shift+E`).

### Option 2: Build from Source

```bash
git clone https://github.com/jhinzzz/repro-reel.git
cd repro-reel
npm install
npm run typecheck
npm test
npm run build
```

Build outputs:
- `dist/extension/` — Load unpacked in `chrome://extensions/`
- `release/repro-reel-ext-v1.0.0.zip` — Distributable Chrome extension archive
- `dist/agent/agent-init.js` — Standalone browser init-script for Playwright / AI Agents
- `dist/agent/playwright-helper.mjs` — Playwright integration helper
- `dist/agent/pack-evidence.mjs` — CLI & library to pack `.repro.gz` and offline `.html`
- `dist/agent/repro-reel-viewer.html` — Standalone offline viewer for `.repro.gz` files

### Option 3: Playwright / AI Browser Agent Integration

```js
import {
  attachReproReel,
  markStep,
  captureEvidence,
} from "./dist/agent/playwright-helper.mjs";

// 1. Attach before navigating (injects agent-init.js via addInitScript)
await attachReproReel(context);

const page = await context.newPage();
await page.goto("http://127.0.0.1:3000/checkout");

// 2. Optionally annotate test steps on the timeline
await markStep(page, "Submitted checkout form", "info");

// 3. Export redacted offline replay (.html / .repro.gz / bundle) on failure
await captureEvidence(page, {
  mode: "replay",
  format: "both",
  outDir: "./test-results/repro",
  title: "Checkout 500 error",
});
```

---

## Documentation

- [User Manual](docs/USER-MANUAL.md) — Detailed guide for Chrome Extension usage, shortcuts, domain allowlist, Canvas overlay mode, and offline viewer.
- [AI Agent & Playwright Usage](docs/AGENT-USAGE.md) — Complete API reference for `window.__REPRO_REEL__`, `agent-init.js`, `playwright-helper.mjs`, and `pack-evidence.mjs`.
- [Agent Skill (`SKILL.md`)](skills/repro-reel/SKILL.md) — Drop-in skill specification for AI coding/QA agents.
- [Redaction Policy](specs/redaction-policy.v1.json) — Default-deny redaction rules and diagnostic whitelist.
- [Changelog](CHANGELOG.md)

---

## Privacy & Security

- **Zero Telemetry / Zero Cloud**: ReproReel never sends captured data to any external server. Everything stays in your browser's memory until you explicitly export it locally.
- **Safe Default Allowlist**: Only `localhost` and `127.0.0.1` are enabled out of the box.
- **Automatic Redaction**: Sensitive headers, cookies, tokens, JWTs, API secrets, and auth/payment iframes are redacted before export. Always review exported artifacts before sharing publicly.

## License

[MIT](LICENSE) © 2026 jhinzzz
