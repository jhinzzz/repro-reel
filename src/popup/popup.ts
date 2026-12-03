import { normalizeToMatchPattern } from "../shared/domain_matcher";
import type {
  BridgeCounts,
  ConsoleRecord,
  ExtensionConfig,
  HttpRecord,
  LocalUsageStats,
  RuntimeMessage,
  WsFrameRecord
} from "../shared/types";

interface StatusResponse {
  ok: boolean;
  error?: string;
  tab: { id?: number; url?: string; title?: string } | null;
  allowed: boolean;
  counts: BridgeCounts;
  config: ExtensionConfig;
  stats: LocalUsageStats;
  preview: {
    http: HttpRecord[];
    ws: WsFrameRecord[];
    console: ConsoleRecord[];
  };
}

let currentState: StatusResponse | null = null;
let activePreviewTab: "http" | "ws" | "console" = "http";

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const statusBadge = $<HTMLDivElement>("status-badge");
const rrwebStatusText = $<HTMLSpanElement>("rrweb-status-text");
const toggleRrweb = $<HTMLInputElement>("toggle-rrweb");
const canvasStatusText = $<HTMLSpanElement>("canvas-status-text");
const toggleCanvas = $<HTMLInputElement>("toggle-canvas");
const btnExportData = $<HTMLButtonElement>("btn-export-data");
const enableBanner = $<HTMLElement>("enable-banner");
const enableTitle = $<HTMLDivElement>("enable-title");
const enableHost = $<HTMLDivElement>("enable-host");
const btnEnableHost = $<HTMLButtonElement>("btn-enable-host");
const ticketInput = $<HTMLInputElement>("ticket-input");
const btnReplay = $<HTMLButtonElement>("btn-replay");
const btnScreenshot = $<HTMLButtonElement>("btn-screenshot");
const btnBundle = $<HTMLButtonElement>("btn-bundle");
const feedbackBox = $<HTMLDivElement>("feedback");
const previewSummaryCounts = $<HTMLSpanElement>("preview-summary-counts");
const previewList = $<HTMLDivElement>("preview-list");
const btnClearBuf = $<HTMLButtonElement>("btn-clear-buf");
const toggleWalletMask = $<HTMLInputElement>("toggle-wallet-mask");
const inputPattern = $<HTMLInputElement>("input-pattern");
const btnAddPattern = $<HTMLButtonElement>("btn-add-pattern");
const patternError = $<HTMLDivElement>("pattern-error");
const patternList = $<HTMLUListElement>("pattern-list");
const statsText = $<HTMLSpanElement>("stats-text");

function sendBg<T>(msg: RuntimeMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg);
}

function showFeedback(message: string, kind: "ok" | "err"): void {
  feedbackBox.textContent = message;
  feedbackBox.className = `feedback ${kind}`;
}

function hideFeedback(): void {
  feedbackBox.className = "feedback hidden";
}

function renderStats(stats: LocalUsageStats): void {
  statsText.textContent = `本周: 时光机 ${stats.weeklyReplays ?? 0} · 截图 ${stats.weeklyScreenshots} · 打包 ${stats.weeklyBundles} ｜ 累计: ${(stats.totalReplays ?? 0) + stats.totalScreenshots + stats.totalBundles}`;
}

function renderPatterns(patterns: string[]): void {
  patternList.innerHTML = "";
  for (const pat of patterns) {
    const li = document.createElement("li");
    li.className = "pattern-item";

    const span = document.createElement("span");
    span.textContent = pat;

    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-del-pat";
    del.textContent = "×";
    del.title = "移除白名单";
    del.addEventListener("click", () => {
      void removePattern(pat);
    });

    li.append(span, del);
    patternList.appendChild(li);
  }
}

function renderPreview(): void {
  previewList.innerHTML = "";
  if (!currentState) return;
  const { http, ws, console: cons } = currentState.preview;
  const total =
    currentState.counts.http + currentState.counts.ws + currentState.counts.console;
  previewSummaryCounts.textContent = `${total} 条`;

  if (activePreviewTab === "http") {
    if (http.length === 0) {
      previewList.innerHTML = `<div class="empty-tip">暂无 HTTP 捕获记录</div>`;
      return;
    }
    for (const r of http) {
      const row = document.createElement("div");
      row.className = "preview-item";
      const isErr = Boolean(r.error || r.status === 0 || r.status >= 400);
      const tag = document.createElement("span");
      tag.className = `preview-tag ${isErr ? "tag-err" : "tag-ok"}`;
      tag.textContent = r.error ? "ERR" : String(r.status);

      const txt = document.createElement("span");
      txt.className = "preview-text";
      txt.textContent = `${r.method} ${r.url} (${r.durationMs}ms)`;
      txt.title = r.url;

      row.append(tag, txt);
      previewList.appendChild(row);
    }
    return;
  }

  if (activePreviewTab === "ws") {
    if (ws.length === 0) {
      previewList.innerHTML = `<div class="empty-tip">暂无 WebSocket 帧记录</div>`;
      return;
    }
    for (const f of ws) {
      const row = document.createElement("div");
      row.className = "preview-item";
      const tag = document.createElement("span");
      tag.className = `preview-tag ${f.kind === "error" ? "tag-err" : "tag-ws"}`;
      tag.textContent = f.kind.toUpperCase();

      const txt = document.createElement("span");
      txt.className = "preview-text";
      txt.textContent = f.payload || f.url;
      txt.title = f.payload || f.url;

      row.append(tag, txt);
      previewList.appendChild(row);
    }
    return;
  }

  if (cons.length === 0) {
    previewList.innerHTML = `<div class="empty-tip">暂无 Console / Error 记录</div>`;
    return;
  }
  for (const c of cons) {
    const row = document.createElement("div");
    row.className = "preview-item";
    const tag = document.createElement("span");
    tag.className = "preview-tag tag-err";
    tag.textContent = c.level === "warn" ? "WARN" : "ERR";

    const txt = document.createElement("span");
    txt.className = "preview-text";
    txt.textContent = c.message;
    txt.title = c.message;

    row.append(tag, txt);
    previewList.appendChild(row);
  }
}

function renderStatus(state: StatusResponse): void {
  currentState = state;
  const { counts, allowed, tab, config, stats } = state;

  ticketInput.value = config.lastTicketId || "general";
  toggleWalletMask.checked = config.maskWalletAddress;
  toggleRrweb.checked = config.rrwebEnabled !== false;
  toggleCanvas.checked = config.canvasOverlayEnabled === true;
  renderPatterns(config.allowedPatterns);
  renderStats(stats);
  renderPreview();

  const rr = counts.rrweb;
  if (counts.active && rr) {
    const secs = Math.round(rr.durationMs / 1000);
    const kb = Math.max(1, Math.round(rr.estimatedBytes / 1024));
    if (rr.recording) {
      rrwebStatusText.className = "rrweb-status-text";
      rrwebStatusText.textContent = `🎬 录制中: ${secs}s (${rr.bucketCount} 桶) · ~${kb} KB`;
    } else {
      rrwebStatusText.className = "rrweb-status-text off";
      rrwebStatusText.textContent = `⏸ 时光机已暂停（缓冲 ${secs}s · ${rr.bucketCount} 桶）`;
    }
  } else {
    rrwebStatusText.className = "rrweb-status-text off";
    rrwebStatusText.textContent =
      config.rrwebEnabled !== false ? "🎬 时光机: 待当前页启用监听" : "⏸ 时光机录制已关闭";
  }

  const co = counts.canvasOverlay;
  if (counts.active && co && co.enabled) {
    const kb = Math.max(0, Math.round(co.totalBytes / 1024));
    canvasStatusText.className = "canvas-status-text";
    canvasStatusText.textContent =
      co.frameCount > 0
        ? `📈 画布帧: ${co.frameCount} 帧 (~${kb} KB)`
        : "📈 画布叠层已开 · 等待捕获帧...";
  } else if (config.canvasOverlayEnabled) {
    canvasStatusText.className = "canvas-status-text";
    canvasStatusText.textContent = "📈 画布叠层已开（待当前页激活）";
  } else {
    canvasStatusText.className = "canvas-status-text off";
    canvasStatusText.textContent = "📈 画布/图表叠层模式: 已关闭（零额外开销）";
  }

  const tabUrl = tab?.url || "";
  let hostname = "";
  let isHttpPage = false;
  try {
    const u = new URL(tabUrl);
    isHttpPage = u.protocol === "http:" || u.protocol === "https:";
    hostname = u.hostname;
  } catch {
    isHttpPage = false;
  }

  if (counts.active) {
    statusBadge.className = "status-badge status-active";
    statusBadge.textContent = `✅ 已监听: ${counts.http} HTTP · ${counts.ws} WS · ${counts.console} Err`;
    enableBanner.classList.add("hidden");
  } else if (allowed && isHttpPage) {
    statusBadge.className = "status-badge status-warn";
    statusBadge.textContent = "🔄 已在白名单，刷新生效";
    enableTitle.textContent = "白名单已生效，刷新当前页即可开始监听";
    enableHost.textContent = hostname;
    btnEnableHost.textContent = "立即刷新页面";
    enableBanner.classList.remove("hidden");
  } else if (isHttpPage) {
    statusBadge.className = "status-badge status-idle";
    statusBadge.textContent = "⚪ 当前站点未启用";
    enableTitle.textContent = "当前站点未启用监听";
    enableHost.textContent = hostname;
    btnEnableHost.textContent = "为当前域名启用并刷新";
    enableBanner.classList.remove("hidden");
  } else {
    statusBadge.className = "status-badge status-idle";
    statusBadge.textContent = "⚪ 非网页标签";
    enableBanner.classList.add("hidden");
  }
}

async function refreshStatus(): Promise<void> {
  try {
    const resp = await sendBg<StatusResponse>({ type: "REPRO_BG_GET_STATUS" });
    if (resp && resp.ok) {
      renderStatus(resp);
    } else {
      showFeedback(resp?.error || "获取状态失败", "err");
    }
  } catch (err) {
    showFeedback(err instanceof Error ? err.message : "无法连接后台服务", "err");
  }
}

async function removePattern(target: string): Promise<void> {
  if (!currentState) return;
  const next = currentState.config.allowedPatterns.filter((p) => p !== target);
  const resp = await sendBg<{ ok: boolean; config?: ExtensionConfig; error?: string }>({
    type: "REPRO_BG_UPDATE_CONFIG",
    config: { allowedPatterns: next }
  });
  if (resp.ok && resp.config) {
    currentState.config = resp.config;
    renderPatterns(resp.config.allowedPatterns);
    await refreshStatus();
  }
}

// Event bindings
toggleRrweb.addEventListener("change", () => {
  void (async () => {
    const enabled = toggleRrweb.checked;
    const resp = await sendBg<{ ok: boolean; error?: string }>({
      type: "REPRO_BG_TOGGLE_RRWEB",
      tabId: currentState?.tab?.id,
      enabled
    });
    if (!resp.ok) {
      showFeedback(resp.error || "切换时光机状态失败", "err");
    }
    await refreshStatus();
  })();
});

toggleCanvas.addEventListener("change", () => {
  void (async () => {
    const enabled = toggleCanvas.checked;
    const resp = await sendBg<{ ok: boolean; error?: string }>({
      type: "REPRO_BG_TOGGLE_CANVAS_OVERLAY",
      tabId: currentState?.tab?.id,
      enabled
    });
    if (!resp.ok) {
      showFeedback(resp.error || "切换 画布/图表叠层模式失败", "err");
    } else {
      showFeedback(
        enabled
          ? "📈 已开启 画布/图表叠层模式（低频裁切 画布/图表区，回放时精准叠回）"
          : "已关闭 画布/图表叠层模式（恢复零额外开销轻快模式）",
        "ok"
      );
    }
    await refreshStatus();
  })();
});

btnExportData.addEventListener("click", () => {
  void (async () => {
    hideFeedback();
    btnExportData.disabled = true;
    try {
      const ticketId = ticketInput.value.trim() || "general";
      const resp = await sendBg<{
        ok: boolean;
        filename?: string;
        sizeBytes?: number;
        stats?: LocalUsageStats;
        error?: string;
      }>({
        type: "REPRO_BG_CAPTURE_DATA",
        tabId: currentState?.tab?.id,
        ticketId
      });
      if (!resp.ok) {
        throw new Error(resp.error || "导出 .repro.gz 失败");
      }
      if (resp.stats) renderStats(resp.stats);
      const kb = resp.sizeBytes ? `${(resp.sizeBytes / 1024).toFixed(0)} KB` : "";
      showFeedback(
        `📦 纯数据已下载：${resp.filename} (${kb})｜拖入 repro-reel-viewer.html 即可离线回放`,
        "ok"
      );
    } catch (err) {
      showFeedback(`❌ ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      btnExportData.disabled = false;
    }
  })();
});

btnReplay.addEventListener("click", () => {
  void (async () => {
    hideFeedback();
    btnReplay.disabled = true;
    try {
      const ticketId = ticketInput.value.trim() || "general";
      const resp = await sendBg<{
        ok: boolean;
        filename?: string;
        sizeBytes?: number;
        reportMarkdown?: string;
        stats?: LocalUsageStats;
        counts?: { http: number; ws: number; console: number; dom?: number };
        error?: string;
      }>({
        type: "REPRO_BG_CAPTURE_REPLAY",
        tabId: currentState?.tab?.id,
        ticketId
      });
      if (!resp.ok) {
        throw new Error(resp.error || "导出时光机 HTML 失败");
      }
      if (resp.stats) renderStats(resp.stats);

      let copied = false;
      if (resp.reportMarkdown) {
        try {
          await navigator.clipboard.writeText(resp.reportMarkdown);
          copied = true;
        } catch {
          copied = false;
        }
      }

      const kb = resp.sizeBytes ? `${(resp.sizeBytes / 1024).toFixed(0)} KB` : "";
      const c = resp.counts;
      const summary = c ? `（${c.dom ?? 0} DOM / ${c.http} HTTP / ${c.ws} WS / ${c.console} Err）` : "";
      showFeedback(
        `🎬 时光机已下载：${resp.filename} ${kb}${summary}｜${
          copied ? "Jira 复现单已复制" : "双击 HTML 即可拖动回放"
        }`,
        "ok"
      );
    } catch (err) {
      showFeedback(`❌ ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      btnReplay.disabled = false;
    }
  })();
});

btnEnableHost.addEventListener("click", () => {
  void (async () => {
    if (!currentState?.tab?.id || !currentState.tab.url) return;
    hideFeedback();
    if (currentState.allowed) {
      await chrome.tabs.reload(currentState.tab.id);
      window.close();
      return;
    }
    const resp = await sendBg<{ ok: boolean; error?: string }>({
      type: "REPRO_BG_ENABLE_CURRENT_HOST",
      tabId: currentState.tab.id,
      url: currentState.tab.url
    });
    if (resp.ok) {
      window.close();
    } else {
      showFeedback(resp.error || "启用失败", "err");
    }
  })();
});

ticketInput.addEventListener("change", () => {
  const val = ticketInput.value.trim() || "general";
  void sendBg({ type: "REPRO_BG_UPDATE_CONFIG", config: { lastTicketId: val } });
});

btnScreenshot.addEventListener("click", () => {
  void (async () => {
    hideFeedback();
    btnScreenshot.disabled = true;
    try {
      const ticketId = ticketInput.value.trim() || "general";
      const resp = await sendBg<{
        ok: boolean;
        filename?: string;
        width?: number;
        height?: number;
        stats?: LocalUsageStats;
        error?: string;
      }>({
        type: "REPRO_BG_CAPTURE_SCREENSHOT",
        tabId: currentState?.tab?.id,
        ticketId
      });
      if (!resp.ok) {
        throw new Error(resp.error || "截图失败");
      }
      if (resp.stats) renderStats(resp.stats);
      showFeedback(
        `✅ 水印截图已保存 (${resp.width}x${resp.height})：${resp.filename}`,
        "ok"
      );
    } catch (err) {
      showFeedback(`❌ ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      btnScreenshot.disabled = false;
    }
  })();
});

btnBundle.addEventListener("click", () => {
  void (async () => {
    hideFeedback();
    btnBundle.disabled = true;
    try {
      const ticketId = ticketInput.value.trim() || "general";
      const resp = await sendBg<{
        ok: boolean;
        filename?: string;
        reportMarkdown?: string;
        stats?: LocalUsageStats;
        counts?: { http: number; ws: number; console: number };
        error?: string;
      }>({
        type: "REPRO_BG_CAPTURE_BUNDLE",
        tabId: currentState?.tab?.id,
        ticketId
      });
      if (!resp.ok) {
        throw new Error(resp.error || "打包失败");
      }
      if (resp.stats) renderStats(resp.stats);

      let copied = false;
      if (resp.reportMarkdown) {
        try {
          await navigator.clipboard.writeText(resp.reportMarkdown);
          copied = true;
        } catch {
          copied = false;
        }
      }

      const c = resp.counts;
      const summary = c ? `（${c.http} HTTP / ${c.ws} WS / ${c.console} Err）` : "";
      showFeedback(
        `✅ 证据包已下载：${resp.filename}${summary}｜${
          copied ? "Jira 复现单已复制到剪贴板" : "请从 ZIP 内 jira.md 复制"
        }`,
        "ok"
      );
    } catch (err) {
      showFeedback(`❌ ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      btnBundle.disabled = false;
    }
  })();
});

toggleWalletMask.addEventListener("change", () => {
  void sendBg({
    type: "REPRO_BG_UPDATE_CONFIG",
    config: { maskWalletAddress: toggleWalletMask.checked }
  }).then(() => refreshStatus());
});

btnAddPattern.addEventListener("click", () => {
  void (async () => {
    patternError.classList.add("hidden");
    const normalized = normalizeToMatchPattern(inputPattern.value);
    if (!normalized) {
      patternError.textContent =
        "格式无效：请输入合法域名或匹配模式（如 staging.example.com、*.example.com）";
      patternError.classList.remove("hidden");
      return;
    }
    if (!currentState) return;
    const next = Array.from(new Set([...currentState.config.allowedPatterns, normalized]));
    const resp = await sendBg<{ ok: boolean; config?: ExtensionConfig; error?: string }>({
      type: "REPRO_BG_UPDATE_CONFIG",
      config: { allowedPatterns: next }
    });
    if (resp.ok && resp.config) {
      inputPattern.value = "";
      currentState.config = resp.config;
      renderPatterns(resp.config.allowedPatterns);
      await refreshStatus();
    }
  })();
});

inputPattern.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    btnAddPattern.click();
  }
});

document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activePreviewTab = (btn.dataset.tab as "http" | "ws" | "console") || "http";
    renderPreview();
  });
});

btnClearBuf.addEventListener("click", () => {
  void (async () => {
    if (!currentState?.tab?.id) return;
    try {
      await chrome.tabs.sendMessage(currentState.tab.id, {
        type: "REPRO_CLEAR_BUFFER"
      } satisfies RuntimeMessage);
      await refreshStatus();
      showFeedback("已清空当前页面捕获缓冲", "ok");
    } catch {
      // ignore
    }
  })();
});

void refreshStatus();
