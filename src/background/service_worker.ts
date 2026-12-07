import { buildEvidenceBundle } from "../capture/packager";
import {
  buildArchiveFilename,
  cropCanvasRegionJpeg,
  renderKeyframeJpegDataUrl,
  renderWatermarkedScreenshot
} from "../capture/screenshot";
import { uint8ToBase64 } from "../capture/zip";
import {
  buildReplayCapsuleHtml,
  buildReplayDataGzip
} from "../player/capsule_builder";
import { redactEvidenceSnapshot } from "../redact/whitelist";
import {
  isUrlAllowed,
  isValidChromeMatchPattern,
  patternForUrl
} from "../shared/domain_matcher";
import {
  incrementStat,
  loadConfig,
  loadStats,
  saveConfig
} from "../shared/storage";
import {
  EXTENSION_VERSION,
  type BridgeCounts,
  type EvidenceSnapshot,
  type ExtensionConfig,
  type RuntimeMessage
} from "../shared/types";

const BRIDGE_SCRIPT_ID = "repro-reel-bridge";
const MAIN_HOOK_SCRIPT_ID = "repro-reel-main";

const FALLBACK_SCOPE_NOTE =
  "捕获范围声明：当前页面尚未注入监听脚本（请点击“为当前域名启用并刷新”后再复现），本次打包仅包含当前视口水印截图与页面基础信息；不含跨域 认证/支付 iframe 及启用前已建立的 WebSocket 连接。";

/**
 * Registers (or re-registers) document_start MAIN + ISOLATED content scripts
 * strictly for allowlisted match patterns. Non-allowlisted sites get zero injection.
 */
async function syncDynamicContentScripts(patterns: string[]): Promise<void> {
  const validPatterns = Array.from(new Set(patterns.filter(isValidChromeMatchPattern)));

  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [BRIDGE_SCRIPT_ID, MAIN_HOOK_SCRIPT_ID]
    });
    if (existing.length > 0) {
      await chrome.scripting.unregisterContentScripts({
        ids: existing.map((s) => s.id)
      });
    }
  } catch {
    // Ignore if none registered yet
  }

  if (validPatterns.length === 0) {
    return;
  }

  await chrome.scripting.registerContentScripts([
    {
      id: BRIDGE_SCRIPT_ID,
      js: ["bridge.js"],
      matches: validPatterns,
      runAt: "document_start",
      world: "ISOLATED",
      persistAcrossSessions: true
    },
    {
      id: MAIN_HOOK_SCRIPT_ID,
      js: ["main_hook.js"],
      matches: validPatterns,
      runAt: "document_start",
      world: "MAIN",
      persistAcrossSessions: true
    }
  ]);
}

async function getActiveTab(tabId?: number): Promise<chrome.tabs.Tab | null> {
  if (typeof tabId === "number") {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      return null;
    }
  }
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const primary = tabs[0] ?? null;
  if (primary && primary.url && !primary.url.startsWith("chrome-extension://")) {
    return primary;
  }
  const allTabs = await chrome.tabs.query({});
  const webTab = allTabs.find((t) => t.url && /^https?:\/\//i.test(t.url));
  return webTab ?? primary;
}

async function pingBridge(tabId: number): Promise<BridgeCounts> {
  try {
    const resp = (await chrome.tabs.sendMessage(tabId, {
      type: "REPRO_PING"
    } satisfies RuntimeMessage)) as BridgeCounts | undefined;
    if (resp && resp.active) {
      return resp;
    }
  } catch {
    // Content script not injected on this tab
  }
  return { active: false, http: 0, ws: 0, console: 0 };
}

async function pullEvidenceFromBridge(
  tab: chrome.tabs.Tab,
  ticketId: string,
  includeRrweb = false
): Promise<EvidenceSnapshot> {
  const now = Date.now();
  if (typeof tab.id === "number") {
    try {
      const snap = (await chrome.tabs.sendMessage(tab.id, {
        type: "REPRO_GET_EVIDENCE",
        includeRrweb
      } satisfies RuntimeMessage)) as EvidenceSnapshot | undefined;
      if (snap && snap.page) {
        const snapTs =
          typeof snap.capturedAtMs === "number" &&
          Number.isFinite(snap.capturedAtMs) &&
          snap.capturedAtMs > 0
            ? snap.capturedAtMs
            : now;
        return {
          ...snap,
          ticketId: ticketId || "general",
          capturedAt: snap.capturedAt || new Date(snapTs).toISOString(),
          capturedAtMs: snapTs
        };
      }
    } catch {
      // Fall through to minimal snapshot
    }
  }

  const parsedUrl = safeParseUrl(tab.url || "");
  return {
    version: EXTENSION_VERSION,
    capturedAt: new Date(now).toISOString(),
    capturedAtMs: now,
    ticketId: ticketId || "general",
    page: {
      url: tab.url || "",
      origin: parsedUrl?.origin || "",
      hostname: parsedUrl?.hostname || "unknown",
      pathname: parsedUrl?.pathname || "/",
      title: tab.title || "",
      userAgent: navigator.userAgent,
      viewport: {
        width: tab.width || 0,
        height: tab.height || 0,
        devicePixelRatio: 1
      }
    },
    http: [],
    ws: [],
    console: [],
    captureScopeNote: FALLBACK_SCOPE_NOTE
  };
}

function safeParseUrl(urlStr: string): URL | null {
  try {
    return new URL(urlStr);
  } catch {
    return null;
  }
}

async function downloadDataUrl(dataUrl: string, filename: string): Promise<number> {
  return chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false,
    conflictAction: "uniquify"
  });
}

async function copyTextAndNotifyInTab(
  tabId: number,
  text: string,
  toastMessage: string
): Promise<boolean> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: async (clipText: string, toast: string) => {
        let copied = false;
        try {
          await navigator.clipboard.writeText(clipText);
          copied = true;
        } catch {
          try {
            const ta = document.createElement("textarea");
            ta.value = clipText;
            ta.style.position = "fixed";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand("copy");
            ta.remove();
          } catch {
            copied = false;
          }
        }

        // Brief non-intrusive toast in bottom-right corner
        try {
          const existing = document.getElementById("__repro_reel_toast__");
          if (existing) existing.remove();
          const div = document.createElement("div");
          div.id = "__repro_reel_toast__";
          div.textContent = copied ? toast : `${toast}（剪贴板写入失败，请从弹窗复制）`;
          Object.assign(div.style, {
            position: "fixed",
            right: "18px",
            bottom: "18px",
            zIndex: "2147483647",
            background: "#0f172a",
            color: "#f8fafc",
            border: "1px solid #38bdf8",
            borderRadius: "8px",
            padding: "10px 14px",
            fontSize: "13px",
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif',
            boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
            pointerEvents: "none"
          });
          document.body.appendChild(div);
          setTimeout(() => div.remove(), 3200);
        } catch {
          // ignore toast error
        }
        return copied;
      },
      args: [text, toastMessage]
    });
    return Boolean(results[0]?.result);
  } catch {
    return false;
  }
}

async function captureScreenshotForTab(tab: chrome.tabs.Tab, ticketId: string) {
  if (!tab.windowId || !tab.url) {
    throw new Error("当前标签页不支持截图");
  }
  const now = new Date();
  const parsed = safeParseUrl(tab.url);
  const rawDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
    format: "png"
  });
  const watermarked = await renderWatermarkedScreenshot(rawDataUrl, {
    timestamp: now,
    hostname: parsed?.hostname || "unknown",
    pathname: parsed?.pathname || "/",
    ticketId
  });
  const filename = buildArchiveFilename("screenshot", {
    timestamp: now,
    ticketId,
    pathname: parsed?.pathname || "/"
  });
  await downloadDataUrl(watermarked.dataUrl, filename);
  await saveConfig({ lastTicketId: ticketId });
  const stats = await incrementStat("screenshot");
  return {
    ok: true,
    filename,
    width: watermarked.width,
    height: watermarked.height,
    stats
  };
}

async function captureReplayForTab(
  tab: chrome.tabs.Tab,
  ticketId: string,
  opts: { copyInPage?: boolean; title?: string; maskWallet?: boolean } = {}
) {
  if (!tab.windowId || !tab.url) {
    throw new Error("当前标签页不支持导出时光机 HTML");
  }
  const config = await loadConfig();
  const now = new Date();
  const parsed = safeParseUrl(tab.url);

  const [rawDataUrl, rawSnapshot] = await Promise.all([
    chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }),
    pullEvidenceFromBridge(tab, ticketId, true)
  ]);

  const keyframeDataUrl = await renderKeyframeJpegDataUrl(rawDataUrl, 0.82, 1440);
  const maskWalletAddress =
    typeof opts.maskWallet === "boolean" ? opts.maskWallet : config.maskWalletAddress;

  const capsule = await buildReplayCapsuleHtml(
    rawSnapshot,
    rawSnapshot.rrwebEvents ?? [],
    {
      maskWalletAddress,
      title: opts.title,
      keyframeDataUrl
    }
  );

  const filename = buildArchiveFilename("replay", {
    timestamp: now,
    ticketId,
    pathname: parsed?.pathname || "/"
  });

  const htmlBytes = new TextEncoder().encode(capsule.html);
  const htmlDataUrl = `data:text/html;charset=utf-8;base64,${uint8ToBase64(htmlBytes)}`;

  await downloadDataUrl(htmlDataUrl, filename);
  await saveConfig({ lastTicketId: ticketId });
  const stats = await incrementStat("replay");

  let copiedInPage = false;
  if (opts.copyInPage && typeof tab.id === "number") {
    copiedInPage = await copyTextAndNotifyInTab(
      tab.id,
      capsule.reportMarkdown,
      `🎬 已导出时光机 ${filename.split("/").pop()} 并复制 Jira 复现单`
    );
  }

  return {
    ok: true,
    filename,
    sizeBytes: capsule.sizeBytes,
    compressed: capsule.compressed,
    reportMarkdown: capsule.reportMarkdown,
    copiedInPage,
    stats,
    counts: {
      http: capsule.redactedSnapshot.http.length,
      ws: capsule.redactedSnapshot.ws.length,
      console: capsule.redactedSnapshot.console.length,
      dom: capsule.domEventCount,
      steps: capsule.stepCount,
      canvasFrames: capsule.canvasFrameCount
    }
  };
}

async function captureDataForTab(
  tab: chrome.tabs.Tab,
  ticketId: string,
  opts: { title?: string; maskWallet?: boolean } = {}
) {
  if (!tab.windowId || !tab.url) {
    throw new Error("当前标签页不支持导出纯数据 .repro.gz");
  }
  const config = await loadConfig();
  const now = new Date();
  const parsed = safeParseUrl(tab.url);

  const [rawDataUrl, rawSnapshot] = await Promise.all([
    chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }),
    pullEvidenceFromBridge(tab, ticketId, true)
  ]);

  const keyframeDataUrl = await renderKeyframeJpegDataUrl(rawDataUrl, 0.78, 1280);
  const maskWalletAddress =
    typeof opts.maskWallet === "boolean" ? opts.maskWallet : config.maskWalletAddress;

  const dataRes = await buildReplayDataGzip(
    rawSnapshot,
    rawSnapshot.rrwebEvents ?? [],
    {
      maskWalletAddress,
      title: opts.title,
      keyframeDataUrl
    }
  );

  const filename = buildArchiveFilename("data", {
    timestamp: now,
    ticketId,
    pathname: parsed?.pathname || "/"
  });

  const dataUrl = `data:application/gzip;base64,${uint8ToBase64(dataRes.gzipBytes)}`;
  await downloadDataUrl(dataUrl, filename);
  await saveConfig({ lastTicketId: ticketId });
  const stats = await incrementStat("replay");

  return {
    ok: true,
    filename,
    sizeBytes: dataRes.gzipBytes.byteLength,
    compressed: dataRes.compressed,
    reportMarkdown: dataRes.reportMarkdown,
    stats,
    counts: {
      http: dataRes.redactedSnapshot.http.length,
      ws: dataRes.redactedSnapshot.ws.length,
      console: dataRes.redactedSnapshot.console.length,
      dom: dataRes.domEventCount,
      steps: dataRes.stepCount,
      canvasFrames: dataRes.canvasFrameCount
    }
  };
}

async function exportReplayHtmlForTab(
  tab: chrome.tabs.Tab,
  ticketId: string,
  opts: { title?: string; screenshotDataUrl?: string; maskWallet?: boolean } = {}
) {
  const config = await loadConfig();
  const rawSnapshot = await pullEvidenceFromBridge(tab, ticketId, true);

  let keyframeDataUrl = opts.screenshotDataUrl;
  if (!keyframeDataUrl && tab.windowId) {
    try {
      const rawDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: "png"
      });
      keyframeDataUrl = await renderKeyframeJpegDataUrl(rawDataUrl, 0.82, 1440);
    } catch {
      // Optional keyframe
    }
  }

  const maskWalletAddress =
    typeof opts.maskWallet === "boolean" ? opts.maskWallet : config.maskWalletAddress;

  const capsule = await buildReplayCapsuleHtml(
    rawSnapshot,
    rawSnapshot.rrwebEvents ?? [],
    {
      maskWalletAddress,
      title: opts.title,
      keyframeDataUrl
    }
  );

  return {
    ok: true,
    html: capsule.html,
    sizeBytes: capsule.sizeBytes
  };
}

async function captureBundleForTab(
  tab: chrome.tabs.Tab,
  ticketId: string,
  opts: { copyInPage?: boolean; title?: string; maskWallet?: boolean } = {}
) {
  if (!tab.windowId || !tab.url) {
    throw new Error("当前标签页不支持留证打包");
  }
  const config = await loadConfig();
  const now = new Date();
  const parsed = safeParseUrl(tab.url);

  const [rawDataUrl, rawSnapshot] = await Promise.all([
    chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }),
    pullEvidenceFromBridge(tab, ticketId, true)
  ]);

  const [watermarked, keyframeDataUrl] = await Promise.all([
    renderWatermarkedScreenshot(rawDataUrl, {
      timestamp: now,
      hostname: parsed?.hostname || rawSnapshot.page.hostname || "unknown",
      pathname: parsed?.pathname || rawSnapshot.page.pathname || "/",
      ticketId
    }),
    renderKeyframeJpegDataUrl(rawDataUrl, 0.82, 1440)
  ]);

  const maskWalletAddress =
    typeof opts.maskWallet === "boolean" ? opts.maskWallet : config.maskWalletAddress;

  const capsule = await buildReplayCapsuleHtml(
    rawSnapshot,
    rawSnapshot.rrwebEvents ?? [],
    {
      maskWalletAddress,
      title: opts.title,
      keyframeDataUrl
    }
  );

  const bundle = buildEvidenceBundle(rawSnapshot, watermarked.pngBytes, {
    maskWalletAddress,
    title: opts.title,
    replayHtml: capsule.html
  });

  const filename = buildArchiveFilename("bundle", {
    timestamp: now,
    ticketId,
    pathname: parsed?.pathname || "/"
  });

  await downloadDataUrl(bundle.zipDataUrl, filename);
  await saveConfig({ lastTicketId: ticketId });
  const stats = await incrementStat("bundle");

  let copiedInPage = false;
  if (opts.copyInPage && typeof tab.id === "number") {
    copiedInPage = await copyTextAndNotifyInTab(
      tab.id,
      bundle.reportMarkdown,
      `✅ ReproReel 已打包 ${filename.split("/").pop()}（含 replay.html）并复制 Jira 复现单`
    );
  }

  return {
    ok: true,
    filename,
    width: watermarked.width,
    height: watermarked.height,
    sizeBytes: bundle.zipBytes.byteLength,
    reportMarkdown: bundle.reportMarkdown,
    copiedInPage,
    stats,
    counts: {
      http: bundle.redactedSnapshot.http.length,
      ws: bundle.redactedSnapshot.ws.length,
      console: bundle.redactedSnapshot.console.length,
      dom: capsule.domEventCount
    }
  };
}

// Lifecycle hooks
chrome.runtime.onInstalled.addListener(() => {
  void loadConfig().then((cfg) => syncDynamicContentScripts(cfg.allowedPatterns));
});

chrome.runtime.onStartup.addListener(() => {
  void loadConfig().then((cfg) => syncDynamicContentScripts(cfg.allowedPatterns));
});

// Keyboard shortcut Alt+Shift+E
chrome.commands.onCommand.addListener((command) => {
  if (command !== "capture-bundle") return;
  void (async () => {
    try {
      const tab = await getActiveTab();
      if (!tab) return;
      const cfg = await loadConfig();
      await captureBundleForTab(tab, cfg.lastTicketId || "general", {
        copyInPage: true
      });
    } catch (err) {
      console.error("[ReproReel] shortcut capture failed:", err);
    }
  })();
});

// Runtime message bridge for Popup UI & in-page triggerCapture() / exportReplayHtml()
chrome.runtime.onMessage.addListener(
  (
    msg: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void
  ) => {
    if (!msg || typeof msg !== "object") return false;

    void (async () => {
      try {
        if (msg.type === "REPRO_BG_GET_STATUS") {
          const [tab, config, stats] = await Promise.all([
            getActiveTab(msg.tabId ?? sender.tab?.id),
            loadConfig(),
            loadStats()
          ]);
          const url = tab?.url || "";
          const allowed = Boolean(url && isUrlAllowed(url, config.allowedPatterns));
          const counts: BridgeCounts =
            tab?.id !== undefined
              ? await pingBridge(tab.id)
              : { active: false, http: 0, ws: 0, console: 0 };

          let preview: {
            http: EvidenceSnapshot["http"];
            ws: EvidenceSnapshot["ws"];
            console: EvidenceSnapshot["console"];
          } = { http: [], ws: [], console: [] };

          if (counts.active && tab) {
            const rawSnap = await pullEvidenceFromBridge(tab, config.lastTicketId, false);
            const redacted = redactEvidenceSnapshot(rawSnap, {
              maskWalletAddress: config.maskWalletAddress
            });
            preview = {
              http: redacted.http.slice(-6).reverse(),
              ws: redacted.ws.slice(-6).reverse(),
              console: redacted.console.slice(-6).reverse()
            };
          }

          sendResponse({
            ok: true,
            tab: tab
              ? { id: tab.id, url: tab.url, title: tab.title }
              : null,
            allowed,
            counts,
            config,
            stats,
            preview
          });
          return;
        }

        if (msg.type === "REPRO_BG_CAPTURE_SCREENSHOT") {
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          if (!tab) throw new Error("未找到当前活动标签页");
          const cfg = await loadConfig();
          const ticketId = (msg.ticketId ?? cfg.lastTicketId).trim() || "general";
          const res = await captureScreenshotForTab(tab, ticketId);
          sendResponse(res);
          return;
        }

        if (msg.type === "REPRO_BG_CAPTURE_REPLAY") {
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          if (!tab) throw new Error("未找到当前活动标签页");
          const cfg = await loadConfig();
          const ticketId = (msg.ticketId ?? cfg.lastTicketId).trim() || "general";
          const res = await captureReplayForTab(tab, ticketId, {
            copyInPage: false,
            title: msg.title,
            maskWallet: msg.maskWallet
          });
          sendResponse(res);
          return;
        }

        if (msg.type === "REPRO_BG_EXPORT_REPLAY_HTML") {
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          if (!tab) throw new Error("未找到当前活动标签页");
          const cfg = await loadConfig();
          const ticketId = (msg.ticketId ?? cfg.lastTicketId).trim() || "general";
          const res = await exportReplayHtmlForTab(tab, ticketId, {
            title: msg.title,
            screenshotDataUrl: msg.screenshotDataUrl,
            maskWallet: msg.maskWallet
          });
          sendResponse(res);
          return;
        }

        if (msg.type === "REPRO_BG_CAPTURE_BUNDLE") {
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          if (!tab) throw new Error("未找到当前活动标签页");
          const cfg = await loadConfig();
          const ticketId = (msg.ticketId ?? cfg.lastTicketId).trim() || "general";
          const res = await captureBundleForTab(tab, ticketId, {
            copyInPage: false,
            title: msg.title,
            maskWallet: msg.maskWallet
          });
          sendResponse(res);
          return;
        }

        if (msg.type === "REPRO_BG_CAPTURE_DATA") {
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          if (!tab) throw new Error("未找到当前活动标签页");
          const cfg = await loadConfig();
          const ticketId = (msg.ticketId ?? cfg.lastTicketId).trim() || "general";
          const res = await captureDataForTab(tab, ticketId, {
            title: msg.title,
            maskWallet: msg.maskWallet
          });
          sendResponse(res);
          return;
        }

        if (msg.type === "REPRO_BG_CAPTURE_CANVAS_FRAME") {
          const winId = sender.tab?.windowId;
          if (typeof winId !== "number") {
            sendResponse({ ok: false, error: "No sender windowId" });
            return;
          }
          const rawDataUrl = await chrome.tabs.captureVisibleTab(winId, {
            format: "jpeg",
            quality: 62
          });
          const cropped = await cropCanvasRegionJpeg(rawDataUrl, msg.rect, {
            maxWidth: msg.maxWidth ?? 960,
            quality: msg.quality ?? 0.62
          });
          sendResponse({ ok: true, dataUrl: cropped.dataUrl, bytes: cropped.bytes });
          return;
        }

        if (msg.type === "REPRO_BG_TOGGLE_CANVAS_OVERLAY") {
          const next = await saveConfig({
            canvasOverlayEnabled: msg.enabled,
            ...(typeof msg.intervalMs === "number" ? { canvasOverlayIntervalMs: msg.intervalMs } : {})
          });
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          let kline = undefined;
          if (tab?.id !== undefined) {
            try {
              const r = (await chrome.tabs.sendMessage(tab.id, {
                type: "REPRO_TOGGLE_CANVAS_OVERLAY",
                enabled: msg.enabled,
                intervalMs: msg.intervalMs
              } satisfies RuntimeMessage)) as { ok: boolean; kline?: unknown } | undefined;
              kline = r?.kline;
            } catch {
              // ignore if content script not injected
            }
          }
          sendResponse({ ok: true, config: next, kline });
          return;
        }

        if (msg.type === "REPRO_BG_TOGGLE_RRWEB") {
          const next = await saveConfig({ rrwebEnabled: msg.enabled });
          const tab = await getActiveTab(msg.tabId ?? sender.tab?.id);
          let rrweb = undefined;
          if (tab?.id !== undefined) {
            try {
              const r = (await chrome.tabs.sendMessage(tab.id, {
                type: "REPRO_TOGGLE_RRWEB",
                enabled: msg.enabled
              } satisfies RuntimeMessage)) as { ok: boolean; rrweb?: unknown } | undefined;
              rrweb = r?.rrweb;
            } catch {
              // ignore if content script not injected
            }
          }
          sendResponse({ ok: true, config: next, rrweb });
          return;
        }

        if (msg.type === "REPRO_BG_UPDATE_CONFIG") {
          const next = await saveConfig(msg.config as Partial<ExtensionConfig>);
          if (msg.config.allowedPatterns) {
            await syncDynamicContentScripts(next.allowedPatterns);
          }
          sendResponse({ ok: true, config: next });
          return;
        }

        if (msg.type === "REPRO_BG_ENABLE_CURRENT_HOST") {
          const pat = patternForUrl(msg.url);
          if (!pat) {
            throw new Error("当前页面不支持启用监听（仅支持 http/https 页面）");
          }
          const cfg = await loadConfig();
          const nextPatterns = Array.from(new Set([...cfg.allowedPatterns, pat]));
          const next = await saveConfig({ allowedPatterns: nextPatterns });
          await syncDynamicContentScripts(next.allowedPatterns);
          await chrome.tabs.reload(msg.tabId);
          sendResponse({ ok: true, pattern: pat, config: next });
          return;
        }

        sendResponse({ ok: false, error: "Unknown message type" });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    })();

    return true; // keep message channel open for async sendResponse
  }
);
