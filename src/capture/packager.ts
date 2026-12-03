import { DEFAULT_REDACT_OPTIONS, redactEvidenceSnapshot } from "../redact/whitelist";
import type { EvidenceSnapshot } from "../shared/types";
import {
  formatAllRedactedCurls,
  formatJiraMarkdown,
  type JiraFormatOptions
} from "./jira_formatter";
import { createZip, uint8ToBase64, type ZipEntryInput } from "./zip";

export interface EvidenceBundleOptions extends JiraFormatOptions {
  /** Optional offline 4-track synchronized Time Machine HTML to include as replay.html */
  replayHtml?: string;
}

export interface EvidenceBundleResult {
  zipBytes: Uint8Array;
  zipDataUrl: string;
  reportMarkdown: string;
  redactedSnapshot: EvidenceSnapshot;
}

/**
 * Builds the self-contained evidence ZIP bundle containing:
 *   - replay.html (when provided — 4-track synchronized offline Time Machine player)
 *   - screenshot.png (watermarked)
 *   - evidence.json (strictly redacted HTTP / WS / Console)
 *   - jira.md (ready-to-paste Jira reproduction ticket)
 *   - requests.curl.txt (all redacted cURL commands)
 */
export function buildEvidenceBundle(
  rawSnapshot: EvidenceSnapshot,
  watermarkedPngBytes: Uint8Array,
  options: EvidenceBundleOptions = DEFAULT_REDACT_OPTIONS
): EvidenceBundleResult {
  const { rrwebEvents: _omitRrweb, ...cleanRaw } = rawSnapshot;
  const redactedSnapshot = redactEvidenceSnapshot(cleanRaw, options);
  const reportMarkdown = formatJiraMarkdown(redactedSnapshot, options);
  const curlsTxt = formatAllRedactedCurls(redactedSnapshot, options);
  const evidenceJson = JSON.stringify(redactedSnapshot, null, 2);

  const mtime = new Date(redactedSnapshot.capturedAtMs);
  const entries: ZipEntryInput[] = [];
  if (options.replayHtml) {
    entries.push({ name: "replay.html", data: options.replayHtml, mtime });
  }
  entries.push(
    { name: "screenshot.png", data: watermarkedPngBytes, mtime },
    { name: "evidence.json", data: evidenceJson, mtime },
    { name: "jira.md", data: reportMarkdown, mtime },
    { name: "requests.curl.txt", data: curlsTxt, mtime }
  );

  const zipBytes = createZip(entries);
  const zipDataUrl = `data:application/zip;base64,${uint8ToBase64(zipBytes)}`;

  return {
    zipBytes,
    zipDataUrl,
    reportMarkdown,
    redactedSnapshot
  };
}
