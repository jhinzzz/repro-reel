# ReproReel User Manual

**ReproReel** is a Chrome MV3 extension and offline 4-track web flight recorder. It continuously buffers DOM mutations (`rrweb`), HTTP (`fetch`/`XHR`), WebSocket frames, Console/CSP errors, and optional Canvas/Chart overlay frames inside a sliding memory ring buffer, then exports redacted, 100% offline replay bundles with a single click.

---

## 1. Installation

### Option A: Prebuilt Release Package
1. Download [`repro-reel-ext-v1.0.0.zip`](https://github.com/jhinzzz/repro-reel/releases/download/v1.0.0/repro-reel-ext-v1.0.0.zip) from the [ReproReel v1.0.0 Release](https://github.com/jhinzzz/repro-reel/releases/tag/v1.0.0).
2. Unzip the archive to a permanent folder on your machine (do not delete the folder after loading).
3. Open `chrome://extensions/` in Chrome, Edge, or Brave.
4. Toggle **Developer mode** ON (top right).
5. Click **Load unpacked** and select the unzipped folder containing `manifest.json`.
6. Pin **ReproReel** to your browser toolbar for one-click access.

### Option B: Build Locally
```bash
npm install
npm run build
```
Then load `dist/extension/` via **Load unpacked** in `chrome://extensions/`.

---

## 2. Domain Allowlist (Safe by Default)

To avoid running hooks on unrelated personal sites, ReproReel only activates on allowlisted URL patterns.

- **Default allowlist**:
  - `*://localhost/*`
  - `*://127.0.0.1/*`
- **One-click domain activation**: Navigate to any test/staging domain, open the ReproReel popup, and click **Enable for this domain & reload**.
- **Custom patterns**: Open the **Settings / Allowlist** section in the popup to add or remove wildcard patterns (e.g., `*://staging.example.com/*`, `*://*.myapp.test/*`).

---

## 3. Recording Modes & Tracks

Once active on an allowlisted page, ReproReel silently records into an in-memory ring buffer:

1. **DOM Replay (`rrweb`)**: Sliding 3-bucket ring buffer with automatic CSS stylesheet deduplication (`__REPRO_CSS_REF__`) to minimize memory and export size.
2. **Network (`fetch` / `XMLHttpRequest`)**: Captures request/response headers, status, latency, bodies (truncated safely), and `x-request-id` / `traceparent` headers.
3. **WebSocket Dual-Pool**:
   - **Business Pool**: Preserves all non-noisy business messages without eviction by high-frequency streams.
   - **Noisy Pool**: Throttles high-frequency channels (`ticker`, `tickers`, `orderbook`, `order.book`, `depth`, `kline`, `klines`, `candle`, `candles`, `trade`, `trades`, `mark.price`, `ping`, `pong`, `heartbeat`).
4. **Console, Exceptions & CSP**: Captures `console.log/info/warn/error`, `window.onerror`, `unhandledrejection`, and `securitypolicyviolation` events.
5. **Canvas / Chart Overlay (Optional)**:
   - Standard DOM replay cannot record `<canvas>` drawing operations or WebGL charts.
   - Toggle **Canvas / Chart Overlay** in the popup to capture low-frequency cropped JPEG snapshots of `<canvas>` / same-origin iframe charts (ECharts, Chart.js, TradingView, etc.) and composite them synchronously over the replay player.

---

## 4. Exporting Evidence

Open the ReproReel popup (or press **`Alt+Shift+E`** on Windows/Linux / **`Option+Shift+E`** on macOS):

| Export Action | Output File | Best For |
| --- | --- | --- |
| **Offline Replay HTML** | `*.replay.html` | Self-contained 4-track player. Double-click to open anywhere with zero internet access. |
| **Compact Data Archive** | `*.repro.gz` | Tiny gzipped JSON archive (~50–200 KB). Open inside [`repro-reel-viewer.html`](https://github.com/jhinzzz/repro-reel/releases/download/v1.0.0/repro-reel-viewer.html). |
| **Evidence ZIP Bundle** | `*.zip` | Watermarked screenshot + Markdown bug report + redacted JSON logs + offline replay HTML. |
| **Copy Issue Report** | Clipboard (Markdown) | Paste directly into GitHub Issues, Jira, or Linear. |

All downloaded files are saved cleanly under your browser's Downloads directory in `ReproReel-Evidence/<ticket-or-date>/`.

---

## 5. Using the Standalone Offline Viewer (`repro-reel-viewer.html`)

When sharing many recordings with teammates, exporting `.repro.gz` files instead of full `.html` files saves disk space and upload bandwidth:

1. Download [`repro-reel-viewer.html`](https://github.com/jhinzzz/repro-reel/releases/download/v1.0.0/repro-reel-viewer.html) once.
2. Double-click `repro-reel-viewer.html` in any modern browser (works 100% offline).
3. Drag and drop any `.repro.gz` (or `.json`) archive onto the page to inspect synchronized DOM replay, Network, WebSocket, Console, Step bookmarks, and Canvas overlay frames.

---

## 6. Privacy & Automatic Redaction

Before any data leaves the browser, ReproReel applies a fail-closed redaction engine defined in [`specs/redaction-policy.v1.json`](../specs/redaction-policy.v1.json):

- **Redacted by default**: `Authorization`, `Cookie`, `Set-Cookie`, JWT tokens, `api_key`, `api_secret`, `password`, `private_key`, `mnemonic`, `seed`, `passkey`, and similar secret keys/patterns.
- **Preserved for debugging**: `requestId`, `traceId`, `orderId`, HTTP status codes, error codes, and timestamps.
- **Blocked DOM regions**: Elements with class `repro-rrweb-block` and cross-origin authentication/payment iframes are excluded from DOM snapshots.
- **Emergency kill switch**: Call `window.__REPRO_REEL__.disable()` in DevTools Console (or toggle off in the popup) to immediately detach hooks without reloading.
