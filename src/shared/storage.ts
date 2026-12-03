import { DEFAULT_ALLOWED_PATTERNS, isValidChromeMatchPattern } from "./domain_matcher";
import type { ExtensionConfig, LocalUsageStats } from "./types";

const CONFIG_KEY = "repro_reel_config_v1";
const STATS_KEY = "repro_reel_stats_v1";

export function getIsoWeekKey(date: Date = new Date()): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function getDefaultConfig(): ExtensionConfig {
  return {
    allowedPatterns: [...DEFAULT_ALLOWED_PATTERNS],
    maskWalletAddress: true,
    rrwebEnabled: true,
    canvasOverlayEnabled: false,
    canvasOverlayIntervalMs: 1500,
    customBlockSelectors: [],
    lastTicketId: "general",
    seededDefaults: [...DEFAULT_ALLOWED_PATTERNS]
  };
}

export async function loadConfig(): Promise<ExtensionConfig> {
  const defaults = getDefaultConfig();
  const data = await chrome.storage.local.get(CONFIG_KEY);
  const stored = data[CONFIG_KEY] as Partial<ExtensionConfig> | undefined;
  if (!stored) {
    return defaults;
  }
  const basePatterns = Array.isArray(stored.allowedPatterns)
    ? stored.allowedPatterns.filter(isValidChromeMatchPattern)
    : defaults.allowedPatterns;

  const previouslySeeded = Array.isArray(stored.seededDefaults)
    ? new Set(stored.seededDefaults)
    : new Set(DEFAULT_ALLOWED_PATTERNS);
  const newlyAddedDefaults = DEFAULT_ALLOWED_PATTERNS.filter((p) => !previouslySeeded.has(p));

  const mergedPatterns =
    basePatterns.length > 0
      ? Array.from(new Set([...basePatterns, ...newlyAddedDefaults]))
      : defaults.allowedPatterns;

  const config: ExtensionConfig = {
    allowedPatterns: mergedPatterns,
    maskWalletAddress:
      typeof stored.maskWalletAddress === "boolean"
        ? stored.maskWalletAddress
        : defaults.maskWalletAddress,
    rrwebEnabled:
      typeof stored.rrwebEnabled === "boolean"
        ? stored.rrwebEnabled
        : defaults.rrwebEnabled,
    canvasOverlayEnabled:
      typeof stored.canvasOverlayEnabled === "boolean"
        ? stored.canvasOverlayEnabled
        : defaults.canvasOverlayEnabled,
    canvasOverlayIntervalMs:
      typeof stored.canvasOverlayIntervalMs === "number" && stored.canvasOverlayIntervalMs >= 500
        ? Math.min(10000, Math.round(stored.canvasOverlayIntervalMs))
        : defaults.canvasOverlayIntervalMs,
    customBlockSelectors: Array.isArray(stored.customBlockSelectors)
      ? stored.customBlockSelectors.filter((s) => typeof s === "string" && s.trim().length > 0)
      : [],
    lastTicketId:
      typeof stored.lastTicketId === "string" && stored.lastTicketId.trim()
        ? stored.lastTicketId.trim()
        : defaults.lastTicketId,
    seededDefaults: [...DEFAULT_ALLOWED_PATTERNS]
  };

  if (
    newlyAddedDefaults.length > 0 ||
    !Array.isArray(stored.seededDefaults) ||
    typeof stored.rrwebEnabled !== "boolean" ||
    typeof stored.canvasOverlayEnabled !== "boolean"
  ) {
    await chrome.storage.local.set({ [CONFIG_KEY]: config });
  }

  return config;
}

export async function saveConfig(partial: Partial<ExtensionConfig>): Promise<ExtensionConfig> {
  const current = await loadConfig();
  const next: ExtensionConfig = {
    allowedPatterns: partial.allowedPatterns
      ? Array.from(new Set(partial.allowedPatterns.filter(isValidChromeMatchPattern)))
      : current.allowedPatterns,
    maskWalletAddress:
      typeof partial.maskWalletAddress === "boolean"
        ? partial.maskWalletAddress
        : current.maskWalletAddress,
    rrwebEnabled:
      typeof partial.rrwebEnabled === "boolean"
        ? partial.rrwebEnabled
        : current.rrwebEnabled,
    canvasOverlayEnabled:
      typeof partial.canvasOverlayEnabled === "boolean"
        ? partial.canvasOverlayEnabled
        : current.canvasOverlayEnabled,
    canvasOverlayIntervalMs:
      typeof partial.canvasOverlayIntervalMs === "number" && partial.canvasOverlayIntervalMs >= 500
        ? Math.min(10000, Math.round(partial.canvasOverlayIntervalMs))
        : current.canvasOverlayIntervalMs,
    customBlockSelectors: Array.isArray(partial.customBlockSelectors)
      ? partial.customBlockSelectors
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : current.customBlockSelectors,
    lastTicketId:
      typeof partial.lastTicketId === "string"
        ? partial.lastTicketId.trim() || "general"
        : current.lastTicketId,
    seededDefaults: [...DEFAULT_ALLOWED_PATTERNS]
  };
  await chrome.storage.local.set({ [CONFIG_KEY]: next });
  return next;
}

export async function loadStats(): Promise<LocalUsageStats> {
  const currentWeek = getIsoWeekKey();
  const data = await chrome.storage.local.get(STATS_KEY);
  const stored = data[STATS_KEY] as Partial<LocalUsageStats> | undefined;

  if (!stored) {
    return {
      weekKey: currentWeek,
      weeklyScreenshots: 0,
      weeklyBundles: 0,
      weeklyReplays: 0,
      totalScreenshots: 0,
      totalBundles: 0,
      totalReplays: 0
    };
  }

  const sameWeek = stored.weekKey === currentWeek;
  return {
    weekKey: currentWeek,
    weeklyScreenshots: sameWeek ? stored.weeklyScreenshots ?? 0 : 0,
    weeklyBundles: sameWeek ? stored.weeklyBundles ?? 0 : 0,
    weeklyReplays: sameWeek ? stored.weeklyReplays ?? 0 : 0,
    totalScreenshots: stored.totalScreenshots ?? 0,
    totalBundles: stored.totalBundles ?? 0,
    totalReplays: stored.totalReplays ?? 0
  };
}

export async function incrementStat(
  kind: "screenshot" | "bundle" | "replay"
): Promise<LocalUsageStats> {
  const stats = await loadStats();
  if (kind === "screenshot") {
    stats.weeklyScreenshots += 1;
    stats.totalScreenshots += 1;
  } else if (kind === "replay") {
    stats.weeklyReplays += 1;
    stats.totalReplays += 1;
  } else {
    stats.weeklyBundles += 1;
    stats.totalBundles += 1;
  }
  await chrome.storage.local.set({ [STATS_KEY]: stats });
  return stats;
}
