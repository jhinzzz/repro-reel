import { redactString, redactUrl } from "../redact/whitelist";
import type { MonotonicClock } from "../shared/timeline";
import type { ActionKind, ActionRecord, ActionTargetMeta } from "../shared/types";

const INGEST_REDACT_OPTS = { maskWalletAddress: false } as const;

const KEY_ACTION_KEYS = new Set([
  "Enter",
  "Escape",
  "Tab",
  " ",
  "Spacebar",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  "Delete"
]);

const SENSITIVE_INPUT_TYPES = new Set([
  "password",
  "hidden"
]);

const SENSITIVE_FIELD_RE = /pass|pwd|secret|token|mnemonic|seed|private|privkey|otp|pin|cvv|code|auth/i;

export interface ActionCaptureOptions {
  clock: MonotonicClock;
  isDisabled: () => boolean;
  onAction: (action: ActionRecord) => void;
  /** Coalescing window for continuous input events on the same element (default: 350ms) */
  inputCoalesceMs?: number;
  /** Window to detect suppressed clicks after pointerdown (default: 140ms) */
  pointerFallbackMs?: number;
}

export interface ActionCaptureController {
  flushPending(): void;
  dispose(): void;
}

let actionIdCounter = 0;
function nextActionId(): string {
  actionIdCounter += 1;
  return `act-${Date.now().toString(36)}-${actionIdCounter}`;
}

function isSensitiveInputElement(el: Element): boolean {
  const tag = el.tagName?.toLowerCase();
  if (tag !== "input" && tag !== "textarea") return false;
  const inputType = (el.getAttribute("type") || "").toLowerCase();
  if (SENSITIVE_INPUT_TYPES.has(inputType)) return true;
  const hay = [
    el.getAttribute("name") || "",
    el.id || "",
    el.getAttribute("autocomplete") || "",
    el.getAttribute("aria-label") || "",
    el.getAttribute("placeholder") || ""
  ].join(" ");
  return SENSITIVE_FIELD_RE.test(hay);
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

function buildCompactSelector(el: Element): string {
  const tag = (el.tagName || "unknown").toLowerCase();
  const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id") || el.getAttribute("data-qa");
  if (testId) return `${tag}[data-testid="${testId.slice(0, 60)}"]`;
  if (el.id) return `${tag}#${el.id.slice(0, 60)}`;
  const name = el.getAttribute("name");
  if (name) return `${tag}[name="${name.slice(0, 40)}"]`;
  const role = el.getAttribute("role");
  if (role) return `${tag}[role="${role.slice(0, 30)}"]`;
  const cls =
    typeof el.className === "string"
      ? el.className
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .join(".")
      : "";
  return cls ? `${tag}.${cls.slice(0, 60)}` : tag;
}

function extractTargetElement(event: Event): { el: Element | null; inShadowDom: boolean } {
  let inShadowDom = false;
  try {
    if (typeof event.composedPath === "function") {
      const path = event.composedPath();
      for (const node of path) {
        if (
          (typeof ShadowRoot !== "undefined" && node instanceof ShadowRoot) ||
          (node && typeof node === "object" && (node as Node).nodeType === 11 && "host" in node)
        ) {
          inShadowDom = true;
          break;
        }
      }
      for (const node of path) {
        if (node && typeof node === "object" && (node as Node).nodeType === 1) {
          return { el: node as Element, inShadowDom };
        }
      }
    }
  } catch {
    // Fallback to event.target
  }

  const t = event.target;
  if (t && typeof t === "object" && (t as Node).nodeType === 1) {
    return { el: t as Element, inShadowDom };
  }
  if (t && typeof t === "object" && (t as Node).parentElement) {
    return { el: (t as Node).parentElement, inShadowDom };
  }
  return { el: null, inShadowDom };
}

function describeTarget(
  el: Element | null,
  inShadowDom: boolean,
  inIframe: boolean
): ActionTargetMeta | undefined {
  if (!el) return undefined;
  const tag = (el.tagName || "unknown").toLowerCase();
  const id = el.id ? redactString(el.id.slice(0, 80), INGEST_REDACT_OPTS) : undefined;
  const role = el.getAttribute("role") || undefined;
  const rawTestId =
    el.getAttribute("data-testid") ||
    el.getAttribute("data-test-id") ||
    el.getAttribute("data-qa") ||
    undefined;
  const testId = rawTestId ? redactString(rawTestId.slice(0, 80), INGEST_REDACT_OPTS) : undefined;
  const rawName = el.getAttribute("name") || undefined;
  const name = rawName ? redactString(rawName.slice(0, 80), INGEST_REDACT_OPTS) : undefined;
  const type = el.getAttribute("type") || undefined;

  let rawLabel =
    el.getAttribute("aria-label") ||
    el.getAttribute("title") ||
    el.getAttribute("placeholder") ||
    "";
  if (!rawLabel && tag !== "input" && tag !== "textarea" && tag !== "select") {
    rawLabel = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }
  const label = rawLabel ? redactString(rawLabel, INGEST_REDACT_OPTS) : undefined;
  const selector = redactString(buildCompactSelector(el), INGEST_REDACT_OPTS);

  return {
    tag,
    ...(id ? { id } : {}),
    ...(role ? { role } : {}),
    ...(testId ? { testId } : {}),
    ...(name ? { name } : {}),
    ...(type ? { type } : {}),
    ...(label ? { label } : {}),
    selector,
    ...(inShadowDom ? { inShadowDom: true } : {}),
    ...(inIframe ? { inIframe: true } : {})
  };
}

function summarizeInputValue(el: Element): string {
  if (isSensitiveInputElement(el)) {
    return "[MASKED]";
  }
  const tag = el.tagName?.toLowerCase();
  if (tag === "input") {
    const input = el as HTMLInputElement;
    if (input.type === "checkbox" || input.type === "radio") {
      return input.checked ? "checked" : "unchecked";
    }
    if (input.type === "file") {
      return `[files:${input.files?.length ?? 0}]`;
    }
    return redactString(String(input.value ?? "").slice(0, 120), INGEST_REDACT_OPTS);
  }
  if (tag === "textarea") {
    return redactString(String((el as HTMLTextAreaElement).value ?? "").slice(0, 120), INGEST_REDACT_OPTS);
  }
  if (tag === "select") {
    return redactString(String((el as HTMLSelectElement).value ?? "").slice(0, 120), INGEST_REDACT_OPTS);
  }
  if ((el as HTMLElement).isContentEditable) {
    return redactString(String(el.textContent ?? "").slice(0, 120), INGEST_REDACT_OPTS);
  }
  return "";
}

/**
 * Installs capture-phase key user operation listeners on `win` (and accessible
 * same-origin iframes, including dynamically mounted ones).
 *
 * Guarantees:
 * - Capture phase (`{ capture: true, passive: true }`) immune to `stopPropagation()`
 *   and `stopImmediatePropagation()` in host app target/bubble handlers.
 * - Shadow DOM innermost target resolution via `composedPath()`.
 * - Same-origin iframe auto-attachment (e.g. TradingView chart toolbars).
 * - Pointerdown fallback when custom widgets prevent/swallow `click` or unmount on press.
 * - Coalesced `input` recording with immediate flush on `change`/`blur`/`submit`/`Enter`/unload.
 * - SPA route navigation capture (`pushState`/`replaceState`/`popstate`/`hashchange`).
 * - Strict ingest-time redaction & masking of sensitive inputs.
 */
export function installActionCapture(
  win: Window,
  opts: ActionCaptureOptions
): ActionCaptureController {
  const inputCoalesceMs = opts.inputCoalesceMs ?? 350;
  const pointerFallbackMs = opts.pointerFallbackMs ?? 140;

  let disposed = false;
  const cleanups: Array<() => void> = [];
  const attachedDocs = new WeakSet<Document>();

  // Pending coalesced input state
  let pendingInput: {
    el: Element;
    inShadowDom: boolean;
    inIframe: boolean;
    value: string;
    wallTs: number;
    perfTs: number;
    seq: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  // Pending pointerdown fallback state (emitted if no click follows within pointerFallbackMs)
  let pendingPointer: {
    el: Element | null;
    inShadowDom: boolean;
    inIframe: boolean;
    x?: number;
    y?: number;
    wallTs: number;
    perfTs: number;
    seq: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  let lastEmittedSeq = 0;

  const emitAction = (
    kind: ActionKind,
    sample: { wallTs: number; perfTs: number; seq: number },
    extra: Omit<ActionRecord, "id" | "kind" | "ts" | "wallTs" | "seq"> = {}
  ): void => {
    if (disposed || opts.isDisabled()) return;
    if (sample.seq > lastEmittedSeq) {
      lastEmittedSeq = sample.seq;
    }
    const record: ActionRecord = {
      id: nextActionId(),
      kind,
      ts: sample.perfTs,
      wallTs: sample.wallTs,
      seq: sample.seq,
      ...extra
    };
    try {
      opts.onAction(record);
    } catch {
      // Never break host page
    }
  };

  const flushPendingInput = (): void => {
    if (!pendingInput) return;
    const cur = pendingInput;
    pendingInput = null;
    clearTimeout(cur.timer);
    emitAction(
      "input",
      { wallTs: cur.wallTs, perfTs: cur.perfTs, seq: cur.seq },
      {
        target: describeTarget(cur.el, cur.inShadowDom, cur.inIframe),
        value: cur.value
      }
    );
  };

  const cancelPendingPointer = (): void => {
    if (!pendingPointer) return;
    clearTimeout(pendingPointer.timer);
    pendingPointer = null;
  };

  const flushPendingPointer = (): void => {
    if (!pendingPointer) return;
    const cur = pendingPointer;
    pendingPointer = null;
    clearTimeout(cur.timer);
    emitAction(
      "pointerdown",
      { wallTs: cur.wallTs, perfTs: cur.perfTs, seq: cur.seq },
      {
        target: describeTarget(cur.el, cur.inShadowDom, cur.inIframe),
        ...(cur.x !== undefined ? { x: cur.x } : {}),
        ...(cur.y !== undefined ? { y: cur.y } : {})
      }
    );
  };

  const flushPending = (): void => {
    if (pendingInput && pendingPointer) {
      if (pendingPointer.seq < pendingInput.seq) {
        flushPendingPointer();
        flushPendingInput();
      } else {
        flushPendingInput();
        flushPendingPointer();
      }
      return;
    }
    flushPendingInput();
    flushPendingPointer();
  };

  const attachTargetWindow = (targetWin: Window, targetDoc: Document | null, inIframe: boolean): void => {
    if (!targetDoc || attachedDocs.has(targetDoc)) return;
    attachedDocs.add(targetDoc);

    const listen = (
      target: EventTarget,
      type: string,
      handler: EventListener,
      capture = true
    ) => {
      try {
        target.addEventListener(type, handler, { capture, passive: true });
        cleanups.push(() => {
          try {
            target.removeEventListener(type, handler, { capture });
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore
      }
    };

    listen(targetWin, "pointerdown", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const pe = ev as PointerEvent;
      if (typeof pe.button === "number" && pe.button !== 0 && pe.button !== 2) return;
      const { el, inShadowDom } = extractTargetElement(ev);
      // Flush any previous unconsumed pointerdown immediately so rapid taps are never lost
      if (pendingPointer) {
        flushPendingPointer();
      }
      const sample = opts.clock.now();
      const x = typeof pe.clientX === "number" ? Math.round(pe.clientX) : undefined;
      const y = typeof pe.clientY === "number" ? Math.round(pe.clientY) : undefined;
      const timer = setTimeout(() => {
        flushPendingPointer();
      }, pointerFallbackMs);
      pendingPointer = {
        el,
        inShadowDom,
        inIframe,
        x,
        y,
        wallTs: sample.wallTs,
        perfTs: sample.perfTs,
        seq: sample.seq,
        timer
      };
    });

    listen(targetWin, "click", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const me = ev as MouseEvent;
      const { el, inShadowDom } = extractTargetElement(ev);
      if (pendingInput && pendingInput.el !== el) {
        flushPendingInput();
      }
      // Consume matching pointerdown fallback so normal clicks don't duplicate
      const matchedPointer = pendingPointer;
      cancelPendingPointer();
      const sample =
        matchedPointer && matchedPointer.seq > lastEmittedSeq
          ? { wallTs: matchedPointer.wallTs, perfTs: matchedPointer.perfTs, seq: matchedPointer.seq }
          : opts.clock.now();
      emitAction("click", sample, {
        target: describeTarget(el, inShadowDom, inIframe),
        ...(typeof me.clientX === "number" ? { x: Math.round(me.clientX) } : {}),
        ...(typeof me.clientY === "number" ? { y: Math.round(me.clientY) } : {})
      });
    });

    listen(targetWin, "dblclick", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const me = ev as MouseEvent;
      const { el, inShadowDom } = extractTargetElement(ev);
      const sample = opts.clock.now();
      emitAction("dblclick", sample, {
        target: describeTarget(el, inShadowDom, inIframe),
        ...(typeof me.clientX === "number" ? { x: Math.round(me.clientX) } : {}),
        ...(typeof me.clientY === "number" ? { y: Math.round(me.clientY) } : {})
      });
    });

    listen(targetWin, "keydown", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const ke = ev as KeyboardEvent;
      const hasModifier = Boolean(ke.ctrlKey || ke.metaKey || ke.altKey);
      const isKeyAction = KEY_ACTION_KEYS.has(ke.key) || (hasModifier && ke.key.length === 1);
      if (!isKeyAction) return;

      const { el, inShadowDom } = extractTargetElement(ev);
      // Avoid noisy typing space/backspace/arrows inside text fields; keep Enter/Escape/Tab/shortcuts
      if (
        isEditableElement(el) &&
        !hasModifier &&
        ke.key !== "Enter" &&
        ke.key !== "Escape" &&
        ke.key !== "Tab"
      ) {
        return;
      }

      flushPendingInput();

      const mods: string[] = [];
      if (ke.ctrlKey) mods.push("Ctrl");
      if (ke.metaKey) mods.push("Meta");
      if (ke.altKey) mods.push("Alt");
      if (ke.shiftKey && (hasModifier || ke.key === "Tab")) mods.push("Shift");
      const keyLabel = mods.length > 0 ? `${mods.join("+")}+${ke.key}` : ke.key;

      const sample = opts.clock.now();
      emitAction("keydown", sample, {
        target: describeTarget(el, inShadowDom, inIframe),
        key: keyLabel
      });
    });

    listen(targetWin, "input", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const { el, inShadowDom } = extractTargetElement(ev);
      if (!el) return;
      const value = summarizeInputValue(el);

      if (pendingInput && pendingInput.el !== el) {
        flushPendingInput();
      }

      if (pendingInput && pendingInput.el === el) {
        clearTimeout(pendingInput.timer);
        pendingInput.value = value;
        pendingInput.timer = setTimeout(() => flushPendingInput(), inputCoalesceMs);
      } else {
        const sample = opts.clock.now();
        pendingInput = {
          el,
          inShadowDom,
          inIframe,
          value,
          wallTs: sample.wallTs,
          perfTs: sample.perfTs,
          seq: sample.seq,
          timer: setTimeout(() => flushPendingInput(), inputCoalesceMs)
        };
      }
    });

    listen(targetWin, "change", (ev) => {
      if (disposed || opts.isDisabled()) return;
      const { el, inShadowDom } = extractTargetElement(ev);
      if (!el) return;
      if (pendingInput && pendingInput.el === el) {
        clearTimeout(pendingInput.timer);
        pendingInput = null;
      } else {
        flushPendingInput();
      }
      const sample = opts.clock.now();
      emitAction("change", sample, {
        target: describeTarget(el, inShadowDom, inIframe),
        value: summarizeInputValue(el)
      });
    });

    listen(targetWin, "submit", (ev) => {
      if (disposed || opts.isDisabled()) return;
      flushPendingInput();
      const { el, inShadowDom } = extractTargetElement(ev);
      const sample = opts.clock.now();
      emitAction("submit", sample, {
        target: describeTarget(el, inShadowDom, inIframe)
      });
    });

    listen(targetWin, "blur", () => {
      if (pendingInput) {
        flushPendingInput();
      }
    });

    // Touch fallback if PointerEvent is unavailable
    if (typeof (targetWin as unknown as { PointerEvent?: unknown }).PointerEvent === "undefined") {
      listen(targetWin, "touchstart", (ev) => {
        if (disposed || opts.isDisabled()) return;
        const { el, inShadowDom } = extractTargetElement(ev);
        const sample = opts.clock.now();
        emitAction("touchstart", sample, {
          target: describeTarget(el, inShadowDom, inIframe)
        });
      });
    }
  };

  const tryAttachIframe = (ifr: HTMLIFrameElement): void => {
    try {
      const subWin = ifr.contentWindow;
      const subDoc = ifr.contentDocument;
      if (subWin && subDoc) {
        attachTargetWindow(subWin, subDoc, true);
      }
    } catch {
      // Cross-origin iframe — safely ignored
    }
  };

  // 1. Attach main window
  attachTargetWindow(win, win.document ?? null, false);

  // 2. Attach existing & dynamically added same-origin iframes
  if (win.document) {
    try {
      const scanIframes = () => {
        try {
          for (const ifr of win.document.querySelectorAll("iframe")) {
            tryAttachIframe(ifr as HTMLIFrameElement);
            ifr.addEventListener("load", () => tryAttachIframe(ifr as HTMLIFrameElement), {
              passive: true
            });
          }
        } catch {
          // ignore
        }
      };
      scanIframes();

      if (typeof MutationObserver === "function") {
        const mo = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (!node || node.nodeType !== 1) continue;
              const el = node as Element;
              if (el.tagName === "IFRAME") {
                const ifr = el as HTMLIFrameElement;
                tryAttachIframe(ifr);
                ifr.addEventListener("load", () => tryAttachIframe(ifr), { passive: true });
              } else if (typeof el.querySelectorAll === "function") {
                for (const ifr of el.querySelectorAll("iframe")) {
                  tryAttachIframe(ifr as HTMLIFrameElement);
                  ifr.addEventListener("load", () => tryAttachIframe(ifr as HTMLIFrameElement), {
                    passive: true
                  });
                }
              }
            }
          }
        });
        const root = win.document.documentElement || win.document;
        mo.observe(root, { childList: true, subtree: true });
        cleanups.push(() => mo.disconnect());
      }
    } catch {
      // ignore
    }
  }

  // 3. SPA route changes: history.pushState / replaceState / popstate / hashchange
  try {
    let lastUrl = win.location?.href || "";
    const emitRouteChange = (trigger: string) => {
      if (disposed || opts.isDisabled()) return;
      const nextUrl = win.location?.href || "";
      if (!nextUrl || nextUrl === lastUrl) return;
      flushPending();
      lastUrl = nextUrl;
      const sample = opts.clock.now();
      emitAction("route_change", sample, {
        url: redactUrl(nextUrl, INGEST_REDACT_OPTS),
        detail: trigger
      });
    };

    const origPushState = win.history?.pushState;
    if (typeof origPushState === "function") {
      win.history.pushState = function qaPushState(...args: Parameters<History["pushState"]>) {
        const ret = origPushState.apply(this, args);
        emitRouteChange("pushState");
        return ret;
      };
      cleanups.push(() => {
        try {
          win.history.pushState = origPushState;
        } catch {
          // ignore
        }
      });
    }

    const origReplaceState = win.history?.replaceState;
    if (typeof origReplaceState === "function") {
      win.history.replaceState = function qaReplaceState(
        ...args: Parameters<History["replaceState"]>
      ) {
        const ret = origReplaceState.apply(this, args);
        emitRouteChange("replaceState");
        return ret;
      };
      cleanups.push(() => {
        try {
          win.history.replaceState = origReplaceState;
        } catch {
          // ignore
        }
      });
    }

    const onPopState = () => emitRouteChange("popstate");
    const onHashChange = () => emitRouteChange("hashchange");
    win.addEventListener("popstate", onPopState, { capture: true, passive: true });
    win.addEventListener("hashchange", onHashChange, { capture: true, passive: true });
    cleanups.push(() => {
      win.removeEventListener("popstate", onPopState, { capture: true });
      win.removeEventListener("hashchange", onHashChange, { capture: true });
    });
  } catch {
    // ignore history hook failures
  }

  // 4. Flush pending actions on pagehide / beforeunload / visibilitychange(hidden)
  try {
    const onPageHide = () => flushPending();
    const onBeforeUnload = () => flushPending();
    const onVisChange = () => {
      if (win.document?.visibilityState === "hidden") {
        flushPending();
      }
    };
    win.addEventListener("pagehide", onPageHide, { capture: true, passive: true });
    win.addEventListener("beforeunload", onBeforeUnload, { capture: true, passive: true });
    win.document?.addEventListener("visibilitychange", onVisChange, {
      capture: true,
      passive: true
    });
    cleanups.push(() => {
      win.removeEventListener("pagehide", onPageHide, { capture: true });
      win.removeEventListener("beforeunload", onBeforeUnload, { capture: true });
      win.document?.removeEventListener("visibilitychange", onVisChange, { capture: true });
    });
  } catch {
    // ignore
  }

  return {
    flushPending,
    dispose() {
      if (disposed) return;
      flushPending();
      disposed = true;
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    }
  };
}
