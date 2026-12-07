import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEvidenceBundle } from "../capture/packager";
import {
  buildArchiveFilename,
  buildWatermarkText
} from "../capture/screenshot";
import { uint8ToBase64 } from "../capture/zip";
import {
  buildReplayCapsuleHtml,
  buildReplayDataGzip,
  buildSharedViewerHtml
} from "../player/capsule_builder";
import {
  EXTENSION_VERSION,
  type AgentEvidencePayload,
  type EvidenceSnapshot,
  type CanvasFrameRecord,
  type RrwebEventLike,
  type StepRecord
} from "../shared/types";
import { appendWatermarkBarToPng } from "./node_png_watermark";

export { buildReplayCapsuleHtml, buildReplayDataGzip, buildSharedViewerHtml };

export interface PackEvidenceOptions {
  /** Raw PNG screenshot bytes or file path (optional when format === "data" or mode === "data") */
  screenshot?: Uint8Array | string;
  /** Evidence JSON object (from window.__REPRO_REEL__.getEvidence({ includeRrweb: true })) or JSON file path */
  evidence?: EvidenceSnapshot | AgentEvidencePayload | string;
  /** Optional pre-rendered replay HTML string (from window.__REPRO_REEL__.exportReplayHtml()) or file path */
  replayHtml?: string;
  /** Optional rrweb events array (overrides evidence.rrwebEvents) */
  rrwebEvents?: RrwebEventLike[];
  /** Optional K-line frames array (overrides evidence.canvasFrames) */
  canvasFrames?: CanvasFrameRecord[];
  /** Optional test steps array (overrides evidence.steps) */
  steps?: StepRecord[];
  /** Output mode: "screenshot", "replay", "data", or "bundle" (default: "bundle") */
  mode?: "screenshot" | "bundle" | "replay" | "data";
  /** Replay output format: "html" (default), "data" (.repro.gz only), or "both" */
  format?: "html" | "data" | "both";
  /** Ticket / test case ID (overrides evidence.ticketId if specified) */
  ticket?: string;
  /** Optional custom title for Jira Markdown & Replay Player */
  title?: string;
  /** Base output directory (default: process.cwd()) — files are placed under ReproReel-Evidence/... */
  outDir?: string;
  /** Optional explicit output file path (e.g. --out /tmp/session.repro.gz or replay.html) */
  outFile?: string;
  /** Whether to mask 0x 40-hex wallet addresses (default: true) */
  maskWallet?: boolean;
  /** Optional lightweight JPEG/WebP Data URL for the replay player keyframe (avoids embedding heavy raw PNG) */
  keyframeDataUrl?: string;
  /** Also write jira.md alongside the zip/replay file (default: true in bundle/replay mode) */
  writeJiraFile?: boolean;
}

export interface PackEvidenceResult {
  ok: true;
  mode: "screenshot" | "bundle" | "replay" | "data";
  format: "html" | "data" | "both";
  width: number;
  height: number;
  screenshotPath?: string;
  replayPath?: string;
  dataPath?: string;
  zipPath?: string;
  jiraPath?: string;
  reportMarkdown?: string;
  counts: {
    http: number;
    ws: number;
    console: number;
    dom?: number;
    steps?: number;
    canvasFrames?: number;
  };
}

function normalizeEvidenceInput(
  raw: EvidenceSnapshot | AgentEvidencePayload | undefined,
  ticketOverride?: string
): EvidenceSnapshot {
  const now = Date.now();
  if (!raw) {
    return {
      version: EXTENSION_VERSION,
      capturedAt: new Date(now).toISOString(),
      capturedAtMs: now,
      ticketId: ticketOverride?.trim() || "general",
      page: {
        url: "",
        origin: "",
        hostname: "unknown-host",
        pathname: "/",
        title: "",
        userAgent: "Playwright-Agent",
        viewport: { width: 0, height: 0, devicePixelRatio: 1 }
      },
      http: [],
      ws: [],
      console: [],
      captureScopeNote:
        "捕获范围声明：由 AI Agent 独立脚本打包（不含跨域 iframe 及注入前已建立的 WS 连接）。"
    };
  }

  const page = raw.page || (raw as AgentEvidencePayload).meta;
  return {
    version: raw.version || EXTENSION_VERSION,
    capturedAt: raw.capturedAt || new Date(now).toISOString(),
    capturedAtMs: raw.capturedAtMs || now,
    ticketId: (ticketOverride || raw.ticketId || "general").trim() || "general",
    page: page || {
      url: "",
      origin: "",
      hostname: "unknown-host",
      pathname: "/",
      title: "",
      userAgent: "Playwright-Agent",
      viewport: { width: 0, height: 0, devicePixelRatio: 1 }
    },
    http: Array.isArray(raw.http) ? raw.http : [],
    ws: Array.isArray(raw.ws) ? raw.ws : [],
    console: Array.isArray(raw.console) ? raw.console : [],
    ...(Array.isArray(raw.steps) && raw.steps.length > 0 ? { steps: raw.steps } : {}),
    ...(Array.isArray(raw.actions) && raw.actions.length > 0 ? { actions: raw.actions } : {}),
    ...(Array.isArray(raw.canvasFrames) && raw.canvasFrames.length > 0
      ? { canvasFrames: raw.canvasFrames }
      : {}),
    timeline: raw.timeline,
    rrwebEvents: Array.isArray(raw.rrwebEvents) ? raw.rrwebEvents : undefined,
    captureScopeNote:
      raw.captureScopeNote ||
      (raw as AgentEvidencePayload).scopeDisclaimer ||
      ""
  };
}

function resolveReplayHtmlInput(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (trimmed.startsWith("<!DOCTYPE") || trimmed.startsWith("<html")) {
    return input;
  }
  return readFileSync(input, "utf8");
}

/**
 * Synchronous programmatic API for AI Agents & Playwright Test.
 * Stamps the +40px watermark bar and archives ReproReel-Evidence PNG / replay.html / ZIP / jira.md.
 * For gzipped replay.html or `.repro.gz` data files, use `packEvidenceAsync`.
 */
export function packEvidence(opts: PackEvidenceOptions): PackEvidenceResult {
  const mode = opts.mode ?? "bundle";
  const format = opts.format ?? (mode === "data" ? "data" : "html");
  const maskWalletAddress = opts.maskWallet !== false;
  const baseDir = resolve(opts.outDir || process.cwd());

  if (!opts.screenshot) {
    throw new Error("packEvidence() requires a screenshot; use packEvidenceAsync() for screenshot-free .repro.gz export.");
  }

  const rawPngBytes =
    typeof opts.screenshot === "string"
      ? new Uint8Array(readFileSync(opts.screenshot))
      : opts.screenshot;

  const rawEvidenceObj =
    typeof opts.evidence === "string"
      ? (JSON.parse(readFileSync(opts.evidence, "utf8")) as EvidenceSnapshot)
      : opts.evidence;

  const snapshot = normalizeEvidenceInput(rawEvidenceObj, opts.ticket);
  if (opts.steps) snapshot.steps = opts.steps;
  if (opts.canvasFrames) snapshot.canvasFrames = opts.canvasFrames;
  const ts = new Date(snapshot.capturedAtMs);

  const watermarkText = buildWatermarkText({
    timestamp: ts,
    hostname: snapshot.page.hostname || "unknown-host",
    pathname: snapshot.page.pathname || "/",
    ticketId: snapshot.ticketId,
    version: snapshot.version
  });

  const watermarked = appendWatermarkBarToPng(rawPngBytes, watermarkText);

  const shotRel = buildArchiveFilename("screenshot", {
    timestamp: ts,
    ticketId: snapshot.ticketId,
    pathname: snapshot.page.pathname || "/"
  });
  const screenshotPath = resolve(baseDir, shotRel);
  mkdirSync(dirname(screenshotPath), { recursive: true });
  writeFileSync(screenshotPath, watermarked.pngBytes);

  if (mode === "screenshot") {
    return {
      ok: true,
      mode: "screenshot",
      format,
      width: watermarked.width,
      height: watermarked.height,
      screenshotPath,
      counts: {
        http: snapshot.http.length,
        ws: snapshot.ws.length,
        console: snapshot.console.length,
        steps: snapshot.steps?.length ?? 0,
        canvasFrames: snapshot.canvasFrames?.length ?? 0
      }
    };
  }

  const replayHtml = resolveReplayHtmlInput(opts.replayHtml);
  let replayPath: string | undefined;
  if (replayHtml) {
    const replayRel = buildArchiveFilename("replay", {
      timestamp: ts,
      ticketId: snapshot.ticketId,
      pathname: snapshot.page.pathname || "/"
    });
    replayPath = opts.outFile && mode === "replay" ? resolve(opts.outFile) : resolve(baseDir, replayRel);
    mkdirSync(dirname(replayPath), { recursive: true });
    writeFileSync(replayPath, replayHtml, "utf8");
  }

  const bundle = buildEvidenceBundle(snapshot, watermarked.pngBytes, {
    maskWalletAddress,
    title: opts.title,
    replayHtml
  });

  if (mode === "replay") {
    let jiraPath: string | undefined;
    if (opts.writeJiraFile !== false && replayPath) {
      jiraPath = replayPath.replace(/\.html$/i, ".jira.md");
      writeFileSync(jiraPath, bundle.reportMarkdown, "utf8");
    }
    return {
      ok: true,
      mode: "replay",
      format,
      width: watermarked.width,
      height: watermarked.height,
      screenshotPath,
      replayPath,
      jiraPath,
      reportMarkdown: bundle.reportMarkdown,
      counts: {
        http: bundle.redactedSnapshot.http.length,
        ws: bundle.redactedSnapshot.ws.length,
        console: bundle.redactedSnapshot.console.length,
        dom: opts.rrwebEvents?.length ?? snapshot.rrwebEvents?.length ?? 0,
        steps: snapshot.steps?.length ?? 0,
        canvasFrames: snapshot.canvasFrames?.length ?? 0
      }
    };
  }

  const zipRel = buildArchiveFilename("bundle", {
    timestamp: ts,
    ticketId: snapshot.ticketId,
    pathname: snapshot.page.pathname || "/"
  });
  const zipPath = resolve(baseDir, zipRel);
  mkdirSync(dirname(zipPath), { recursive: true });
  writeFileSync(zipPath, bundle.zipBytes);

  let jiraPath: string | undefined;
  if (opts.writeJiraFile !== false) {
    jiraPath = zipPath.replace(/\.zip$/i, ".jira.md");
    writeFileSync(jiraPath, bundle.reportMarkdown, "utf8");
  }

  return {
    ok: true,
    mode: "bundle",
    format,
    width: watermarked.width,
    height: watermarked.height,
    screenshotPath,
    replayPath,
    zipPath,
    jiraPath,
    reportMarkdown: bundle.reportMarkdown,
    counts: {
      http: bundle.redactedSnapshot.http.length,
      ws: bundle.redactedSnapshot.ws.length,
      console: bundle.redactedSnapshot.console.length,
      dom: opts.rrwebEvents?.length ?? snapshot.rrwebEvents?.length ?? 0,
      steps: snapshot.steps?.length ?? 0,
      canvasFrames: snapshot.canvasFrames?.length ?? 0
    }
  };
}

/**
 * Async version of packEvidence that builds gzip+base64 offline replay.html
 * and/or pure-data `.repro.gz` files directly in Node.
 */
export async function packEvidenceAsync(
  opts: PackEvidenceOptions
): Promise<PackEvidenceResult> {
  const mode = opts.mode ?? (opts.format === "data" ? "data" : "bundle");
  const format = opts.format ?? (mode === "data" ? "data" : "html");
  const baseDir = resolve(opts.outDir || process.cwd());

  if (mode === "screenshot") {
    return packEvidence(opts);
  }

  const rawPngBytes = opts.screenshot
    ? typeof opts.screenshot === "string"
      ? new Uint8Array(readFileSync(opts.screenshot))
      : opts.screenshot
    : undefined;

  const rawEvidenceObj =
    typeof opts.evidence === "string"
      ? (JSON.parse(readFileSync(opts.evidence, "utf8")) as EvidenceSnapshot)
      : opts.evidence;

  const snapshot = normalizeEvidenceInput(rawEvidenceObj, opts.ticket);
  if (opts.steps) snapshot.steps = opts.steps;
  if (opts.canvasFrames) snapshot.canvasFrames = opts.canvasFrames;
  const rrwebEvents = opts.rrwebEvents ?? snapshot.rrwebEvents ?? [];
  const keyframeDataUrl =
    opts.keyframeDataUrl !== undefined
      ? opts.keyframeDataUrl
      : rawPngBytes
        ? `data:image/png;base64,${uint8ToBase64(rawPngBytes)}`
        : "";
  const ts = new Date(snapshot.capturedAtMs);

  // Pure data `.repro.gz` mode
  if (mode === "data" || format === "data") {
    const dataRes = await buildReplayDataGzip(snapshot, rrwebEvents, {
      maskWalletAddress: opts.maskWallet !== false,
      title: opts.title,
      keyframeDataUrl,
      canvasFrames: snapshot.canvasFrames,
      steps: snapshot.steps
    });

    const dataRel = buildArchiveFilename("data", {
      timestamp: ts,
      ticketId: snapshot.ticketId,
      pathname: snapshot.page.pathname || "/"
    });
    const dataPath = opts.outFile ? resolve(opts.outFile) : resolve(baseDir, dataRel);
    mkdirSync(dirname(dataPath), { recursive: true });
    writeFileSync(dataPath, dataRes.gzipBytes);

    let screenshotPath: string | undefined;
    let width = snapshot.page.viewport?.width || 0;
    let height = snapshot.page.viewport?.height || 0;
    if (rawPngBytes) {
      const watermarkText = buildWatermarkText({
        timestamp: ts,
        hostname: snapshot.page.hostname || "unknown-host",
        pathname: snapshot.page.pathname || "/",
        ticketId: snapshot.ticketId,
        version: snapshot.version
      });
      const watermarked = appendWatermarkBarToPng(rawPngBytes, watermarkText);
      const shotRel = buildArchiveFilename("screenshot", {
        timestamp: ts,
        ticketId: snapshot.ticketId,
        pathname: snapshot.page.pathname || "/"
      });
      screenshotPath = resolve(baseDir, shotRel);
      mkdirSync(dirname(screenshotPath), { recursive: true });
      writeFileSync(screenshotPath, watermarked.pngBytes);
      width = watermarked.width;
      height = watermarked.height;
    }

    return {
      ok: true,
      mode: "data",
      format: "data",
      width,
      height,
      screenshotPath,
      dataPath,
      reportMarkdown: dataRes.reportMarkdown,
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

  let replayHtml = resolveReplayHtmlInput(opts.replayHtml);
  if (!replayHtml && (mode === "replay" || rrwebEvents.length > 0)) {
    const capsule = await buildReplayCapsuleHtml(snapshot, rrwebEvents, {
      maskWalletAddress: opts.maskWallet !== false,
      title: opts.title,
      keyframeDataUrl,
      canvasFrames: snapshot.canvasFrames,
      steps: snapshot.steps
    });
    replayHtml = capsule.html;
  }

  const res = packEvidence({
    ...opts,
    format,
    screenshot: rawPngBytes,
    evidence: snapshot,
    rrwebEvents,
    replayHtml
  });

  if (format === "both") {
    const dataRes = await buildReplayDataGzip(snapshot, rrwebEvents, {
      maskWalletAddress: opts.maskWallet !== false,
      title: opts.title,
      keyframeDataUrl,
      canvasFrames: snapshot.canvasFrames,
      steps: snapshot.steps
    });
    const dataRel = buildArchiveFilename("data", {
      timestamp: ts,
      ticketId: snapshot.ticketId,
      pathname: snapshot.page.pathname || "/"
    });
    const dataPath = resolve(baseDir, dataRel);
    mkdirSync(dirname(dataPath), { recursive: true });
    writeFileSync(dataPath, dataRes.gzipBytes);
    res.dataPath = dataPath;
  }

  return res;
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 2) {
      out[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

export function validatePackCliArgs(args: Record<string, string | boolean>): {
  ok: boolean;
  isHelp?: boolean;
  error?: string;
  formatArg: "html" | "data" | "both";
  modeArg: "bundle" | "replay" | "screenshot" | "data";
} {
  const formatArg: "html" | "data" | "both" =
    args.format === "data" ? "data" : args.format === "both" ? "both" : "html";
  const modeArg: "bundle" | "replay" | "screenshot" | "data" =
    args.mode === "screenshot"
      ? "screenshot"
      : args.mode === "replay"
        ? "replay"
        : args.mode === "data"
          ? "data"
          : formatArg === "data"
            ? "data"
            : "bundle";

  if (args.help) {
    return { ok: true, isHelp: true, formatArg, modeArg };
  }

  const isPureData = modeArg === "data" || formatArg === "data";
  const hasScreenshot = typeof args.screenshot === "string" && args.screenshot.trim().length > 0;
  const hasEvidence = typeof args.evidence === "string" && args.evidence.trim().length > 0;

  if (!hasScreenshot && !isPureData) {
    return {
      ok: false,
      error:
        "Error: --screenshot <raw.png> is required unless --format data or --mode data is specified (非纯数据模式必须提供 --screenshot).",
      formatArg,
      modeArg
    };
  }

  if (!hasScreenshot && isPureData && !hasEvidence) {
    return {
      ok: false,
      error:
        "Error: --evidence <evidence.json|-> is required when --screenshot is omitted in data mode (无截图的 data 模式必须提供 --evidence).",
      formatArg,
      modeArg
    };
  }

  return { ok: true, formatArg, modeArg };
}

const CLI_USAGE = [
  "Usage: node pack-evidence.mjs --screenshot <raw.png> [options]",
  "   or: node pack-evidence.mjs --format data --evidence <evidence.json> [options]",
  "",
  "Options:",
  "  --screenshot <path>         Raw PNG screenshot captured by Playwright (optional for --format data / --mode data)",
  "  --evidence <path|->         JSON file from window.__REPRO_REEL__.getEvidence({ includeRrweb: true })",
  "  --replay-html <path>        Optional pre-rendered replay HTML file",
  "  --mode <bundle|replay|data|screenshot>  Default: bundle",
  "  --format <html|data|both>   Replay output format: self-contained html, pure .repro.gz, or both",
  "  --ticket <id>               Ticket / case ID (default: evidence.ticketId or 'general')",
  "  --title <text>              Optional custom title for Jira Markdown & Replay Player",
  "  --out <file>                Optional explicit output file path (for .repro.gz or replay.html)",
  "  --out-dir <dir>             Base output directory (default: cwd; creates ReproReel-Evidence/...)",
  "  --no-mask-wallet            Disable 0x wallet address masking"
].join("\n");

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const check = validatePackCliArgs(args);

  if (check.isHelp) {
    console.error(CLI_USAGE);
    process.exit(0);
  }

  if (!check.ok) {
    if (check.error) console.error(check.error + "\n");
    console.error(CLI_USAGE);
    process.exit(1);
  }

  const { formatArg, modeArg } = check;

  let evidenceInput: EvidenceSnapshot | string | undefined;
  if (args.evidence === "-") {
    const stdinText = readFileSync(0, "utf8").trim();
    if (stdinText) {
      evidenceInput = JSON.parse(stdinText) as EvidenceSnapshot;
    }
  } else if (typeof args.evidence === "string") {
    evidenceInput = args.evidence;
  }

  const result = await packEvidenceAsync({
    screenshot: typeof args.screenshot === "string" ? args.screenshot : undefined,
    evidence: evidenceInput,
    replayHtml: typeof args["replay-html"] === "string" ? args["replay-html"] : undefined,
    mode: modeArg,
    format: formatArg,
    ticket: typeof args.ticket === "string" ? args.ticket : undefined,
    title: typeof args.title === "string" ? args.title : undefined,
    outFile: typeof args.out === "string" ? args.out : undefined,
    outDir: typeof args["out-dir"] === "string" ? args["out-dir"] : process.cwd(),
    maskWallet: !args["no-mask-wallet"]
  });

  console.log(
    JSON.stringify(
      {
        ok: result.ok,
        mode: result.mode,
        format: result.format,
        width: result.width,
        height: result.height,
        screenshotPath: result.screenshotPath,
        replayPath: result.replayPath,
        dataPath: result.dataPath,
        zipPath: result.zipPath,
        jiraPath: result.jiraPath,
        counts: result.counts
      },
      null,
      2
    )
  );
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli().catch((err) => {
    console.error("[pack-evidence] Failed:", err);
    process.exit(1);
  });
}
