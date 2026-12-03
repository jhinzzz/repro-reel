# Changelog

All notable changes to **ReproReel** are documented in this file.

## [1.0.0] - 2026-12-03

### Added
- **4-Track Synchronized Flight Recorder**:
  - **DOM Replay Track**: Ring-buffered `rrweb` snapshots & incremental mutations (default 90s / up to 600s) with automatic CSS stylesheet deduplication (`__REPRO_CSS_REF__`) and privacy blocking for cross-origin auth/payment iframes.
  - **Network Track**: Non-intrusive `fetch` & `XMLHttpRequest` hooks with status codes, durations, request/response bodies, and trace/request-ID extraction.
  - **WebSocket Dual-Pool Track**: Separate high-priority business event pool and throttled noisy-channel pool (e.g., `ticker`, `orderbook`, `kline`, `depth`, `heartbeat`), extensible via `extraNoisyChannels`.
  - **Console & Error Track**: Captures `console.*`, `window.onerror`, `unhandledrejection`, and `securitypolicyviolation` (CSP) events.
- **Canvas / Chart Overlay Capture**:
  - Low-frequency cropped JPEG overlay frames for `<canvas>` and same-origin iframe charts (ECharts, Chart.js, TradingView, etc.) rendered directly on top of the DOM replay timeline.
- **Built-in Fail-Closed Redaction Engine**:
  - Default-deny sensitive field redaction based on `specs/redaction-policy.v1.json` (tokens, cookies, secrets, JWTs, API keys, passwords, passkeys, mnemonics).
  - Preserves diagnostic identifiers (`requestId`, `traceId`, `orderId`, error codes, status codes).
- **100% Offline Replay Artifacts**:
  - **Self-Contained Offline HTML**: Zero external CDN dependencies; works completely air-gapped.
  - **Compact `.repro.gz` Archive**: Lightweight gzipped JSON archive for sharing with the standalone `repro-reel-viewer.html` player.
  - **Evidence ZIP Bundle**: Includes screenshot, issue report markdown, redacted network/console/WS JSON, and offline replay HTML.
- **Chrome MV3 Extension**:
  - Safe-by-default allowlist (`*://localhost/*`, `*://127.0.0.1/*`) with one-click domain enablement and customizable domain patterns in the popup.
  - Keyboard shortcut (`Alt+Shift+E` / `Option+Shift+E`) for instant evidence capture.
- **AI Browser Agent & Playwright Toolkit**:
  - Zero-extension-install init-script bundle (`dist/agent/agent-init.js`).
  - Playwright helper (`dist/agent/playwright-helper.mjs`) and CLI packer (`dist/agent/pack-evidence.mjs`).
  - Agent Skill definition (`skills/repro-reel/SKILL.md`).
