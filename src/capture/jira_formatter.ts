import {
  buildRedactedCurl,
  DEFAULT_REDACT_OPTIONS,
  redactEvidenceSnapshot
} from "../redact/whitelist";
import type { EvidenceSnapshot, HttpRecord, RedactOptions } from "../shared/types";
import { formatLocalTimestamp } from "./screenshot";

export const CAPTURE_BOUNDARY_DISCLAIMER =
  "捕获范围声明：本证据仅包含当前主文档在启用插件并刷新后产生的 fetch / XHR / WebSocket / Console 信号；**不含跨域认证/支付 iframe**，亦**不含插件加载或启用前已建立的 WebSocket 长连接**（如需捕获请刷新页面后复现）。所有 Header 已采用严格白名单脱敏，Body/Query/日志已完成凭据脱敏。";

export function isAbnormalHttp(record: HttpRecord): boolean {
  if (record.error) return true;
  if (record.opaque && record.status === 0) return false;
  if (record.status === 0 || record.status >= 400) return true;
  // Check common API business error codes like {"code": 10001} (code !== 0)
  if (record.responseBody) {
    try {
      const parsed = JSON.parse(record.responseBody) as Record<string, unknown>;
      if (
        parsed &&
        typeof parsed === "object" &&
        "code" in parsed &&
        typeof parsed.code === "number" &&
        parsed.code !== 0
      ) {
        return true;
      }
    } catch {
      // Not JSON
    }
  }
  return false;
}

function truncateInline(str: string | undefined, maxLen = 220): string {
  if (!str) return "";
  const single = str.replace(/\s+/g, " ").trim();
  return single.length <= maxLen ? single : single.slice(0, maxLen) + "...";
}

function formatTimeShort(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export interface JiraFormatOptions extends RedactOptions {
  title?: string;
}

/**
 * Formats a clean Markdown bug reproduction report from an EvidenceSnapshot.
 * Always runs strict redaction first so raw credentials can never leak.
 */
export function formatJiraMarkdown(
  rawSnapshot: EvidenceSnapshot,
  options: JiraFormatOptions = DEFAULT_REDACT_OPTIONS
): string {
  const snap = redactEvidenceSnapshot(rawSnapshot, options);
  const captureDate = new Date(snap.capturedAtMs);
  const localTime = formatLocalTimestamp(captureDate);

  const abnormalHttp = snap.http.filter(isAbnormalHttp);
  const recentWs = snap.ws.slice(-10);
  const consoleErrors = snap.console.filter((c) => c.level !== "warn");
  const consoleCsp = snap.console.filter((c) => c.level === "csp_violation");
  const consoleWarns = snap.console.filter((c) => c.level === "warn");

  const lines: string[] = [];

  const heading = options.title?.trim()
    ? `## ${options.title.trim()}（ReproReel v${snap.version}）`
    : `## 缺陷复现信息（ReproReel v${snap.version}）`;
  lines.push(heading);
  lines.push("");
  lines.push(`- **需求 / 单号**：\`${snap.ticketId || "general"}\``);
  lines.push(`- **捕获时间**：${localTime}`);
  lines.push(`- **环境域名**：\`${snap.page.hostname}\``);
  lines.push(`- **页面路由**：\`${snap.page.pathname}\``);
  lines.push(`- **完整 URL（已脱敏）**：${snap.page.url}`);
  lines.push(
    `- **视口 / UA**：${snap.page.viewport.width}x${snap.page.viewport.height} (DPR ${snap.page.viewport.devicePixelRatio}) | \`${truncateInline(snap.page.userAgent, 120)}\``
  );
  lines.push(
    `- **捕获统计**：HTTP ${snap.http.length} 条（异常 ${abnormalHttp.length} 条） · WS ${snap.ws.length} 帧 · Console/Error ${snap.console.length} 条`
  );
  lines.push("");

  // Section 1: Abnormal HTTP requests + redacted cURL
  lines.push(`### 1. 失败 / 异常 HTTP 请求（${abnormalHttp.length} 条）`);
  lines.push("");
  if (abnormalHttp.length === 0) {
    lines.push("_未检测到 HTTP 4xx/5xx、网络异常或非 0 业务码请求。_");
    lines.push("");
  } else {
    for (const req of abnormalHttp.slice(-8)) {
      const statusLabel = req.error ? `ERR (${req.error})` : `HTTP ${req.status}`;
      lines.push(
        `#### [${formatTimeShort(req.startedAt)}] \`${req.method}\` ${req.url} — **${statusLabel}** (${req.durationMs}ms)`
      );
      if (req.responseBody) {
        lines.push(`- 响应摘要：\`${truncateInline(req.responseBody, 300)}\``);
      }
      lines.push("```bash");
      lines.push(buildRedactedCurl(req, options, snap.page.origin));
      lines.push("```");
      lines.push("");
    }
  }

  // Section 2: Console & Uncaught Errors
  const cspNote = consoleCsp.length > 0 ? `，含 CSP ${consoleCsp.length} 条` : "";
  lines.push(`### 2. Console / 未捕获异常（Error ${consoleErrors.length} 条${cspNote}，Warn ${consoleWarns.length} 条）`);
  lines.push("");
  if (snap.console.length === 0) {
    lines.push("_无 Console 报错或未捕获异常。_");
    lines.push("");
  } else {
    for (const item of snap.console.slice(-10)) {
      lines.push(
        `- **[${formatTimeShort(item.wallTs)}] [${item.level.toUpperCase()}]** ${truncateInline(item.message, 300)}`
      );
      if (item.stack) {
        lines.push("```text");
        lines.push(item.stack.split("\n").slice(0, 6).join("\n"));
        lines.push("```");
      }
    }
    lines.push("");
  }

  // Section 3: Recent 10 WS frames
  lines.push(`### 3. 最近 WebSocket 关键帧（展示最近 ${recentWs.length} / ${snap.ws.length} 帧）`);
  lines.push("");
  if (recentWs.length === 0) {
    lines.push("_未捕获到 WebSocket 帧（若连接在启用插件前已建立，请刷新页面后复现）。_");
    lines.push("");
  } else {
    lines.push("| 时间 | 方向/事件 | 频道/地址 | 载荷摘要（已脱敏） |");
    lines.push("|---|---|---|---|");
    for (const frame of recentWs) {
      const dir =
        frame.kind === "send"
          ? "OUT (send)"
          : frame.kind === "message"
          ? "IN (msg)"
          : frame.kind.toUpperCase();
      const detail =
        frame.kind === "close"
          ? `code=${frame.code ?? ""} ${frame.reason ?? ""}`.trim()
          : truncateInline(frame.payload, 140);
      const safeDetail = detail.replace(/\|/g, "\\|");
      const safeUrl = frame.url.replace(/\|/g, "\\|");
      lines.push(`| ${formatTimeShort(frame.wallTs)} | ${dir} | \`${safeUrl}\` | \`${safeDetail}\` |`);
    }
    lines.push("");
  }

  // Section 4: Explicit capture scope disclaimer
  lines.push("---");
  lines.push(`> ${CAPTURE_BOUNDARY_DISCLAIMER}`);

  return lines.join("\n");
}

/**
 * Generates requests.curl.txt containing all redacted HTTP requests in chronological order.
 */
export function formatAllRedactedCurls(
  rawSnapshot: EvidenceSnapshot,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): string {
  const snap = redactEvidenceSnapshot(rawSnapshot, options);
  if (snap.http.length === 0) {
    return "# No HTTP requests captured.\n";
  }

  const blocks: string[] = [
    `# ReproReel v${snap.version} - Redacted cURL Export`,
    `# Captured At: ${snap.capturedAt}`,
    `# Page: ${snap.page.url}`,
    `# Total Requests: ${snap.http.length}`,
    ""
  ];

  snap.http.forEach((req, idx) => {
    const statusText = req.opaque ? "opaque(no-cors)" : String(req.status);
    blocks.push(
      `# [${idx + 1}] ${formatTimeShort(req.startedAt)} ${req.method} ${req.url} -> status=${statusText} (${req.durationMs}ms)`
    );
    blocks.push(buildRedactedCurl(req, options, snap.page.origin));
    blocks.push("");
  });

  return blocks.join("\n");
}
