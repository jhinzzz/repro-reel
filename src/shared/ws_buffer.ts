import { RingBuffer } from "./ring_buffer";
import type { WsFrameRecord } from "./types";

/**
 * Single source of truth for high-frequency / noisy WebSocket streaming & heartbeat channels.
 * Shared by PriorityWsBuffer (runtime capture) and player_template.ts (offline replay UI).
 * Can be extended per-instance via `PriorityWsBufferOptions.extraNoisyChannels`.
 */
export const NOISY_WS_CHANNELS_LIST = [
  "ticker",
  "tickers",
  "orderbook",
  "order.book",
  "depth",
  "kline",
  "klines",
  "candle",
  "candles",
  "trade",
  "trades",
  "mark.price",
  "ping",
  "pong",
  "heartbeat"
] as const;

export const NOISY_WS_CHANNELS: ReadonlySet<string> = new Set<string>(NOISY_WS_CHANNELS_LIST);

const HEARTBEAT_CHANNELS: ReadonlySet<string> = new Set<string>(["ping", "pong", "heartbeat"]);

export interface WsBufferStats {
  total: number;
  business: number;
  market: number;
  throttledDropped: number;
}

export interface PriorityWsBufferOptions {
  businessCapacity?: number;
  marketCapacity?: number;
  marketThrottleMs?: number;
  extraNoisyChannels?: readonly string[];
}

/**
 * Extracts a normalized channel/topic name from a WebSocket frame payload.
 */
export function extractWsChannel(payload?: string): string {
  if (!payload || typeof payload !== "string") return "";
  const trimmed = payload.trim();
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  if (lower === "ping" || lower === "pong" || lower === "heartbeat") {
    return lower;
  }

  if (!trimmed.startsWith("{")) return "";
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const ch = obj.channel || obj.topic || obj.e || obj.op || obj.type || "";
    return typeof ch === "string" ? ch.slice(0, 64) : "";
  } catch {
    return "";
  }
}

function isControlAckOrErrorPayload(payload?: string): boolean {
  if (!payload || typeof payload !== "string") return false;
  const trimmed = payload.trim();
  if (!trimmed.startsWith("{")) return false;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const ev = typeof obj.event === "string" ? obj.event.toLowerCase() : "";
    const op = typeof obj.op === "string" ? obj.op.toLowerCase() : "";
    if (
      ev === "subscribed" ||
      ev === "unsubscribed" ||
      ev === "error" ||
      op === "subscribe" ||
      op === "unsubscribe" ||
      op === "auth" ||
      op === "login"
    ) {
      return true;
    }
    if (typeof obj.code === "number" && obj.code !== 0) {
      return true;
    }
    if (obj.error !== undefined && obj.error !== null && obj.error !== false && obj.error !== "") {
      return true;
    }
  } catch {
    // ignore non-JSON
  }
  return false;
}

/**
 * Classifies whether a WebSocket frame belongs to the low-priority noisy stream/heartbeat pool.
 *
 * Business/control frames (ALWAYS guaranteed in the business pool):
 * - open / close / error lifecycle events
 * - All non-heartbeat outbound `send` frames (subscribe, auth, RPC commands, etc.)
 * - Control acks / subscription confirmations / business error payloads
 * - All inbound frames whose channel is NOT in `noisyChannels`
 */
export function isNoisyMarketWsFrame(
  frame: WsFrameRecord,
  noisyChannels: ReadonlySet<string> = NOISY_WS_CHANNELS
): { noisy: boolean; channel: string } {
  const channel = extractWsChannel(frame.payload);
  const channelLower = channel.toLowerCase();

  if (frame.kind === "open" || frame.kind === "close" || frame.kind === "error") {
    return { noisy: false, channel };
  }

  if (frame.kind === "send") {
    if (HEARTBEAT_CHANNELS.has(channelLower)) {
      return { noisy: true, channel: channelLower };
    }
    return { noisy: false, channel };
  }

  // Inbound message
  if (isControlAckOrErrorPayload(frame.payload)) {
    return { noisy: false, channel };
  }

  if (channelLower && noisyChannels.has(channelLower)) {
    return { noisy: true, channel: channelLower };
  }

  return { noisy: false, channel };
}

interface SequencedFrame {
  seq: number;
  frame: WsFrameRecord;
}

/**
 * Dual-pool priority WebSocket ring buffer:
 * 1. Business/Control pool (default 120 frames): never evicted by high-frequency streaming ticks.
 * 2. Stream/Noise pool (default 80 frames + 1000ms per socketId+channel throttle): covers ~20-30s
 *    of high-frequency updates without bloating memory or replay snapshots.
 */
export class PriorityWsBuffer {
  private readonly businessPool: RingBuffer<SequencedFrame>;
  private readonly marketPool: RingBuffer<SequencedFrame>;
  private readonly marketThrottleMs: number;
  private readonly noisyChannels: ReadonlySet<string>;
  private readonly lastMarketTs = new Map<string, number>();
  private seq = 0;
  private throttledDropped = 0;

  constructor(opts: PriorityWsBufferOptions = {}) {
    const businessCap = opts.businessCapacity ?? 120;
    const marketCap = opts.marketCapacity ?? 80;
    this.marketThrottleMs = opts.marketThrottleMs ?? 1000;
    this.noisyChannels =
      opts.extraNoisyChannels && opts.extraNoisyChannels.length > 0
        ? new Set([
            ...NOISY_WS_CHANNELS_LIST,
            ...opts.extraNoisyChannels.map((c) => c.trim().toLowerCase()).filter(Boolean)
          ])
        : NOISY_WS_CHANNELS;
    this.businessPool = new RingBuffer<SequencedFrame>(businessCap);
    this.marketPool = new RingBuffer<SequencedFrame>(marketCap);
  }

  push(frame: WsFrameRecord): boolean {
    const { noisy, channel } = isNoisyMarketWsFrame(frame, this.noisyChannels);
    if (!noisy) {
      this.seq += 1;
      this.businessPool.push({ seq: this.seq, frame });
      return true;
    }

    const throttleKey = `${frame.socketId}\0${channel || "stream"}`;
    const prevTs = this.lastMarketTs.get(throttleKey);
    const nowTs = typeof frame.wallTs === "number" ? frame.wallTs : Date.now();
    if (prevTs !== undefined && nowTs - prevTs < this.marketThrottleMs) {
      this.throttledDropped += 1;
      return false;
    }

    this.lastMarketTs.set(throttleKey, nowTs);
    this.seq += 1;
    this.marketPool.push({ seq: this.seq, frame });
    return true;
  }

  toArray(): WsFrameRecord[] {
    const merged = [...this.businessPool.toArray(), ...this.marketPool.toArray()];
    merged.sort((a, b) => {
      const diff = a.frame.wallTs - b.frame.wallTs;
      return diff !== 0 ? diff : a.seq - b.seq;
    });
    return merged.map((entry) => entry.frame);
  }

  get size(): number {
    return this.businessPool.size + this.marketPool.size;
  }

  getStats(): WsBufferStats {
    return {
      total: this.size,
      business: this.businessPool.size,
      market: this.marketPool.size,
      throttledDropped: this.throttledDropped
    };
  }

  clear(): void {
    this.businessPool.clear();
    this.marketPool.clear();
    this.lastMarketTs.clear();
    this.throttledDropped = 0;
    this.seq = 0;
  }
}
