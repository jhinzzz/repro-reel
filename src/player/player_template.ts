/**
 * Self-contained offline HTML template for the ReproReel v1.0.0
 * 4-Track Synchronized Time Machine Replay Player & Shared `.repro.gz` Viewer.
 *
 * Zero CDN, zero external requests, dark engineering debug theme.
 * v1.0.0 additions:
 * - Unified NOISY_WS_CHANNELS shared with PriorityWsBuffer
 * - Dedicated CSP violation badge & styling (`csp_violation`)
 */

import { NOISY_WS_CHANNELS_LIST } from "../shared/ws_buffer";

export interface PlayerTemplateInput {
  mode?: "embedded" | "viewer";
  title: string;
  replayerCss: string;
  replayerJs: string;
  payloadData: string;
  payloadEncoding: "gzip+base64" | "json";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeInlineScript(js: string): string {
  return js
    .replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]+\s*$/, "")
    .replace(/<\/script/gi, "<\\/script");
}

const PLAYER_CSS = `
:root {
  --bg: #0b1120;
  --surface: #111827;
  --surface-2: #1e293b;
  --border: #273449;
  --text: #f1f5f9;
  --text-dim: #94a3b8;
  --accent: #38bdf8;
  --accent-bg: rgba(56, 189, 248, 0.14);
  --ws: #2dd4bf;
  --ws-bg: rgba(45, 212, 191, 0.14);
  --err: #fb7185;
  --err-bg: rgba(251, 113, 133, 0.16);
  --warn: #fbbf24;
  --warn-bg: rgba(251, 191, 36, 0.16);
  --ok: #4ade80;
  --ok-bg: rgba(74, 222, 128, 0.14);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
  width: 100%; height: 100%; overflow: hidden;
  background: var(--bg); color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
}
.hidden { display: none !important; }
.app {
  display: flex; flex-direction: column;
  width: 100vw; height: 100vh;
}
/* Top Bar */
.topbar {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; padding: 7px 14px;
  background: var(--surface); border-bottom: 1px solid var(--border);
  flex-shrink: 0; min-height: 46px; flex-wrap: wrap;
}
.topbar-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.brand {
  display: inline-flex; align-items: center; gap: 6px;
  font-weight: 700; font-size: 13px; color: #fff; white-space: nowrap;
}
.brand-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: var(--accent); box-shadow: 0 0 8px var(--accent);
}
.badge {
  display: inline-flex; align-items: center; padding: 2px 7px;
  border-radius: 999px; font-size: 11px; font-weight: 600;
  background: var(--surface-2); color: var(--text-dim); border: 1px solid var(--border);
  white-space: nowrap;
}
.badge-ticket { background: var(--accent-bg); color: var(--accent); border-color: rgba(56,189,248,0.35); }
.route-text {
  color: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  max-width: 320px;
}
.meta-counts { color: var(--text-dim); font-size: 11.5px; white-space: nowrap; }
.topbar-right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
.session-select {
  background: #0b1120; color: var(--text); border: 1px solid rgba(56,189,248,0.45);
  border-radius: 6px; padding: 4px 8px; font-size: 12px; max-width: 220px; outline: none;
}
.btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 5px 10px; border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface-2); color: var(--text); cursor: pointer;
  font-size: 12px; font-weight: 500; transition: all 0.14s ease; white-space: nowrap;
}
.btn:hover { border-color: var(--accent); background: #26354d; }
.btn-primary {
  background: rgba(56, 189, 248, 0.18); border-color: rgba(56, 189, 248, 0.45); color: #e0f2fe;
}
.btn-primary:hover { background: rgba(56, 189, 248, 0.28); }
.btn-active {
  background: var(--accent); color: #082f49; border-color: var(--accent); font-weight: 700;
}
.btn-copied {
  background: var(--ok-bg) !important; color: var(--ok) !important;
  border-color: rgba(74, 222, 128, 0.5) !important;
}
.scope-banner {
  background: #172033; border-bottom: 1px solid var(--border);
  padding: 6px 14px; font-size: 11.5px; color: #cbd5e1;
  display: none; align-items: center; justify-content: space-between; gap: 10px;
}
.scope-banner.open { display: flex; }

/* Main Split Workspace */
.workspace {
  display: flex; flex: 1; min-height: 0; overflow: hidden; position: relative;
}
.pane-left {
  width: 60%; min-width: 380px; display: flex; flex-direction: column;
  border-right: 1px solid var(--border); background: #070b14; position: relative;
}
.stage-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px; background: #0f172a; border-bottom: 1px solid var(--border);
  flex-shrink: 0; flex-wrap: wrap;
}
.pill-group { display: inline-flex; background: #090e1a; padding: 2px; border-radius: 6px; border: 1px solid var(--border); gap: 2px; }
.pill {
  padding: 4px 9px; border: none; background: transparent; color: var(--text-dim);
  border-radius: 4px; cursor: pointer; font-size: 11.5px; font-weight: 600;
}
.pill:hover { color: #e2e8f0; }
.pill.active { background: var(--surface-2); color: #fff; }
.stage-tools { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-dim); }
.stage-body {
  flex: 1; display: flex; min-height: 0; overflow: hidden; position: relative;
}
.stage-body.mode-split {
  flex-direction: column;
}
.stage-body.mode-split .stage-viewport,
.stage-body.mode-split .keyframe-stage {
  display: flex !important;
  flex: 1 1 50%;
  min-height: 0;
  border-bottom: 1px solid var(--border);
}
.stage-viewport {
  flex: 1; position: relative; overflow: hidden;
  display: flex; align-items: center; justify-content: center; padding: 6px;
}
.stage-viewport.inspect-scroll { overflow: auto; align-items: flex-start; justify-content: flex-start; }
.replayer-mount {
  position: relative; transform-origin: top left;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
  border: 1px solid #334155; border-radius: 6px; overflow: hidden; background: #0b1120;
  flex-shrink: 0;
}
.replayer-mount .replayer-wrapper { position: relative; }
.replayer-mount.allow-inspect .replayer-wrapper iframe { pointer-events: auto !important; }

/* K-line Cropped Frame Overlay inside scaled replayer-mount */
.canvas-overlay {
  position: absolute;
  z-index: 30;
  pointer-events: none;
  overflow: hidden;
  border-radius: 4px;
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.55);
  background: #0b1120;
}
.canvas-overlay img {
  width: 100%;
  height: 100%;
  object-fit: fill;
  display: block;
}
.canvas-overlay-badge {
  position: absolute;
  top: 6px;
  right: 8px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.82);
  color: #7dd3fc;
  border: 1px solid rgba(56, 189, 248, 0.45);
  font-size: 11px;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  backdrop-filter: blur(4px);
  white-space: nowrap;
}

.inspect-tip {
  position: absolute; bottom: 10px; left: 50%; transform: translateX(-50%);
  background: rgba(15, 23, 42, 0.94); color: #bae6fd; border: 1px solid rgba(56,189,248,0.45);
  padding: 5px 12px; border-radius: 999px; font-size: 11.5px; pointer-events: none;
  display: none; z-index: 40; white-space: nowrap;
}
.inspect-tip.visible { display: block; }
.keyframe-stage {
  display: none; flex: 1; flex-direction: column; align-items: center; justify-content: center;
  padding: 8px; gap: 6px; overflow: auto; background: #070b14;
}
.keyframe-stage.active { display: flex; }
.keyframe-stage img {
  max-width: 100%; max-height: calc(100% - 26px); object-fit: contain;
  border: 1px solid #334155; border-radius: 6px; box-shadow: 0 10px 30px rgba(0,0,0,0.55);
}
.keyframe-caption { font-size: 11.5px; color: var(--text-dim); text-align: center; }
.empty-stage {
  color: var(--text-dim); text-align: center; padding: 24px; line-height: 1.7;
}

/* Shared Viewer Dropzone Overlay */
.viewer-dropzone {
  position: absolute; inset: 0; z-index: 100;
  background: rgba(11, 17, 32, 0.95);
  display: flex; align-items: center; justify-content: center; padding: 24px;
}
.drop-card {
  max-width: 520px; width: 100%;
  border: 2px dashed rgba(56, 189, 248, 0.5);
  border-radius: 14px; padding: 36px 28px;
  background: #0f172a; text-align: center;
  display: flex; flex-direction: column; align-items: center; gap: 14px;
  transition: border-color 0.15s, background 0.15s;
}
.drop-card.dragover {
  border-color: var(--ok);
  background: #132238;
}
.drop-icon { font-size: 42px; line-height: 1; }
.drop-title { font-size: 17px; font-weight: 700; color: #f8fafc; }
.drop-sub { font-size: 12.5px; color: var(--text-dim); line-height: 1.65; }

/* Right Pane: Event & Step Stream */
.pane-right {
  width: 40%; min-width: 320px; display: flex; flex-direction: column;
  background: var(--surface); min-height: 0;
}
.stream-header {
  padding: 8px 10px; border-bottom: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
}
.tabs { display: flex; gap: 4px; flex-wrap: nowrap; }
.tab {
  flex: 1; padding: 5px 5px; border-radius: 6px; border: 1px solid transparent;
  background: #0f172a; color: var(--text-dim); cursor: pointer;
  font-size: 11px; font-weight: 600; text-align: center; white-space: nowrap;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
}
.tab:hover { color: #fff; }
.tab.active { background: var(--accent-bg); color: var(--accent); border-color: rgba(56,189,248,0.4); }
.tab-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.tab-dot-ok { background: var(--ok); }
.tab-dot-fail { background: var(--err); box-shadow: 0 0 6px var(--err); }
.tab-dot-warn { background: var(--warn); }
.search-row { display: flex; gap: 6px; align-items: center; }
.search-input {
  flex: 1; min-width: 0; padding: 5px 9px; border-radius: 6px; border: 1px solid var(--border);
  background: #0b1120; color: var(--text); font-size: 12px; outline: none;
}
.search-input:focus { border-color: var(--accent); }
.btn-noise { padding: 5px 8px; font-size: 11px; flex-shrink: 0; }
.chip-bar {
  display: none; flex-wrap: wrap; gap: 4px; align-items: center;
}
.chip-bar.visible { display: flex; }
.chip {
  padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border);
  background: #0b1120; color: var(--text-dim); font-size: 10.5px; cursor: pointer;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.chip:hover { color: #fff; border-color: var(--ws); }
.chip.active { background: var(--ws-bg); color: var(--ws); border-color: rgba(45,212,191,0.5); font-weight: 600; }

.event-list {
  flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 4px;
}
.ev-row {
  border: 1px solid var(--border); border-left: 3px solid transparent;
  border-radius: 6px; background: #0f172a; cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.ev-row:hover { background: #162236; }
.ev-row.ev-current {
  border-left-color: var(--accent); background: rgba(56, 189, 248, 0.11);
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.25);
}
.ev-row.ev-future { opacity: 0.62; }
.ev-head {
  display: flex; align-items: center; gap: 7px; padding: 6px 8px;
}
.ev-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px; color: var(--text-dim); flex-shrink: 0; min-width: 62px;
}
.ev-badge {
  font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px;
  flex-shrink: 0; letter-spacing: 0.2px;
}
.b-http-ok { background: var(--accent-bg); color: var(--accent); }
.b-http-err { background: var(--err-bg); color: var(--err); }
.b-ws { background: var(--ws-bg); color: var(--ws); }
.b-ws-err { background: var(--warn-bg); color: var(--warn); }
.b-con-err { background: var(--err-bg); color: var(--err); }
.b-con-csp { background: rgba(217, 70, 239, 0.16); color: #f0abfc; }
.b-con-warn { background: var(--warn-bg); color: var(--warn); }
.b-step-pass { background: var(--ok-bg); color: var(--ok); }
.b-step-fail { background: var(--err-bg); color: var(--err); }
.b-step-warn { background: var(--warn-bg); color: var(--warn); }
.b-step-info { background: var(--accent-bg); color: var(--accent); }
.ev-summary {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; color: #e2e8f0;
}
.ev-detail {
  display: none; padding: 8px 10px; border-top: 1px solid var(--border);
  background: #090e1a; font-size: 11.5px; overflow: hidden;
}
.ev-row.expanded .ev-detail { display: block; }
.detail-actions { display: flex; justify-content: flex-end; gap: 6px; margin-bottom: 6px; }
.detail-label { font-size: 10.5px; color: var(--text-dim); margin: 6px 0 3px; text-transform: uppercase; letter-spacing: 0.4px; }
.detail-pre {
  background: #0f172a; border: 1px solid var(--border); border-radius: 5px;
  padding: 7px; overflow-x: auto; max-height: 220px; overflow-y: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
  color: #cbd5e1; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; line-height: 1.48;
}
/* JSON syntax highlighting */
.jk { color: #7dd3fc; }
.js { color: #86efac; }
.jn { color: #fcd34d; }
.jb { color: #c4b5fd; }

/* Bottom Control Bar */
.controls {
  flex-shrink: 0; background: var(--surface); border-top: 1px solid var(--border);
  padding: 7px 14px 9px; display: flex; flex-direction: column; gap: 6px;
}
.timeline-wrap { position: relative; padding-top: 18px; }
.ticks-layer {
  position: absolute; top: 0; left: 0; right: 0; height: 16px;
  pointer-events: none; overflow: visible;
}
.tick {
  position: absolute; top: 5px; width: 2px; height: 9px; border-radius: 1px;
  transform: translateX(-1px); opacity: 0.85;
}
.tick-http { background: var(--accent); }
.tick-http-err { background: var(--err); height: 11px; top: 3px; width: 3px; }
.tick-ws { background: var(--ws); }
.tick-console { background: var(--err); height: 11px; top: 3px; width: 3px; }
.step-marker {
  position: absolute; top: 2px; width: 10px; height: 10px;
  transform: translateX(-5px) rotate(45deg);
  border-radius: 2px; border: 1px solid #0b1120;
  pointer-events: auto; cursor: pointer; z-index: 10;
  transition: transform 0.12s ease;
}
.step-marker:hover { transform: translateX(-5px) rotate(45deg) scale(1.3); z-index: 20; }
.step-pass { background: var(--ok); }
.step-fail { background: var(--err); box-shadow: 0 0 6px var(--err); }
.step-warn { background: var(--warn); }
.step-info { background: var(--accent); }

.slider {
  -webkit-appearance: none; appearance: none; width: 100%; height: 6px;
  border-radius: 999px; background: #26354d; outline: none; cursor: pointer;
}
.slider::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none; width: 14px; height: 14px;
  border-radius: 50%; background: var(--accent); border: 2px solid #fff;
  box-shadow: 0 0 8px rgba(56,189,248,0.7); cursor: grab;
}
.controls-row {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
}
.ctrl-group { display: flex; align-items: center; gap: 5px; }
.btn-step { padding: 4px 8px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
.time-readout {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px; color: #e2e8f0; display: flex; align-items: center; gap: 8px;
}
.time-rel-end { color: var(--text-dim); font-size: 11px; }
.hotkey-hint { color: #64748b; font-size: 10.5px; margin-left: 6px; }
.legend { display: flex; align-items: center; gap: 9px; font-size: 11px; color: var(--text-dim); }
.legend-item { display: inline-flex; align-items: center; gap: 4px; }
.legend-dot { width: 7px; height: 7px; border-radius: 50%; }
.legend-diamond { width: 7px; height: 7px; transform: rotate(45deg); border-radius: 1px; }

/* Toast */
.toast {
  position: fixed; right: 16px; bottom: 86px; z-index: 9999;
  background: #0f172a; color: #f8fafc; border: 1px solid var(--accent);
  padding: 8px 14px; border-radius: 8px; font-size: 12.5px;
  box-shadow: 0 10px 28px rgba(0,0,0,0.45); opacity: 0; pointer-events: none;
  transition: opacity 0.2s ease;
}
.toast.show { opacity: 1; }
`;

const PLAYER_RUNTIME_JS = `
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function flashButtonCopied(btn, label) {
    if (!btn) return;
    const orig = btn.dataset.origLabel || btn.textContent;
    btn.dataset.origLabel = orig;
    btn.textContent = label || "✓ 已复制";
    btn.classList.add("btn-copied");
    clearTimeout(btn._copyTimer);
    btn._copyTimer = setTimeout(() => {
      btn.textContent = orig;
      btn.classList.remove("btn-copied");
    }, 1800);
  }

  async function copyText(text, okMsg, btn) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        ta.remove();
      } catch {
        ok = false;
      }
    }
    if (ok) {
      showToast(okMsg || "已复制到剪贴板");
      flashButtonCopied(btn, "✓ 已复制");
    } else {
      showToast("剪贴板写入失败，请手动复制");
    }
    return ok;
  }

  function formatMs(ms) {
    const neg = ms < 0;
    const abs = Math.abs(Math.round(ms));
    const sec = Math.floor(abs / 1000);
    const min = Math.floor(sec / 60);
    const remSec = sec % 60;
    const remMs = abs % 1000;
    const prefix = neg ? "-" : "";
    return prefix + String(min).padStart(2, "0") + ":" + String(remSec).padStart(2, "0") + "." + String(remMs).padStart(3, "0");
  }

  function formatRelSec(ms) {
    const sign = ms >= 0 ? "+" : "-";
    return sign + (Math.abs(ms) / 1000).toFixed(3) + "s";
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function highlightJsonHtml(text) {
    if (!text || typeof text !== "string") return "";
    const t = text.trim();
    if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
      try {
        const pretty = JSON.stringify(JSON.parse(t), null, 2);
        const escaped = escapeHtml(pretty);
        return escaped.replace(
          /(&quot;(?:\\\\u[a-zA-Z0-9]{4}|\\\\[^u]|[^\\\\&]|&(?!quot;))*&quot;(\\s*:)?|\\b(?:true|false|null)\\b|-?\\d+(?:\\.\\d*)?(?:[eE][+\\-]?\\d+)?)/g,
          (match) => {
            if (match.startsWith("&quot;")) {
              if (match.endsWith(":")) return '<span class="jk">' + match + "</span>";
              return '<span class="js">' + match + "</span>";
            }
            if (match === "true" || match === "false" || match === "null") {
              return '<span class="jb">' + match + "</span>";
            }
            return '<span class="jn">' + match + "</span>";
          }
        );
      } catch {
        return escapeHtml(text);
      }
    }
    return escapeHtml(text);
  }

  const NOISY_WS_CHANNELS = new Set(${JSON.stringify(NOISY_WS_CHANNELS_LIST)});

  function extractWsChannel(payload) {
    if (!payload || typeof payload !== "string") return "";
    const t = payload.trim();
    if (!t.startsWith("{")) return "";
    try {
      const obj = JSON.parse(t);
      const ch = obj.channel || obj.topic || obj.e || obj.op || obj.type || "";
      return typeof ch === "string" ? ch.slice(0, 40) : "";
    } catch {
      return "";
    }
  }

  function findActiveCanvasFrame(frames, targetTs) {
    if (!frames || frames.length === 0) return null;
    if (targetTs < frames[0].ts) {
      if (frames[0].ts - targetTs <= 1500) return { frame: frames[0], index: 0 };
      return null;
    }
    let lo = 0;
    let hi = frames.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid].ts <= targetTs) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return { frame: frames[ans], index: ans };
  }

  async function decompressGzipBytes(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("当前浏览器不支持 DecompressionStream，请使用 Chrome 80+ / Edge / Safari 16.4+");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }

  function hydrateCapsuleCssTable(capsule) {
    if (!capsule || !Array.isArray(capsule.cssTable) || capsule.cssTable.length === 0) {
      return capsule;
    }
    const table = capsule.cssTable;
    const prefix = "__REPRO_CSS_REF__:";
    function resolveRef(val) {
      if (typeof val === "string" && val.startsWith(prefix)) {
        const idx = Number(val.slice(prefix.length));
        if (Number.isInteger(idx) && idx >= 0 && idx < table.length) {
          return table[idx];
        }
      }
      return val;
    }
    function walk(node) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i]);
        return;
      }
      if (typeof node.textContent === "string" && node.textContent.startsWith(prefix)) {
        node.textContent = resolveRef(node.textContent);
      }
      if (node.attributes && typeof node.attributes === "object" && typeof node.attributes._cssText === "string" && node.attributes._cssText.startsWith(prefix)) {
        node.attributes._cssText = resolveRef(node.attributes._cssText);
      }
      if (Array.isArray(node.childNodes)) {
        for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
      }
    }
    if (Array.isArray(capsule.rrwebEvents)) {
      for (const ev of capsule.rrwebEvents) {
        if (ev && ev.type === 2 && ev.data && ev.data.node) {
          walk(ev.data.node);
        }
      }
    }
    return capsule;
  }

  async function parseCapsuleFile(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    const text = isGzip ? await decompressGzipBytes(bytes) : new TextDecoder().decode(bytes);
    return hydrateCapsuleCssTable(JSON.parse(text));
  }

  async function loadEmbeddedCapsule() {
    const dataEl = $("repro-capsule-data");
    if (!dataEl) return null;
    const enc = dataEl.getAttribute("data-encoding") || "json";
    const raw = (dataEl.textContent || "").trim();
    if (!raw) return null;
    if (enc === "gzip+base64") {
      const binStr = atob(raw);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const jsonText = await decompressGzipBytes(bytes);
      return hydrateCapsuleCssTable(JSON.parse(jsonText));
    }
    return hydrateCapsuleCssTable(JSON.parse(raw));
  }

  function buildUnifiedTimeline(snapshot, steps, startTs) {
    const items = [];
    const curls = snapshot.curls || {};

    for (const s of steps || []) {
      const ts = s.wallTs || startTs;
      const st = s.status || "info";
      const badgeClass =
        st === "pass"
          ? "b-step-pass"
          : st === "fail"
            ? "b-step-fail"
            : st === "warn"
              ? "b-step-warn"
              : "b-step-info";
      items.push({
        id: "step:" + s.id,
        track: "steps",
        wallTs: ts,
        relMs: ts - startTs,
        isErr: st === "fail",
        isNoise: false,
        stepStatus: st,
        wsChannel: "",
        badge: "#" + (s.index || 0) + " " + st.toUpperCase(),
        badgeClass,
        summary: s.title || ("Step " + s.index),
        searchText: ("step " + s.index + " " + st + " " + (s.title || "") + " " + (s.detail || "")).toLowerCase(),
        raw: s
      });
    }

    for (const r of snapshot.http || []) {
      const ts = r.startedAt || startTs;
      const isErr = Boolean(r.error || (r.status === 0 && !r.opaque) || r.status >= 400);
      let shortUrl = r.url || "";
      try {
        const u = new URL(r.url);
        shortUrl = u.pathname + u.search;
      } catch {}
      items.push({
        id: "http:" + r.id,
        track: "http",
        wallTs: ts,
        relMs: ts - startTs,
        isErr,
        isNoise: false,
        wsChannel: "",
        badge: r.error ? "ERR" : (r.opaque ? "OPAQUE" : String(r.status)),
        badgeClass: isErr ? "b-http-err" : "b-http-ok",
        summary: (r.method || "GET") + " " + shortUrl + " (" + (r.durationMs || 0) + "ms)",
        searchText: ((r.method || "") + " " + (r.url || "") + " " + (r.status || "") + " " + (r.requestBody || "") + " " + (r.responseBody || "")).toLowerCase(),
        raw: r,
        curl: curls[r.id] || ""
      });
    }

    for (const f of snapshot.ws || []) {
      const ts = f.wallTs || startTs;
      const isErr = f.kind === "error" || f.kind === "close";
      const wsChannel = extractWsChannel(f.payload);
      const isNoise = !isErr && f.kind === "message" && NOISY_WS_CHANNELS.has(wsChannel.toLowerCase());
      const preview = (f.payload || f.reason || f.url || "").replace(/\\s+/g, " ").slice(0, 140);
      items.push({
        id: "ws:" + f.id,
        track: "ws",
        wallTs: ts,
        relMs: ts - startTs,
        isErr,
        isNoise,
        wsChannel,
        badge: wsChannel ? ("WS " + wsChannel) : ("WS " + String(f.kind || "msg").toUpperCase()),
        badgeClass: isErr ? "b-ws-err" : "b-ws",
        summary: preview || f.url,
        searchText: ("ws " + f.kind + " " + wsChannel + " " + (f.url || "") + " " + (f.payload || "")).toLowerCase(),
        raw: f
      });
    }

    for (const c of snapshot.console || []) {
      const ts = c.wallTs || startTs;
      const isWarn = c.level === "warn";
      const isCsp = c.level === "csp_violation";
      items.push({
        id: "con:" + c.id,
        track: "console",
        wallTs: ts,
        relMs: ts - startTs,
        isErr: !isWarn,
        isNoise: false,
        wsChannel: "",
        badge: isWarn ? "WARN" : isCsp ? "CSP" : "ERR",
        badgeClass: isWarn ? "b-con-warn" : isCsp ? "b-con-csp" : "b-con-err",
        summary: (c.message || "").replace(/\\s+/g, " ").slice(0, 160),
        searchText: (c.level + " " + (c.message || "") + " " + (c.stack || "")).toLowerCase(),
        raw: c
      });
    }

    items.forEach((item, idx) => { item._idx = idx; });
    items.sort((a, b) => {
      if (a.wallTs !== b.wallTs) return a.wallTs - b.wallTs;
      const aSeq = a.raw && typeof a.raw.seq === "number" ? a.raw.seq : Number.MAX_SAFE_INTEGER;
      const bSeq = b.raw && typeof b.raw.seq === "number" ? b.raw.seq : Number.MAX_SAFE_INTEGER;
      if (aSeq !== bSeq) return aSeq - bSeq;
      return a._idx - b._idx;
    });
    return items;
  }

  const CANVAS_HINT_SVG =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="520" height="120" viewBox="0 0 520 120">' +
        '<rect x="6" y="6" width="508" height="108" rx="10" fill="rgba(15,23,42,0.88)" stroke="rgba(56,189,248,0.45)" stroke-width="1.5" stroke-dasharray="6 4"/>' +
        '<text x="260" y="50" text-anchor="middle" fill="#bae6fd" font-family="-apple-system,PingFang SC,sans-serif" font-size="14" font-weight="600">📊 Canvas / Chart / WebGL 默认瘦身占位</text>' +
        '<text x="260" y="78" text-anchor="middle" fill="#94a3b8" font-family="-apple-system,PingFang SC,sans-serif" font-size="12">可按 K 键对比关键帧，或录制时开启「📈 画布/图表叠层模式」叠层回放</text>' +
      "</svg>"
    );

  // Global controller state (supports switching sessions in shared viewer mode)
  const sessions = [];
  let activeSessionIdx = -1;

  let replayer = null;
  let events = [];
  let canvasFrames = [];
  let steps = [];
  let reportMarkdown = "";
  let keyframeDataUrl = "";
  let totalTime = 1000;
  let startTs = Date.now();
  let metaW = 1280;
  let metaH = 800;

  let activeStage = "dom";
  let inspectMode = false;
  let showCanvasOverlay = true;
  let lastCanvasFrameId = null;

  let allItems = [];
  let visibleItems = [];
  let rowElements = new Map();
  let noisyCount = 0;
  let wsChannels = [];

  let activeTab = "all";
  let searchQuery = "";
  let hideWsNoise = false;
  let onlyFailedSteps = false;
  let activeWsChannel = "";
  let expandedId = null;
  let currentMs = 0;
  let lastRenderedMs = -1;
  let isPlaying = false;
  let speed = 1;
  let rafId = null;
  let scrubRaf = null;
  let lastHighlightedId = null;

  const mount = $("replayer-mount");
  const viewport = $("stage-viewport");
  const slider = $("timeline-slider");
  const listEl = $("event-list");
  const chipBar = $("ws-chip-bar");
  const btnNoise = $("btn-toggle-noise");
  const btnCanvasOverlay = $("btn-toggle-canvas-overlay");

  function fitStage() {
    if (!replayer) return;
    if (activeStage === "keyframe") {
      $("scale-readout").textContent = "关键帧 " + metaW + "×" + metaH;
      return;
    }
    if (viewport.clientWidth < 50 || viewport.clientHeight < 50) return;
    if (inspectMode) {
      mount.style.transform = "scale(1)";
      mount.style.width = metaW + "px";
      mount.style.height = metaH + "px";
      mount.style.marginRight = "0px";
      mount.style.marginBottom = "0px";
      $("scale-readout").textContent = "1:1 (" + metaW + "×" + metaH + ")";
      return;
    }
    const pad = 12;
    const availW = Math.max(200, viewport.clientWidth - pad);
    const availH = Math.max(140, viewport.clientHeight - pad);
    const scale = Math.min(availW / metaW, availH / metaH, 1);
    mount.style.width = metaW + "px";
    mount.style.height = metaH + "px";
    mount.style.transform = "scale(" + scale.toFixed(4) + ")";
    const scaledW = metaW * scale;
    const scaledH = metaH * scale;
    mount.style.marginRight = -(metaW - scaledW) + "px";
    mount.style.marginBottom = -(metaH - scaledH) + "px";
    $("scale-readout").textContent = "缩放 " + Math.round(scale * 100) + "%";
  }

  function updateCanvasOverlay(ms) {
    const overlay = $("canvas-overlay");
    if (!overlay) return;
    if (!showCanvasOverlay || !canvasFrames || canvasFrames.length === 0) {
      overlay.classList.add("hidden");
      lastCanvasFrameId = null;
      return;
    }
    const absTs = startTs + ms;
    const found = findActiveCanvasFrame(canvasFrames, absTs);
    if (!found) {
      overlay.classList.add("hidden");
      lastCanvasFrameId = null;
      return;
    }
    const { frame, index } = found;
    const rect = frame.rect || { x: 0, y: 0, width: metaW, height: metaH, viewportW: metaW, viewportH: metaH };
    const sx = rect.viewportW > 0 ? metaW / rect.viewportW : 1;
    const sy = rect.viewportH > 0 ? metaH / rect.viewportH : 1;
    overlay.style.left = Math.round(rect.x * sx) + "px";
    overlay.style.top = Math.round(rect.y * sy) + "px";
    overlay.style.width = Math.round(rect.width * sx) + "px";
    overlay.style.height = Math.round(rect.height * sy) + "px";
    overlay.classList.remove("hidden");

    const img = $("canvas-overlay-img");
    if (lastCanvasFrameId !== frame.id) {
      img.src = frame.dataUrl;
      lastCanvasFrameId = frame.id;
    }
    const relSec = ((frame.ts - startTs) / 1000).toFixed(1);
    const sign = frame.ts - startTs >= 0 ? "+" : "";
    $("canvas-overlay-badge").textContent =
      "📈 K线实拍帧 " + sign + relSec + "s (" + (index + 1) + "/" + canvasFrames.length + ")";
  }

  function decorateDocCanvases(doc) {
    if (!doc || !doc.body) return;
    try {
      if (!doc.querySelector("style[data-qa-canvas-hint]")) {
        const st = doc.createElement("style");
        st.setAttribute("data-qa-canvas-hint", "1");
        st.textContent =
          'canvas[data-qa-canvas-ph="1"],iframe[data-qa-canvas-ph="1"]{background:rgba(15,23,42,0.82) url("' +
          CANVAS_HINT_SVG +
          '") center/min(88%,480px) no-repeat !important;outline:1px dashed rgba(56,189,248,0.42) !important;outline-offset:-2px !important;border-radius:6px !important;}';
        (doc.head || doc.documentElement).appendChild(st);
      }
      const canvases = doc.querySelectorAll("canvas");
      for (const c of canvases) {
        const rect = c.getBoundingClientRect();
        if (rect.width >= 200 && rect.height >= 120) {
          c.setAttribute("data-qa-canvas-ph", "1");
        }
      }
      const nestedIframes = doc.querySelectorAll("iframe");
      for (const ifr of nestedIframes) {
        try {
          const rect = ifr.getBoundingClientRect();
          const subDoc = ifr.contentDocument;
          const hasContent =
            subDoc && subDoc.body && subDoc.body.querySelectorAll("*:not(style):not(script)").length > 3;
          if (hasContent) {
            decorateDocCanvases(subDoc);
          } else if (rect.width >= 200 && rect.height >= 120) {
            ifr.setAttribute("data-qa-canvas-ph", "1");
          }
        } catch {
          const rect = ifr.getBoundingClientRect();
          if (rect.width >= 200 && rect.height >= 120) {
            ifr.setAttribute("data-qa-canvas-ph", "1");
          }
        }
      }
    } catch {}
  }

  function decorateUnrecordedCanvases() {
    const rootIfr = mount.querySelector("iframe");
    if (rootIfr && rootIfr.contentDocument) {
      decorateDocCanvases(rootIfr.contentDocument);
    }
  }

  function updateTimeReadout(ms) {
    $("time-current").textContent = formatMs(ms) + " / " + formatMs(totalTime);
    const fromEnd = ms - totalTime;
    $("time-rel-end").textContent = "距末尾 " + (fromEnd / 1000).toFixed(3) + "s";
    slider.value = String(Math.round(ms));
  }

  function syncHighlight(ms, autoScroll) {
    let latestId = null;
    for (const item of visibleItems) {
      const row = rowElements.get(item.id);
      if (!row) continue;
      if (item.relMs <= ms + 5) {
        latestId = item.id;
        row.classList.remove("ev-future");
      } else {
        row.classList.add("ev-future");
      }
      row.classList.remove("ev-current");
    }
    if (latestId) {
      const activeRow = rowElements.get(latestId);
      if (activeRow) {
        activeRow.classList.add("ev-current");
        if (autoScroll && latestId !== lastHighlightedId) {
          activeRow.scrollIntoView({ block: "nearest", behavior: "auto" });
        }
      }
    }
    lastHighlightedId = latestId;
  }

  function updatePlayBtn() {
    $("btn-play").textContent = isPlaying ? "⏸ 暂停" : "▶ 播放";
  }

  function seekTo(ms, autoScroll, forceRender) {
    const clamped = Math.max(0, Math.min(totalTime, Math.round(ms)));
    currentMs = clamped;
    if (isPlaying) {
      isPlaying = false;
      updatePlayBtn();
      cancelAnimationFrame(rafId);
    }
    if (replayer && (forceRender || Math.abs(clamped - lastRenderedMs) >= 15)) {
      try {
        replayer.pause(clamped);
        lastRenderedMs = clamped;
        decorateUnrecordedCanvases();
      } catch {}
    }
    updateCanvasOverlay(clamped);
    updateTimeReadout(clamped);
    syncHighlight(clamped, autoScroll !== false);
  }

  function tickPlay() {
    if (!isPlaying) return;
    if (replayer) {
      currentMs = Math.min(totalTime, Math.max(0, replayer.getCurrentTime()));
    } else {
      currentMs = Math.min(totalTime, currentMs + 16 * speed);
    }
    updateCanvasOverlay(currentMs);
    updateTimeReadout(currentMs);
    syncHighlight(currentMs, true);
    if (currentMs >= totalTime - 5) {
      isPlaying = false;
      if (replayer) replayer.pause(totalTime);
      lastRenderedMs = totalTime;
      updatePlayBtn();
      return;
    }
    rafId = requestAnimationFrame(tickPlay);
  }

  function togglePlay() {
    if (isPlaying) {
      isPlaying = false;
      cancelAnimationFrame(rafId);
      if (replayer) replayer.pause();
      updatePlayBtn();
      return;
    }
    if (currentMs >= totalTime - 20) currentMs = 0;
    if (activeStage === "keyframe") setStage("dom");
    isPlaying = true;
    updatePlayBtn();
    if (replayer) {
      replayer.setConfig({ speed });
      replayer.play(currentMs);
    }
    rafId = requestAnimationFrame(tickPlay);
  }

  function setStage(mode) {
    if ((mode === "keyframe" || mode === "split") && !keyframeDataUrl) mode = "dom";
    activeStage = mode;
    const body = $("stage-body");
    body.classList.toggle("mode-split", mode === "split");
    $("stage-viewport").style.display = mode === "keyframe" ? "none" : "flex";
    $("keyframe-stage").classList.toggle("active", mode === "keyframe" || mode === "split");
    $("pill-dom").classList.toggle("active", mode === "dom");
    $("pill-keyframe").classList.toggle("active", mode === "keyframe");
    $("pill-split").classList.toggle("active", mode === "split");
    $("btn-toggle-keyframe").classList.toggle("btn-active", mode !== "dom");
    requestAnimationFrame(fitStage);
  }

  function renderChips() {
    chipBar.innerHTML = "";
    if (activeTab === "steps" && steps.length > 0) {
      chipBar.classList.add("visible");
      const failCount = steps.filter((s) => s.status === "fail").length;
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "chip" + (!onlyFailedSteps ? " active" : "");
      allBtn.textContent = "全部步骤 (" + steps.length + ")";
      allBtn.addEventListener("click", () => {
        onlyFailedSteps = false;
        renderChips();
        renderEventList();
      });
      const failBtn = document.createElement("button");
      failBtn.type = "button";
      failBtn.className = "chip" + (onlyFailedSteps ? " active" : "");
      failBtn.textContent = "仅失败 (" + failCount + ")";
      failBtn.addEventListener("click", () => {
        onlyFailedSteps = !onlyFailedSteps;
        renderChips();
        renderEventList();
      });
      chipBar.append(allBtn, failBtn);
      return;
    }

    const showWs = activeTab === "ws" && wsChannels.length > 0;
    chipBar.classList.toggle("visible", showWs);
    if (!showWs) return;

    const allChip = document.createElement("button");
    allChip.type = "button";
    allChip.className = "chip" + (activeWsChannel === "" ? " active" : "");
    allChip.textContent = "全部频道";
    allChip.addEventListener("click", () => {
      activeWsChannel = "";
      renderChips();
      renderEventList();
    });
    chipBar.appendChild(allChip);
    for (const ch of wsChannels) {
      const cnt = allItems.filter((i) => i.wsChannel === ch).length;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip" + (activeWsChannel === ch ? " active" : "");
      chip.textContent = ch + " (" + cnt + ")";
      chip.addEventListener("click", () => {
        activeWsChannel = activeWsChannel === ch ? "" : ch;
        renderChips();
        renderEventList();
      });
      chipBar.appendChild(chip);
    }
  }

  function buildDetailHtml(item) {
    if (item.track === "steps") {
      const s = item.raw;
      let html = '<div class="detail-label">步骤书签</div><pre class="detail-pre">' +
        escapeHtml("#" + s.index + " [" + String(s.status || "info").toUpperCase() + "] " + (s.title || "") + "\\n时间偏移: " + formatRelSec(item.relMs)) +
        "</pre>";
      if (s.detail) {
        html += '<div class="detail-label">Detail</div><pre class="detail-pre">' + highlightJsonHtml(s.detail) + "</pre>";
      }
      return html;
    }
    if (item.track === "http") {
      const r = item.raw;
      const reqH = JSON.stringify(r.requestHeaders || {}, null, 2);
      const resH = JSON.stringify(r.responseHeaders || {}, null, 2);
      let html = '<div class="detail-actions">';
      if (item.curl) {
        html += '<button class="btn btn-copy-curl" type="button">📋 复制 cURL</button>';
      }
      html += "</div>";
      html += '<div class="detail-label">URL & 状态</div><pre class="detail-pre">' +
        escapeHtml((r.method || "GET") + " " + (r.url || "") + "\\nStatus: " + r.status + " (" + (r.durationMs || 0) + "ms)" + (r.error ? "\\nError: " + r.error : "")) +
        "</pre>";
      html += '<div class="detail-label">Request Headers (白名单脱敏)</div><pre class="detail-pre">' + highlightJsonHtml(reqH) + "</pre>";
      if (r.requestBody) html += '<div class="detail-label">Request Body</div><pre class="detail-pre">' + highlightJsonHtml(r.requestBody) + "</pre>";
      html += '<div class="detail-label">Response Headers</div><pre class="detail-pre">' + highlightJsonHtml(resH) + "</pre>";
      if (r.responseBody) html += '<div class="detail-label">Response Body</div><pre class="detail-pre">' + highlightJsonHtml(r.responseBody) + "</pre>";
      return html;
    }
    if (item.track === "ws") {
      const f = item.raw;
      let html = '<div class="detail-label">WebSocket 元信息</div><pre class="detail-pre">' +
        escapeHtml("Kind: " + f.kind + (item.wsChannel ? "  |  Channel: " + item.wsChannel : "") + "  |  Socket: " + (f.socketId || "-") + "\\nURL: " + (f.url || "")) +
        "</pre>";
      if (f.payload) {
        html += '<div class="detail-label">Frame Payload (已脱敏)</div><pre class="detail-pre">' +
          highlightJsonHtml(f.payload) + "</pre>";
      }
      return html;
    }
    const c = item.raw;
    let html = '<div class="detail-label">Console ' + escapeHtml(c.level || "error") + '</div><pre class="detail-pre">' +
      escapeHtml(c.message || "") + "</pre>";
    if (c.stack) {
      html += '<div class="detail-label">Stack Trace</div><pre class="detail-pre">' + escapeHtml(c.stack) + "</pre>";
    }
    return html;
  }

  function renderEventList() {
    const q = searchQuery.trim().toLowerCase();
    visibleItems = allItems.filter((item) => {
      if (activeTab !== "all" && item.track !== activeTab) return false;
      if (activeTab === "steps" && onlyFailedSteps && item.stepStatus !== "fail") return false;
      if (hideWsNoise && item.isNoise) return false;
      if (activeTab === "ws" && activeWsChannel && item.wsChannel !== activeWsChannel) return false;
      if (q && !item.searchText.includes(q)) return false;
      return true;
    });

    listEl.innerHTML = "";
    rowElements.clear();

    if (visibleItems.length === 0) {
      listEl.innerHTML = '<div class="empty-stage">无匹配的事件记录</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const item of visibleItems) {
      const row = document.createElement("div");
      row.className = "ev-row" + (expandedId === item.id ? " expanded" : "");
      row.dataset.id = item.id;

      const head = document.createElement("div");
      head.className = "ev-head";

      const tEl = document.createElement("span");
      tEl.className = "ev-time";
      tEl.textContent = formatRelSec(item.relMs);

      const bEl = document.createElement("span");
      bEl.className = "ev-badge " + item.badgeClass;
      bEl.textContent = item.badge;

      const sEl = document.createElement("span");
      sEl.className = "ev-summary";
      sEl.textContent = item.summary;
      sEl.title = item.summary;

      head.append(tEl, bEl, sEl);
      row.appendChild(head);

      const detail = document.createElement("div");
      detail.className = "ev-detail";
      if (expandedId === item.id) {
        detail.innerHTML = buildDetailHtml(item);
        const copyBtn = detail.querySelector(".btn-copy-curl");
        if (copyBtn) {
          copyBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            void copyText(item.curl, "已复制脱敏 cURL", copyBtn);
          });
        }
      }
      row.appendChild(detail);

      head.addEventListener("click", () => {
        const willExpand = expandedId !== item.id;
        expandedId = willExpand ? item.id : null;
        const targetMs = Math.max(0, Math.min(totalTime, item.relMs));
        seekTo(targetMs, false, true);
        if (activeStage === "keyframe") setStage("dom");
        renderEventList();
        syncHighlight(targetMs, false);
      });

      rowElements.set(item.id, row);
      frag.appendChild(row);
    }
    listEl.appendChild(frag);
    syncHighlight(currentMs, false);
  }

  function mountCapsule(capsule) {
    // Tear down any previous session
    if (isPlaying) {
      isPlaying = false;
      cancelAnimationFrame(rafId);
      updatePlayBtn();
    }
    if (replayer) {
      try { replayer.pause(); } catch {}
      replayer = null;
    }

    const dropzone = $("viewer-dropzone");
    if (dropzone) dropzone.classList.add("hidden");

    const snapshot = capsule.snapshot || {};
    events = Array.isArray(capsule.rrwebEvents) ? capsule.rrwebEvents : [];
    const rawCanvasFrames = Array.isArray(capsule.canvasFrames)
      ? capsule.canvasFrames
      : (Array.isArray(snapshot.canvasFrames) ? snapshot.canvasFrames : []);
    canvasFrames = rawCanvasFrames
      .filter((f) => f && typeof f.dataUrl === "string" && f.dataUrl.startsWith("data:image/") && typeof f.ts === "number" && Number.isFinite(f.ts) && f.ts > 0)
      .map((f, idx) => ({ f, idx }))
      .sort((a, b) => {
        if (a.f.ts !== b.f.ts) return a.f.ts - b.f.ts;
        const aPerf = typeof a.f.perfTs === "number" && Number.isFinite(a.f.perfTs) ? a.f.perfTs : Number.MAX_SAFE_INTEGER;
        const bPerf = typeof b.f.perfTs === "number" && Number.isFinite(b.f.perfTs) ? b.f.perfTs : Number.MAX_SAFE_INTEGER;
        if (aPerf !== bPerf) return aPerf - bPerf;
        const aSeq = typeof a.f.seq === "number" && Number.isFinite(a.f.seq) ? a.f.seq : Number.MAX_SAFE_INTEGER;
        const bSeq = typeof b.f.seq === "number" && Number.isFinite(b.f.seq) ? b.f.seq : Number.MAX_SAFE_INTEGER;
        if (aSeq !== bSeq) return aSeq - bSeq;
        return a.idx - b.idx;
      })
      .map((item) => item.f);
    for (let i = 1; i < canvasFrames.length; i++) {
      if (canvasFrames[i].ts < canvasFrames[i - 1].ts) {
        canvasFrames[i] = Object.assign({}, canvasFrames[i], { ts: canvasFrames[i - 1].ts });
      }
    }
    steps = Array.isArray(capsule.steps)
      ? capsule.steps
      : (Array.isArray(snapshot.steps) ? snapshot.steps : []);
    const capsuleActions = Array.isArray(capsule.actions)
      ? capsule.actions
      : (Array.isArray(snapshot.actions) ? snapshot.actions : []);
    reportMarkdown = capsule.reportMarkdown || "";
    keyframeDataUrl = capsule.keyframeDataUrl || "";

    const page = snapshot.page || {};
    const timelineMeta = snapshot.timeline || {};

    $("route-text").textContent = (page.hostname || "unknown") + (page.pathname || "/");
    $("route-text").title = page.url || "";
    $("ticket-badge").textContent = snapshot.ticketId || "general";
    $("scope-text").textContent = snapshot.captureScopeNote || "捕获范围：白名单主文档（不含跨域 iframe）";

    startTs = snapshot.capturedAtMs || Date.now();
    totalTime = 1000;
    metaW = (page.viewport && page.viewport.width) || 1280;
    metaH = (page.viewport && page.viewport.height) || 800;

    for (const ev of events) {
      if (ev && ev.type === 4 && ev.data && ev.data.width && ev.data.height) {
        metaW = ev.data.width;
        metaH = ev.data.height;
        break;
      }
    }

    // Rebuild mount container with fresh replayer target + kline overlay
    mount.innerHTML =
      '<div id="replayer-host"></div>' +
      '<div id="canvas-overlay" class="canvas-overlay hidden">' +
        '<img id="canvas-overlay-img" alt="K线实拍帧" />' +
        '<div id="canvas-overlay-badge" class="canvas-overlay-badge">📈 K线实拍帧</div>' +
      '</div>';

    const host = $("replayer-host");
    if (events.length >= 2 && window.rrwebReplay && window.rrwebReplay.Replayer) {
      startTs = events[0].timestamp;
      replayer = new window.rrwebReplay.Replayer(events, {
        root: host,
        speed,
        skipInactive: false,
        showWarning: false,
        showDebug: false,
        pauseAnimation: true,
        UNSAFE_replayCanvas: false,
        insertStyleRules: [
          ".rr-block, .repro-rrweb-block { background: repeating-linear-gradient(135deg, rgba(15,23,42,0.92), rgba(15,23,42,0.92) 12px, rgba(30,41,59,0.92) 12px, rgba(30,41,59,0.92) 24px) !important; border: 1px dashed rgba(56,189,248,0.45) !important; position: relative !important; overflow: hidden !important; }",
          ".rr-block::after, .repro-rrweb-block::after { content: '📊 K 线 / 图表区已瘦身占位 · 开启「📈 画布/图表叠层模式」可叠层回放'; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 12px; color: #7dd3fc; font-size: 13px; font-weight: 600; font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: rgba(7,11,20,0.45); pointer-events: none; }"
        ],
        mouseTail: {
          duration: 400,
          lineCap: "round",
          lineWidth: 2,
          strokeStyle: "#38bdf8"
        }
      });
      const meta = replayer.getMetaData();
      totalTime = Math.max(100, meta.totalTime || (events[events.length - 1].timestamp - startTs));
      startTs = meta.startTime || startTs;
      replayer.pause(0);
    } else {
      host.innerHTML = '<div class="empty-stage">本次捕获未包含足够的 DOM 录制帧（可能页面刚打开或已关闭时光机录制）。<br/>可点击上方「真实关键帧截图」查看画面，右侧事件流仍完整可用。</div>';
      const allTs = [
        ...(steps || []).map((s) => s.wallTs),
        ...(capsuleActions || []).map((a) => a.wallTs),
        ...(canvasFrames || []).map((f) => f.ts),
        ...(snapshot.http || []).map((r) => r.startedAt),
        ...(snapshot.ws || []).map((f) => f.wallTs),
        ...(snapshot.console || []).map((c) => c.wallTs)
      ].filter((t) => typeof t === "number" && Number.isFinite(t) && t > 0);
      if (allTs.length >= 2) {
        startTs = Math.min(...allTs);
        totalTime = Math.max(1000, Math.max(...allTs) - startTs);
      } else if (allTs.length === 1) {
        startTs = allTs[0];
        totalTime = 1000;
      }
    }

    const bucketInfo = timelineMeta.bucketCount ? (" · " + timelineMeta.bucketCount + " 桶") : "";
    $("window-badge").textContent = (totalTime / 1000).toFixed(1) + "s" + bucketInfo;
    $("meta-counts").textContent =
      "DOM " + events.length + " · HTTP " + (snapshot.http || []).length +
      " · WS " + (snapshot.ws || []).length +
      " · Err " + (snapshot.console || []).length +
      (steps.length > 0 ? (" · 步骤 " + steps.length) : "") +
      (canvasFrames.length > 0 ? (" · 📈 K线 " + canvasFrames.length + " 帧") : "");

    if (keyframeDataUrl) {
      $("keyframe-img").src = keyframeDataUrl;
      $("keyframe-caption").textContent = "出 Bug 瞬间真实视口关键帧（含 K 线 Canvas） · 捕获于 " + (snapshot.capturedAt || "");
      $("btn-toggle-keyframe").style.display = "inline-flex";
      $("pill-keyframe").style.display = "inline-block";
      $("pill-split").style.display = "inline-block";
    } else {
      $("btn-toggle-keyframe").style.display = "none";
      $("pill-keyframe").style.display = "none";
      $("pill-split").style.display = "none";
    }

    showCanvasOverlay = canvasFrames.length > 0;
    lastCanvasFrameId = null;
    if (canvasFrames.length > 0) {
      btnCanvasOverlay.classList.remove("hidden");
      btnCanvasOverlay.classList.add("btn-active");
      btnCanvasOverlay.textContent = "📈 画布叠层 (" + canvasFrames.length + ")";
    } else {
      btnCanvasOverlay.classList.add("hidden");
    }

    // Build unified timeline
    allItems = buildUnifiedTimeline(snapshot, steps, startTs);
    noisyCount = allItems.filter((i) => i.isNoise).length;
    wsChannels = Array.from(
      new Set(allItems.filter((i) => i.track === "ws" && i.wsChannel).map((i) => i.wsChannel))
    );

    const cHttp = allItems.filter((i) => i.track === "http").length;
    const cWs = allItems.filter((i) => i.track === "ws").length;
    const cCon = allItems.filter((i) => i.track === "console").length;
    const cSteps = steps.length;
    const hasFailStep = steps.some((s) => s.status === "fail");
    const hasWarnStep = steps.some((s) => s.status === "warn");

    $("tab-all").textContent = "全部 (" + allItems.length + ")";
    const tabSteps = $("tab-steps");
    tabSteps.innerHTML =
      (cSteps > 0
        ? '<span class="tab-dot ' + (hasFailStep ? "tab-dot-fail" : hasWarnStep ? "tab-dot-warn" : "tab-dot-ok") + '"></span>'
        : "") +
      "📑 步骤 (" + cSteps + ")";
    $("tab-ws").textContent = "WS (" + cWs + ")";
    $("tab-http").textContent = "HTTP (" + cHttp + ")";
    $("tab-console").textContent = "Err (" + cCon + ")";

    if (noisyCount > 0) {
      btnNoise.textContent = "🔇 折叠行情 (" + noisyCount + ")";
      btnNoise.style.display = "inline-flex";
    } else {
      btnNoise.style.display = "none";
    }

    // Timeline ticks + clickable step diamond markers
    const ticksLayer = $("ticks-layer");
    ticksLayer.innerHTML = "";
    for (const item of allItems) {
      const pct = Math.max(0, Math.min(100, (item.relMs / totalTime) * 100));
      if (item.track === "steps") {
        const marker = document.createElement("button");
        marker.type = "button";
        marker.className = "step-marker step-" + (item.stepStatus || "info");
        marker.style.left = pct.toFixed(2) + "%";
        marker.title = item.badge + " " + item.summary + " (" + formatRelSec(item.relMs) + ")";
        marker.addEventListener("click", (e) => {
          e.stopPropagation();
          const targetMs = Math.max(0, Math.min(totalTime, item.relMs));
          seekTo(targetMs, true, true);
        });
        ticksLayer.appendChild(marker);
        continue;
      }
      const tick = document.createElement("div");
      tick.className = "tick " + (
        item.track === "console"
          ? "tick-console"
          : item.track === "http"
            ? (item.isErr ? "tick-http-err" : "tick-http")
            : "tick-ws"
      );
      tick.style.left = pct.toFixed(2) + "%";
      ticksLayer.appendChild(tick);
    }

    slider.min = "0";
    slider.max = String(Math.round(totalTime));
    slider.value = "0";

    currentMs = 0;
    lastRenderedMs = -1;
    expandedId = null;
    onlyFailedSteps = false;
    activeWsChannel = "";
    setStage("dom");

    renderChips();
    renderEventList();
    seekTo(0, false, true);
    fitStage();
  }

  function addAndActivateSession(capsule, label) {
    const snap = capsule.snapshot || {};
    const displayName =
      label ||
      ((snap.ticketId || "session") + " · " + ((snap.page && snap.page.pathname) || "/"));
    sessions.push({ label: displayName, capsule });
    const select = $("session-select");
    if (select) {
      select.innerHTML = "";
      sessions.forEach((s, idx) => {
        const opt = document.createElement("option");
        opt.value = String(idx);
        opt.textContent = (idx + 1) + ". " + s.label;
        select.appendChild(opt);
      });
      select.value = String(sessions.length - 1);
      select.classList.remove("hidden");
    }
    activeSessionIdx = sessions.length - 1;
    mountCapsule(capsule);
  }

  async function handleFileList(fileList) {
    if (!fileList || fileList.length === 0) return;
    let loaded = 0;
    for (const file of Array.from(fileList)) {
      try {
        const cap = await parseCapsuleFile(file);
        addAndActivateSession(cap, file.name);
        loaded += 1;
      } catch (err) {
        showToast("解析失败 " + file.name + ": " + String(err));
      }
    }
    if (loaded > 0) {
      showToast("✅ 已导入 " + loaded + " 段录屏数据");
    }
  }

  // Bind global controls once
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(fitStage).observe(viewport);
  }
  window.addEventListener("resize", fitStage);

  $("btn-play").addEventListener("click", togglePlay);

  slider.addEventListener("input", () => {
    const target = Number(slider.value);
    updateTimeReadout(target);
    cancelAnimationFrame(scrubRaf);
    scrubRaf = requestAnimationFrame(() => seekTo(target, true, false));
  });
  slider.addEventListener("change", () => {
    seekTo(Number(slider.value), true, true);
  });

  document.querySelectorAll("[data-speed]").forEach((btn) => {
    btn.addEventListener("click", () => {
      speed = Number(btn.getAttribute("data-speed")) || 1;
      document.querySelectorAll("[data-speed]").forEach((b) => b.classList.remove("btn-active"));
      btn.classList.add("btn-active");
      if (replayer) replayer.setConfig({ speed });
    });
  });

  document.querySelectorAll("[data-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const delta = Number(btn.getAttribute("data-step")) || 0;
      seekTo(currentMs + delta, true, true);
    });
  });

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeTab = tab.getAttribute("data-tab") || "all";
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      renderChips();
      renderEventList();
    });
  });

  btnNoise.addEventListener("click", () => {
    hideWsNoise = !hideWsNoise;
    btnNoise.classList.toggle("btn-active", hideWsNoise);
    btnNoise.textContent = hideWsNoise
      ? "🔊 已折叠行情 (" + noisyCount + ")"
      : "🔇 折叠行情 (" + noisyCount + ")";
    renderEventList();
  });

  btnCanvasOverlay.addEventListener("click", () => {
    showCanvasOverlay = !showCanvasOverlay;
    btnCanvasOverlay.classList.toggle("btn-active", showCanvasOverlay);
    updateCanvasOverlay(currentMs);
  });

  $("search-input").addEventListener("input", (e) => {
    searchQuery = e.target.value || "";
    renderEventList();
  });

  $("btn-copy-jira").addEventListener("click", () => {
    if (!reportMarkdown) {
      showToast("当前未加载录屏数据");
      return;
    }
    void copyText(reportMarkdown, "✅ 已复制 Jira 复现单 Markdown", $("btn-copy-jira"));
  });

  $("btn-toggle-keyframe").addEventListener("click", () => {
    setStage(activeStage === "dom" ? "keyframe" : "dom");
  });
  $("pill-dom").addEventListener("click", () => setStage("dom"));
  $("pill-keyframe").addEventListener("click", () => setStage("keyframe"));
  $("pill-split").addEventListener("click", () => setStage("split"));

  $("btn-inspect").addEventListener("click", () => {
    inspectMode = !inspectMode;
    $("btn-inspect").classList.toggle("btn-active", inspectMode);
    mount.classList.toggle("allow-inspect", inspectMode);
    viewport.classList.toggle("inspect-scroll", inspectMode);
    $("inspect-tip").classList.toggle("visible", inspectMode);
    if (activeStage === "keyframe") setStage("dom");
    fitStage();
  });

  $("btn-scope").addEventListener("click", () => {
    $("scope-banner").classList.toggle("open");
  });
  $("btn-close-scope").addEventListener("click", () => {
    $("scope-banner").classList.remove("open");
  });

  // Viewer file picker + drag & drop bindings
  const fileInput = $("viewer-file-input");
  const btnOpenData = $("btn-open-data");
  const btnDropChoose = $("btn-drop-choose");
  const sessionSelect = $("session-select");
  const dropCard = $("drop-card");

  if (btnOpenData && fileInput) {
    btnOpenData.addEventListener("click", () => fileInput.click());
  }
  if (btnDropChoose && fileInput) {
    btnDropChoose.addEventListener("click", () => fileInput.click());
  }
  if (fileInput) {
    fileInput.addEventListener("change", () => {
      void handleFileList(fileInput.files);
      fileInput.value = "";
    });
  }
  if (sessionSelect) {
    sessionSelect.addEventListener("change", () => {
      const idx = Number(sessionSelect.value);
      if (idx >= 0 && idx < sessions.length) {
        activeSessionIdx = idx;
        mountCapsule(sessions[idx].capsule);
      }
    });
  }
  if (dropCard) {
    document.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropCard.classList.add("dragover");
    });
    document.addEventListener("dragleave", () => {
      dropCard.classList.remove("dragover");
    });
    document.addEventListener("drop", (e) => {
      e.preventDefault();
      dropCard.classList.remove("dragover");
      if (e.dataTransfer && e.dataTransfer.files) {
        void handleFileList(e.dataTransfer.files);
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return;
    if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    } else if (e.code === "ArrowLeft") {
      e.preventDefault();
      seekTo(currentMs - (e.shiftKey ? 1000 : 300), true, true);
    } else if (e.code === "ArrowRight") {
      e.preventDefault();
      seekTo(currentMs + (e.shiftKey ? 1000 : 300), true, true);
    } else if (e.key === "k" || e.key === "K") {
      e.preventDefault();
      setStage(activeStage === "dom" ? "keyframe" : "dom");
    }
  });

  window.__REPRO_REEL_PLAYER__ = {
    seek: (ms) => seekTo(ms, true, true),
    play: () => { if (!isPlaying) togglePlay(); },
    pause: () => { if (isPlaying) togglePlay(); },
    setStage,
    toggleKeyframe: () => setStage(activeStage === "dom" ? "keyframe" : "dom"),
    toggleNoiseFilter: () => btnNoise.click(),
    toggleCanvasOverlay: () => btnCanvasOverlay.click(),
    loadCapsule: (capsule, label) => addAndActivateSession(capsule, label),
    getState: () => ({
      currentMs,
      totalTime,
      isPlaying,
      speed,
      activeStage,
      hideWsNoise,
      showCanvasOverlay,
      canvasFrameCount: canvasFrames.length,
      activeCanvasFrameId: lastCanvasFrameId,
      stepCount: steps.length,
      sessionCount: sessions.length,
      activeSessionIdx,
      visibleItemCount: visibleItems.length,
      domEventCount: events.length,
      timelineItemCount: allItems.length,
      highlightedId: lastHighlightedId
    })
  };

  loadEmbeddedCapsule()
    .then((capsule) => {
      if (capsule) {
        mountCapsule(capsule);
      }
    })
    .catch((err) => {
      mount.innerHTML = '<div class="empty-stage">时光机初始化失败：' + String(err) + "</div>";
    });
})();
`;

export function renderReplayPlayerHtml(input: PlayerTemplateInput): string {
  const mode = input.mode ?? "embedded";
  const isViewer = mode === "viewer";
  const safeTitle = escapeHtml(input.title);
  const safeReplayerJs = escapeInlineScript(input.replayerJs);
  const safePlayerJs = escapeInlineScript(PLAYER_RUNTIME_JS);
  const safePayload = input.payloadData.replace(/<\/script/gi, "<\\/script");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${safeTitle}</title>
<style>${input.replayerCss}
${PLAYER_CSS}</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="topbar-left">
      <span class="brand"><span class="brand-dot"></span>ReproReel v1.0 · ${isViewer ? "共享播放器" : "时光机"}</span>
      <select id="session-select" class="session-select hidden" aria-label="切换录屏片段"></select>
      <span id="ticket-badge" class="badge badge-ticket">general</span>
      <span id="window-badge" class="badge">0.0s</span>
      <span id="route-text" class="route-text">-</span>
      <span id="meta-counts" class="meta-counts">-</span>
    </div>
    <div class="topbar-right">
      <input id="viewer-file-input" type="file" accept=".gz,.repro,.json" multiple class="hidden" />
      <button id="btn-open-data" class="btn${isViewer ? " btn-primary" : ""}" type="button">📂 导入 .repro.gz</button>
      <button id="btn-copy-jira" class="btn btn-primary" type="button">📋 复制 Jira 复现单</button>
      <button id="btn-toggle-keyframe" class="btn" type="button">🖼 对比关键帧</button>
      <button id="btn-scope" class="btn" type="button">ℹ️ 范围声明</button>
    </div>
  </header>

  <div id="scope-banner" class="scope-banner">
    <span id="scope-text"></span>
    <button id="btn-close-scope" class="btn" type="button">收起</button>
  </div>

  <main class="workspace">
    ${
      isViewer
        ? `<div id="viewer-dropzone" class="viewer-dropzone">
      <div id="drop-card" class="drop-card">
        <div class="drop-icon">🎬</div>
        <div class="drop-title">ReproReel v1.0 共享离线时光机播放器</div>
        <div class="drop-sub">
          拖拽 1 个或多个 <code>.repro.gz</code>（纯数据录屏）或 <code>.json</code> 文件到此处，<br/>
          即可 100% 离线回放 DOM + 画布/图表叠层 + 步骤书签 + HTTP / WS / Console 事件流。<br/>
          长回归 / 百步测试无需重复打包播放器外壳，单段数据仅 ~150–300 KB。
        </div>
        <button id="btn-drop-choose" class="btn btn-primary" type="button">📂 选择 .repro.gz 文件（支持多选）</button>
      </div>
    </div>`
        : ""
    }

    <section class="pane-left">
      <div class="stage-bar">
        <div class="pill-group">
          <button id="pill-dom" class="pill active" type="button">🎬 DOM 实时回放</button>
          <button id="pill-keyframe" class="pill" type="button">🖼 真实关键帧</button>
          <button id="pill-split" class="pill" type="button">🪟 上下并排</button>
        </div>
        <div class="stage-tools">
          <button id="btn-toggle-canvas-overlay" class="btn hidden" type="button" title="显示/隐藏 画布/图表叠层帧">📈 画布叠层</button>
          <span id="scale-readout">缩放 100%</span>
          <button id="btn-inspect" class="btn" type="button">🔍 1:1 / 审查 DOM</button>
        </div>
      </div>

      <div id="stage-body" class="stage-body">
        <div id="stage-viewport" class="stage-viewport">
          <div id="replayer-mount" class="replayer-mount"></div>
          <div id="inspect-tip" class="inspect-tip">已开启 1:1 审查模式：右键点击回放画面 →「检查 (Inspect)」可直接审查真实 DOM</div>
        </div>

        <div id="keyframe-stage" class="keyframe-stage">
          <img id="keyframe-img" alt="真实视口关键帧截图" />
          <div id="keyframe-caption" class="keyframe-caption"></div>
        </div>
      </div>
    </section>

    <section class="pane-right">
      <div class="stream-header">
        <div class="tabs">
          <button id="tab-all" class="tab active" data-tab="all" type="button">全部</button>
          <button id="tab-steps" class="tab" data-tab="steps" type="button">📑 步骤 (0)</button>
          <button id="tab-ws" class="tab" data-tab="ws" type="button">WS</button>
          <button id="tab-http" class="tab" data-tab="http" type="button">HTTP</button>
          <button id="tab-console" class="tab" data-tab="console" type="button">Err</button>
        </div>
        <div class="search-row">
          <input id="search-input" class="search-input" type="search" placeholder="搜索步骤 / URL / WS payload / 报错关键词..." />
          <button id="btn-toggle-noise" class="btn btn-noise" type="button" title="折叠高频 order.book / tickers / kline 行情推送">🔇 折叠行情</button>
        </div>
        <div id="ws-chip-bar" class="chip-bar"></div>
      </div>
      <div id="event-list" class="event-list"></div>
    </section>
  </main>

  <footer class="controls">
    <div class="timeline-wrap">
      <div id="ticks-layer" class="ticks-layer"></div>
      <input id="timeline-slider" class="slider" type="range" min="0" max="1000" value="0" step="10" aria-label="回放时间轴" />
    </div>
    <div class="controls-row">
      <div class="ctrl-group">
        <button id="btn-play" class="btn btn-primary" type="button">▶ 播放</button>
        <button class="btn btn-step" data-step="-1000" type="button">-1s</button>
        <button class="btn btn-step" data-step="-300" type="button">-0.3s</button>
        <button class="btn btn-step" data-step="300" type="button">+0.3s</button>
        <button class="btn btn-step" data-step="1000" type="button">+1s</button>
      </div>
      <div class="time-readout">
        <span id="time-current">00:00.000 / 00:00.000</span>
        <span id="time-rel-end" class="time-rel-end">距末尾 0.000s</span>
        <span class="hotkey-hint">Space 播放 · ←/→ ±0.3s · K 对比关键帧</span>
      </div>
      <div class="ctrl-group">
        <div class="legend">
          <span class="legend-item"><span class="legend-diamond" style="background:var(--ok)"></span>步骤</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--accent)"></span>HTTP</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--ws)"></span>WS</span>
          <span class="legend-item"><span class="legend-dot" style="background:var(--err)"></span>Error</span>
        </div>
        <button class="btn btn-step" data-speed="0.5" type="button">0.5x</button>
        <button class="btn btn-step btn-active" data-speed="1" type="button">1x</button>
        <button class="btn btn-step" data-speed="2" type="button">2x</button>
      </div>
    </div>
  </footer>
</div>

<div id="toast" class="toast" role="status"></div>

${
  isViewer
    ? ""
    : `<script id="repro-capsule-data" type="application/octet-stream" data-encoding="${input.payloadEncoding}">${safePayload}</script>`
}
<script>${safeReplayerJs}</script>
<script>${safePlayerJs}</script>
</body>
</html>`;
}
