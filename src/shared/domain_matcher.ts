/**
 * Chrome MV3 match pattern normalization, validation, and URL matching helpers.
 *
 * Chrome match pattern rules:
 *   <scheme>://<host><path>
 *   - scheme: "*", "http", or "https"
 *   - host: "*", "*.example.com", or "example.com" (NO trailing wildcard like "*.example.*")
 *   - path: must start with "/" (usually "/*")
 */

export const DEFAULT_ALLOWED_PATTERNS: string[] = [
  "*://localhost/*",
  "*://127.0.0.1/*"
];

const VALID_MATCH_PATTERN_RE =
  /^(\*|https?):\/\/(\*|\*\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*|\[[0-9a-fA-F:]+\])(\/.*)$/;

/**
 * Validates whether a string is a legal Chrome MV3 match pattern.
 */
export function isValidChromeMatchPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  return VALID_MATCH_PATTERN_RE.test(trimmed);
}

/**
 * Normalizes user input (such as "staging.example.com", "*.example.com",
 * "https://app.example.com/dashboard", or "*://*.example.com/*") into a valid
 * Chrome MV3 match pattern. Returns null if the input cannot be converted.
 */
export function normalizeToMatchPattern(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;

  if (isValidChromeMatchPattern(raw)) {
    return raw;
  }

  // If user pasted a full URL with scheme (e.g. https://staging.example.com:8080/app)
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const scheme =
        u.hostname === "localhost" || u.hostname === "127.0.0.1"
          ? "*"
          : "*";
      const candidate = `${scheme}://${u.hostname}/*`;
      return isValidChromeMatchPattern(candidate) ? candidate : null;
    } catch {
      return null;
    }
  }

  // Bare hostname or wildcard hostname like "staging.example.com" or "*.example.com"
  const hostOnly = raw.replace(/\/.*$/, "").replace(/:\d+$/, "");
  const candidate = `*://${hostOnly}/*`;

  return isValidChromeMatchPattern(candidate) ? candidate : null;
}

/**
 * Builds a Chrome MV3 match pattern for the given tab URL's hostname.
 */
export function patternForUrl(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return null;
    }
    const candidate = `*://${u.hostname}/*`;
    return isValidChromeMatchPattern(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a URL matches a single Chrome MV3 match pattern.
 */
export function matchesPattern(urlStr: string, pattern: string): boolean {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }

  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return false;
  }

  const m = VALID_MATCH_PATTERN_RE.exec(pattern.trim());
  if (!m) return false;

  const [, scheme, hostPat, pathPat] = m;
  const urlScheme = u.protocol.replace(":", "");
  if (scheme !== "*" && scheme !== urlScheme) {
    return false;
  }

  const hostname = u.hostname.toLowerCase();
  const patHost = hostPat.toLowerCase();

  if (patHost === "*") {
    // matches any host
  } else if (patHost.startsWith("*.")) {
    const base = patHost.slice(2);
    if (hostname !== base && !hostname.endsWith(`.${base}`)) {
      return false;
    }
  } else if (hostname !== patHost) {
    return false;
  }

  if (pathPat === "/*") {
    return true;
  }

  const regexStr =
    "^" +
    pathPat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") +
    "$";
  return new RegExp(regexStr).test(u.pathname + u.search);
}

/**
 * Checks whether a URL matches any pattern in the allowlist.
 */
export function isUrlAllowed(urlStr: string, patterns: string[]): boolean {
  return patterns.some((p) => matchesPattern(urlStr, p));
}
