import { EXTENSION_VERSION } from "../shared/types";

export const WATERMARK_BAR_HEIGHT = 40;

export interface WatermarkMeta {
  timestamp: Date;
  hostname: string;
  pathname: string;
  ticketId: string;
  version?: string;
}

/**
 * Formats a Date into local time string: YYYY-MM-DD HH:mm:ss (UTC+08:00)
 */
export function formatLocalTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const ss = pad(date.getSeconds());

  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(offsetMin);
  const offH = pad(Math.floor(absMin / 60));
  const offM = pad(absMin % 60);

  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} (UTC${sign}${offH}:${offM})`;
}

export function buildWatermarkText(meta: WatermarkMeta): string {
  const ts = formatLocalTimestamp(meta.timestamp);
  const host = meta.hostname || "unknown-host";
  const route = meta.pathname || "/";
  const ticket = sanitizeSegment(meta.ticketId || "general");
  const ver = meta.version || EXTENSION_VERSION;
  return `${ts}  |  ${host}  |  ${route}  |  ${ticket}  |  ReproReel v${ver.split(".").slice(0, 2).join(".")}`;
}

export function sanitizeSegment(input: string, fallback = "general"): string {
  const cleaned = input
    .trim()
    .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function buildPageSlug(pathname: string): string {
  const raw = pathname.replace(/^\/+|\/+$/g, "");
  if (!raw) return "home";
  return sanitizeSegment(raw.replace(/\//g, "_"), "page");
}

/**
 * Generates structured archive path for watermark screenshot, replay HTML,
 * pure-data `.repro.gz`, or full evidence ZIP bundle.
 */
export function buildArchiveFilename(
  mode: "screenshot" | "bundle" | "replay" | "data",
  meta: { timestamp: Date; ticketId: string; pathname: string }
): string {
  const d = meta.timestamp;
  const pad = (n: number) => String(n).padStart(2, "0");
  const dateDir = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timePart = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const ticket = sanitizeSegment(meta.ticketId || "general");
  const slug = buildPageSlug(meta.pathname || "/");

  if (mode === "screenshot") {
    return `ReproReel-Evidence/${dateDir}_${ticket}/${timePart}_${slug}.png`;
  }
  if (mode === "replay") {
    return `ReproReel-Evidence/${dateDir}_${ticket}/replay_${timePart}_${slug}.html`;
  }
  if (mode === "data") {
    return `ReproReel-Evidence/${dateDir}_${ticket}/replay_${timePart}_${slug}.repro.gz`;
  }
  return `ReproReel-Evidence/${dateDir}_${ticket}/bug_${timePart}_${slug}.zip`;
}

/**
 * Appends a non-occluding +40px dark watermark bar to the bottom of a PNG screenshot.
 * Works in MV3 Service Workers (OffscreenCanvas + createImageBitmap) and browser windows.
 */
export async function renderWatermarkedScreenshot(
  rawDataUrl: string,
  meta: WatermarkMeta
): Promise<{ pngBytes: Uint8Array; dataUrl: string; width: number; height: number }> {
  const resp = await fetch(rawDataUrl);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);

  const origW = bitmap.width;
  const origH = bitmap.height;
  const barH = WATERMARK_BAR_HEIGHT;
  const outH = origH + barH;

  let pngBlob: Blob;

  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(origW, outH);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      throw new Error("Failed to acquire OffscreenCanvas 2D context");
    }
    drawImageAndWatermark(ctx, bitmap, origW, origH, barH, buildWatermarkText(meta));
    bitmap.close();
    pngBlob = await canvas.convertToBlob({ type: "image/png" });
  } else {
    const canvas = document.createElement("canvas");
    canvas.width = origW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      throw new Error("Failed to acquire HTMLCanvasElement 2D context");
    }
    drawImageAndWatermark(ctx, bitmap, origW, origH, barH, buildWatermarkText(meta));
    bitmap.close();
    pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))),
        "image/png"
      );
    });
  }

  const arrayBuf = await pngBlob.arrayBuffer();
  const pngBytes = new Uint8Array(arrayBuf);
  const dataUrl = `data:image/png;base64,${bytesToBase64(pngBytes)}`;

  return { pngBytes, dataUrl, width: origW, height: outH };
}

function drawImageAndWatermark(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  origW: number,
  origH: number,
  barH: number,
  text: string
): void {
  // Draw original screenshot untouched at (0, 0)
  ctx.drawImage(bitmap, 0, 0);

  // Dark bar below the original image (0 pixels of page content occluded)
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, origH, origW, barH);

  // Subtle top accent line
  ctx.fillStyle = "#38bdf8";
  ctx.fillRect(0, origH, origW, 2);

  // Watermark text with responsive font sizing so long routes stay readable
  const paddingX = 14;
  const maxTextW = Math.max(100, origW - paddingX * 2);
  let fontSize = 14;
  ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", monospace`;
  while (fontSize > 10 && ctx.measureText(text).width > maxTextW) {
    fontSize -= 1;
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", monospace`;
  }

  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(text, paddingX, origH + barH / 2 + 1, maxTextW);
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Converts a raw screenshot Data URL into a lightweight JPEG Data URL (capped at 1440px wide)
 * for embedding inside the offline HTML replay capsule without bloating file size.
 */
export async function renderKeyframeJpegDataUrl(
  rawDataUrl: string,
  quality = 0.82,
  maxWidth = 1440
): Promise<string> {
  try {
    const resp = await fetch(rawDataUrl);
    const blob = await resp.blob();
    const bitmap = await createImageBitmap(blob);
    const scale = bitmap.width > maxWidth ? maxWidth / bitmap.width : 1;
    const outW = Math.max(1, Math.round(bitmap.width * scale));
    const outH = Math.max(1, Math.round(bitmap.height * scale));

    let jpegBlob: Blob;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        return rawDataUrl;
      }
      ctx.drawImage(bitmap, 0, 0, outW, outH);
      bitmap.close();
      jpegBlob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        bitmap.close();
        return rawDataUrl;
      }
      ctx.drawImage(bitmap, 0, 0, outW, outH);
      bitmap.close();
      jpegBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
          "image/jpeg",
          quality
        );
      });
    }

    const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return `data:image/jpeg;base64,${bytesToBase64(bytes)}`;
  } catch {
    return rawDataUrl;
  }
}

/**
 * Crops only the Canvas / Chart bounding box from a visible-tab capture,
 * caps output width at `maxWidth` (default 960px), and encodes as lightweight JPEG
 * (~15–30 KB per frame) for overlay playback.
 */
export async function cropCanvasRegionJpeg(
  rawDataUrl: string,
  rect: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportW: number;
    viewportH: number;
  },
  opts: { maxWidth?: number; quality?: number } = {}
): Promise<{ dataUrl: string; bytes: number }> {
  const maxWidth = opts.maxWidth ?? 960;
  const quality = opts.quality ?? 0.62;

  const resp = await fetch(rawDataUrl);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);

  try {
    const scaleX = rect.viewportW > 0 ? bitmap.width / rect.viewportW : 1;
    const scaleY = rect.viewportH > 0 ? bitmap.height / rect.viewportH : 1;

    const sx = Math.max(0, Math.min(bitmap.width - 1, Math.round(rect.x * scaleX)));
    const sy = Math.max(0, Math.min(bitmap.height - 1, Math.round(rect.y * scaleY)));
    const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(rect.width * scaleX)));
    const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(rect.height * scaleY)));

    const downscale = sw > maxWidth ? maxWidth / sw : 1;
    const outW = Math.max(1, Math.round(sw * downscale));
    const outH = Math.max(1, Math.round(sh * downscale));

    let jpegBlob: Blob;
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Failed to acquire OffscreenCanvas 2D context for canvas overlay crop");
      }
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);
      jpegBlob = await canvas.convertToBlob({ type: "image/jpeg", quality });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Failed to acquire HTMLCanvasElement 2D context for canvas overlay crop");
      }
      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);
      jpegBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob failed"))),
          "image/jpeg",
          quality
        );
      });
    }

    const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
    return {
      dataUrl: `data:image/jpeg;base64,${bytesToBase64(bytes)}`,
      bytes: bytes.byteLength
    };
  } finally {
    bitmap.close();
  }
}
