import type {
  ConsoleRecord,
  EvidenceSnapshot,
  HttpRecord,
  RedactOptions,
  WsFrameRecord
} from "../shared/types";

/**
 * Strict HTTP Header allowlist (NEVER use a blacklist for headers).
 * Any header not in this set is unconditionally replaced with "[REDACTED_HEADER]".
 */
export const ALLOWED_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "accept",
  "accept-language",
  "x-request-id",
  "x-trace-id",
  "traceparent",
  "date",
  "cache-control",
  "user-agent",
  "cf-ray",
  "content-length"
]);

/**
 * Exact sensitive JSON/Query key names after normalization (lowercase, strip `-` and `_`).
 */
const EXACT_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "token",
  "key",
  "secret",
  "password",
  "passwd",
  "pwd",
  "authorization",
  "auth",
  "cookie",
  "cookies",
  "signature",
  "sig",
  "privkey",
  "privatekey",
  "seed",
  "mnemonic",
  "otp",
  "totp",
  "pin",
  "phone",
  "mobile",
  "email",
  "jwt",
  "bearer",
  "session",
  "sessionid",
  "apikey",
  "apisecret",
  "passphrase"
]);

/**
 * Compound sensitive key substrings after normalization (lowercase, strip `-` and `_`).
 * Curated to avoid false positives on diagnostic business fields such as:
 * code, errCode, message, status, orderId, symbol, baseToken, quoteToken,
 * tokenSymbol, tokenAddress, contractAddress, tokenDecimals.
 */
const COMPOUND_SENSITIVE_SUBSTRINGS: readonly string[] = [
  "secret",
  "password",
  "passwd",
  "privatekey",
  "privkey",
  "apikey",
  "authorization",
  "cookie",
  "mnemonic",
  "seedphrase",
  "accesstoken",
  "refreshtoken",
  "authtoken",
  "idtoken",
  "sessiontoken",
  "apitoken",
  "bearertoken",
  "csrftoken",
  "jwttoken",
  "verifycode",
  "smscode",
  "emailcode",
  "authcode",
  "captcha",
  "otpcode"
];

/**
 * Public on-chain contract/asset address keys whose 40-hex 0x value should not be treated
 * as a personal user wallet address (64-hex private keys and JWTs are still scanned).
 */
const PUBLIC_CONTRACT_ADDRESS_KEYS: ReadonlySet<string> = new Set([
  "tokenaddress",
  "contractaddress"
]);

// Value-level fallback patterns
const HEX_PRIVKEY_RE = /(?<![a-fA-F0-9])0x[a-fA-F0-9]{64}(?![a-fA-F0-9])/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const EMAIL_RE = /\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
// China mainland 11-digit mobile numbers with optional +86 / 86 prefix
const PHONE_RE = /(?<!\d)(\+?86[\s-]?)?(1[3-9]\d)(\d{4})(\d{4})(?!\d)/g;
// 0x 40-hex Ethereum/EVM wallet address (must run after 64-hex privkey check)
const WALLET_ADDR_RE = /(?<![a-fA-F0-9])(0x[a-fA-F0-9]{4})[a-fA-F0-9]{32}([a-fA-F0-9]{4})(?![a-fA-F0-9])/g;

export const DEFAULT_REDACT_OPTIONS: RedactOptions = {
  maskWalletAddress: true
};

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

export function isSensitiveKey(key: string): boolean {
  const norm = normalizeKey(key);
  if (!norm) return false;
  if (EXACT_SENSITIVE_KEYS.has(norm)) {
    return true;
  }
  for (const sub of COMPOUND_SENSITIVE_SUBSTRINGS) {
    if (norm.includes(sub)) {
      return true;
    }
  }
  return false;
}

export function maskEmailValue(localPart: string, domain: string): string {
  const prefix = localPart.length >= 2 ? localPart.slice(0, 2) : localPart.slice(0, 1);
  return `${prefix}***@${domain}`;
}

export function maskWalletValue(address: string): string {
  if (/^0x[a-fA-F0-9]{40}$/.test(address)) {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  }
  return address;
}

/**
 * Value-level fallback redaction for arbitrary strings.
 */
export function redactString(
  input: string,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): string {
  if (!input) return input;

  let out = input;
  // 1. 64-hex private key
  out = out.replace(HEX_PRIVKEY_RE, "[REDACTED_PRIVKEY]");
  // 2. JWT
  out = out.replace(JWT_RE, "[REDACTED_JWT]");
  // 3. Bearer token
  out = out.replace(BEARER_RE, "$1 [REDACTED]");
  // 4. Email partial masking
  out = out.replace(EMAIL_RE, (_m, local: string, domain: string) =>
    maskEmailValue(local, domain)
  );
  // 5. Phone partial masking
  out = out.replace(
    PHONE_RE,
    (_m, cc: string | undefined, p1: string, _mid: string, p2: string) =>
      `${cc ?? ""}${p1}****${p2}`
  );
  // 6. Inline sensitive URL query parameters inside plain text / stack traces
  out = out.replace(
    /([?&])([a-zA-Z0-9_-]+)=([^&#\s)"'<>]+)/g,
    (full, sep: string, key: string, val: string) => {
      if (!isSensitiveKey(key)) return full;
      // Preserve trailing :line:col in stack frames if present
      const lineColMatch = /(:\d+:\d+)$/.exec(val);
      const suffix = lineColMatch ? lineColMatch[1] : "";
      return `${sep}${key}=[REDACTED]${suffix}`;
    }
  );
  // 7. 0x 40-hex wallet address (configurable, default on)
  if (options.maskWalletAddress) {
    out = out.replace(WALLET_ADDR_RE, "$1...$2");
  }

  return out;
}

/**
 * Strict allowlist header redaction.
 * Every header not in ALLOWED_HEADERS is replaced with "[REDACTED_HEADER]".
 * Allowed headers still go through value-level fallback scanning.
 */
export function redactHeaders(
  raw: Record<string, string> | undefined,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;

  for (const [k, v] of Object.entries(raw)) {
    if (ALLOWED_HEADERS.has(k.toLowerCase())) {
      out[k] = redactString(String(v), options);
    } else {
      out[k] = "[REDACTED_HEADER]";
    }
  }
  return out;
}

/**
 * Recursively redacts any JSON-compatible value (object, array, primitive).
 */
export function redactJsonValue(
  value: unknown,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS,
  parentKey?: string
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    const normParent = parentKey ? normalizeKey(parentKey) : "";
    if (normParent && PUBLIC_CONTRACT_ADDRESS_KEYS.has(normParent)) {
      // Preserve public token/contract addresses verbatim, while still blocking privkeys/JWTs/Bearer
      return redactString(value, { maskWalletAddress: false });
    }
    return redactString(value, options);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, options));
  }

  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k)) {
        out[k] = redactSensitiveFieldValue(k, v);
      } else {
        out[k] = redactJsonValue(v, options, k);
      }
    }
    return out;
  }

  return String(value);
}

function redactSensitiveFieldValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  const norm = normalizeKey(key);
  if (typeof value === "string") {
    if (norm === "email" && EMAIL_RE.test(value)) {
      EMAIL_RE.lastIndex = 0;
      return value.replace(EMAIL_RE, (_m, local: string, domain: string) =>
        maskEmailValue(local, domain)
      );
    }
    if ((norm === "phone" || norm === "mobile") && PHONE_RE.test(value)) {
      PHONE_RE.lastIndex = 0;
      return value.replace(
        PHONE_RE,
        (_m, cc: string | undefined, p1: string, _mid: string, p2: string) =>
          `${cc ?? ""}${p1}****${p2}`
      );
    }
  }
  return "[REDACTED]";
}

/**
 * Redacts URL query parameters, embedded basic-auth credentials, and sensitive path segments.
 */
export function redactUrl(
  rawUrl: string,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): string {
  if (!rawUrl) return rawUrl;

  try {
    const isRelative = !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrl);
    const parsed = new URL(rawUrl, isRelative ? "https://placeholder.local" : undefined);

    if (parsed.username) {
      parsed.username = "REDACTED";
    }
    if (parsed.password) {
      parsed.password = "REDACTED";
    }

    // Redact query parameters
    const params = Array.from(parsed.searchParams.entries());
    if (params.length > 0) {
      const nextParams = new URLSearchParams();
      for (const [k, v] of params) {
        if (isSensitiveKey(k)) {
          const masked = redactSensitiveFieldValue(k, v);
          nextParams.append(k, typeof masked === "string" ? masked : "[REDACTED]");
        } else {
          nextParams.append(k, redactString(v, options));
        }
      }
      parsed.search = nextParams.toString();
    }

    // Redact path and hash values
    parsed.pathname = redactString(parsed.pathname, options);
    if (parsed.hash) {
      parsed.hash = redactString(parsed.hash, options);
    }

    if (isRelative) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return parsed.toString();
  } catch {
    return redactString(rawUrl, options);
  }
}

/**
 * Redacts a request/response or WebSocket text body (JSON, form-urlencoded, or plain text).
 */
export function redactBody(
  rawBody: string | undefined,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS,
  contentType?: string
): string | undefined {
  if (rawBody === undefined || rawBody === "") {
    return rawBody;
  }

  const trimmed = rawBody.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const redacted = redactJsonValue(parsed, options);
      return JSON.stringify(redacted);
    } catch {
      // Fall through to string/form redaction
    }
  }

  // Handle application/x-www-form-urlencoded
  if (contentType && contentType.toLowerCase().includes("application/x-www-form-urlencoded")) {
    try {
      const params = new URLSearchParams(rawBody);
      const next = new URLSearchParams();
      for (const [k, v] of params.entries()) {
        if (isSensitiveKey(k)) {
          const masked = redactSensitiveFieldValue(k, v);
          next.append(k, typeof masked === "string" ? masked : "[REDACTED]");
        } else {
          next.append(k, redactString(v, options));
        }
      }
      return next.toString();
    } catch {
      // Fall through
    }
  }

  return redactString(rawBody, options);
}

/**
 * Redacts an HttpRecord in full (URL, headers, request/response bodies, error message).
 */
export function redactHttpRecord(
  record: HttpRecord,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): HttpRecord {
  const reqCt = findHeaderValue(record.requestHeaders, "content-type");
  const resCt = findHeaderValue(record.responseHeaders, "content-type");

  return {
    ...record,
    url: redactUrl(record.url, options),
    requestHeaders: redactHeaders(record.requestHeaders, options),
    requestBody: redactBody(record.requestBody, options, reqCt),
    responseHeaders: redactHeaders(record.responseHeaders, options),
    responseBody: redactBody(record.responseBody, options, resCt),
    error: record.error ? redactString(record.error, options) : undefined
  };
}

/**
 * Redacts a WebSocket frame record.
 */
export function redactWsFrame(
  frame: WsFrameRecord,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): WsFrameRecord {
  return {
    ...frame,
    url: redactUrl(frame.url, options),
    payload: redactBody(frame.payload, options),
    reason: frame.reason ? redactString(frame.reason, options) : undefined
  };
}

/**
 * Redacts a Console / Error record.
 */
export function redactConsoleRecord(
  record: ConsoleRecord,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): ConsoleRecord {
  return {
    ...record,
    message: redactString(record.message, options),
    stack: record.stack ? redactString(record.stack, options) : undefined,
    source: record.source ? redactUrl(record.source, options) : undefined
  };
}

/**
 * Redacts a captured key user ActionRecord.
 */
export function redactActionRecord(
  record: NonNullable<EvidenceSnapshot["actions"]>[number],
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): NonNullable<EvidenceSnapshot["actions"]>[number] {
  return {
    ...record,
    ...(record.target
      ? {
          target: {
            ...record.target,
            ...(record.target.id ? { id: redactString(record.target.id, options) } : {}),
            ...(record.target.testId ? { testId: redactString(record.target.testId, options) } : {}),
            ...(record.target.name ? { name: redactString(record.target.name, options) } : {}),
            ...(record.target.label ? { label: redactString(record.target.label, options) } : {}),
            ...(record.target.selector ? { selector: redactString(record.target.selector, options) } : {})
          }
        }
      : {}),
    ...(record.value !== undefined ? { value: redactString(record.value, options) } : {}),
    ...(record.url !== undefined ? { url: redactUrl(record.url, options) } : {}),
    ...(record.detail !== undefined ? { detail: redactString(record.detail, options) } : {})
  };
}

/**
 * Redacts an entire EvidenceSnapshot before export or clipboard copy.
 */
export function redactEvidenceSnapshot(
  snapshot: EvidenceSnapshot,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS
): EvidenceSnapshot {
  return {
    ...snapshot,
    page: {
      ...snapshot.page,
      url: redactUrl(snapshot.page.url, options),
      pathname: redactString(snapshot.page.pathname, options),
      title: redactString(snapshot.page.title, options)
    },
    http: snapshot.http.map((r) => redactHttpRecord(r, options)),
    ws: snapshot.ws.map((f) => redactWsFrame(f, options)),
    console: snapshot.console.map((c) => redactConsoleRecord(c, options)),
    ...(Array.isArray(snapshot.steps)
      ? {
          steps: snapshot.steps.map((s) => ({
            ...s,
            title: redactString(s.title, options),
            detail: s.detail ? redactString(s.detail, options) : undefined
          }))
        }
      : {}),
    ...(Array.isArray(snapshot.actions)
      ? {
          actions: snapshot.actions.map((a) => redactActionRecord(a, options))
        }
      : {})
  };
}

/**
 * Escapes a string for safe single-quoted POSIX shell usage.
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Generates a zero-credential-leak cURL command from an HttpRecord.
 * Always applies strict redaction first so callers cannot accidentally leak raw secrets.
 */
export function buildRedactedCurl(
  record: HttpRecord,
  options: RedactOptions = DEFAULT_REDACT_OPTIONS,
  baseOrigin?: string
): string {
  const safe = redactHttpRecord(record, options);
  let targetUrl = safe.url;
  if (
    baseOrigin &&
    targetUrl &&
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(targetUrl)
  ) {
    try {
      targetUrl = new URL(targetUrl, baseOrigin).href;
    } catch {
      // Keep original URL on parse failure
    }
  }

  const lines: string[] = [
    `curl -X ${safe.method.toUpperCase()} ${shellQuote(targetUrl)}`
  ];

  for (const [k, v] of Object.entries(safe.requestHeaders)) {
    lines.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  }

  if (safe.requestBody !== undefined && safe.requestBody !== "") {
    lines.push(`--data-raw ${shellQuote(safe.requestBody)}`);
  }

  return lines.join(" \\\n  ");
}

function findHeaderValue(
  headers: Record<string, string> | undefined,
  targetLower: string
): string | undefined {
  if (!headers) return undefined;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower) {
      return v;
    }
  }
  return undefined;
}
