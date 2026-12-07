import { describe, expect, it, vi } from "vitest";
import { installActionCapture } from "./action_capture";
import { MonotonicClock } from "../shared/timeline";
import type { ActionRecord } from "../shared/types";

type ListenerEntry = {
  fn: EventListener;
  capture: boolean;
};

/**
 * Minimal DOM EventTarget mock that accurately models capture phase -> target -> bubble phase
 * as well as stopPropagation() / stopImmediatePropagation() and composedPath() for Shadow DOM.
 */
class MockEventTarget {
  private listeners = new Map<string, ListenerEntry[]>();

  addEventListener(
    type: string,
    fn: EventListener,
    opts?: boolean | AddEventListenerOptions
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    fn: EventListener,
    opts?: boolean | AddEventListenerOptions
  ): void {
    const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture))
    );
  }

  invoke(type: string, event: MockDomEvent, phase: "capture" | "bubble"): void {
    const list = this.listeners.get(type) ?? [];
    for (const entry of list.slice()) {
      if ((phase === "capture") !== entry.capture) continue;
      if (event._immediateStopped) break;
      entry.fn(event as unknown as Event);
    }
  }
}

interface MockDomEvent {
  type: string;
  target: unknown;
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  button?: number;
  clientX?: number;
  clientY?: number;
  _stopped?: boolean;
  _immediateStopped?: boolean;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
  composedPath: () => unknown[];
}

function makeEvent(
  type: string,
  target: unknown,
  extras: Partial<MockDomEvent> = {},
  path?: unknown[]
): MockDomEvent {
  const ev: MockDomEvent = {
    type,
    target,
    ...extras,
    stopPropagation() {
      this._stopped = true;
    },
    stopImmediatePropagation() {
      this._stopped = true;
      this._immediateStopped = true;
    },
    composedPath() {
      return path ?? [target];
    }
  };
  return ev;
}

function makeMockElement(
  tag: string,
  opts: {
    id?: string;
    name?: string;
    type?: string;
    role?: string;
    testId?: string;
    text?: string;
    value?: string;
    ariaLabel?: string;
    className?: string;
    isConnected?: boolean;
  } = {}
) {
  const target = new MockEventTarget();
  return Object.assign(target, {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id: opts.id ?? "",
    name: opts.name ?? "",
    type: opts.type ?? "",
    value: opts.value ?? "",
    textContent: opts.text ?? "",
    className: opts.className ?? "",
    isConnected: opts.isConnected ?? true,
    getAttribute(k: string) {
      if (k === "role") return opts.role ?? null;
      if (k === "data-testid") return opts.testId ?? null;
      if (k === "aria-label") return opts.ariaLabel ?? null;
      if (k === "name") return opts.name ?? null;
      if (k === "type") return opts.type ?? null;
      return null;
    }
  });
}

function createMockEnv(initialUrl = "https://app.example.com/trade/BTC-USD") {
  const win = new MockEventTarget() as MockEventTarget & {
    location: { href: string };
    history: {
      pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
      replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
    };
    document: MockEventTarget & {
      visibilityState: string;
      querySelectorAll: (sel: string) => unknown[];
    };
    MutationObserver?: unknown;
  };

  let currentUrl = initialUrl;
  const iframes: unknown[] = [];

  win.location = {
    get href() {
      return currentUrl;
    },
    set href(v: string) {
      currentUrl = v;
    }
  };

  win.history = {
    pushState(_data, _unused, url) {
      if (url) currentUrl = new URL(String(url), currentUrl).href;
    },
    replaceState(_data, _unused, url) {
      if (url) currentUrl = new URL(String(url), currentUrl).href;
    }
  };

  const doc = new MockEventTarget() as MockEventTarget & {
    visibilityState: string;
    querySelectorAll: (sel: string) => unknown[];
  };
  doc.visibilityState = "visible";
  doc.querySelectorAll = (sel: string) => (sel === "iframe" ? iframes : []);
  win.document = doc;

  function dispatchOnElement(el: MockEventTarget, ev: MockDomEvent) {
    win.invoke(ev.type, ev, "capture");
    if (ev._stopped) return;
    doc.invoke(ev.type, ev, "capture");
    if (ev._stopped) return;
    el.invoke(ev.type, ev, "capture");
    if (ev._stopped) return;
    el.invoke(ev.type, ev, "bubble");
    if (ev._stopped) return;
    doc.invoke(ev.type, ev, "bubble");
    if (ev._stopped) return;
    win.invoke(ev.type, ev, "bubble");
  }

  return { win, doc, iframes, dispatchOnElement };
}

describe("installActionCapture (reliable key operation capture)", () => {
  it("captures clicks in capture phase even when target calls stopPropagation() and stopImmediatePropagation()", () => {
    const { win, dispatchOnElement } = createMockEnv();
    const clock = new MonotonicClock({ originWallMs: 1_700_000_000_000, originPerfMs: 0 });
    const actions: ActionRecord[] = [];

    const ctrl = installActionCapture(win as unknown as Window, {
      clock,
      isDisabled: () => false,
      onAction: (a) => actions.push(a)
    });

    const btn = makeMockElement("button", { testId: "place-order-btn", text: "Buy Long" });
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
    });

    dispatchOnElement(btn, makeEvent("click", btn, { clientX: 420, clientY: 310 }));

    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("click");
    expect(actions[0].target?.testId).toBe("place-order-btn");
    expect(actions[0].target?.label).toBe("Buy Long");
    expect(actions[0].x).toBe(420);
    expect(actions[0].y).toBe(310);

    ctrl.dispose();
  });

  it("resolves innermost Shadow DOM target via composedPath()", () => {
    const { win, dispatchOnElement } = createMockEnv();
    const clock = new MonotonicClock({ originWallMs: 1_700_000_000_000, originPerfMs: 0 });
    const actions: ActionRecord[] = [];

    const ctrl = installActionCapture(win as unknown as Window, {
      clock,
      isDisabled: () => false,
      onAction: (a) => actions.push(a)
    });

    const shadowHost = makeMockElement("div", { id: "wallet-modal-host" });
    const innerShadowBtn = makeMockElement("button", {
      testId: "confirm-sign-btn",
      text: "Confirm"
    });
    const fakeShadowRoot = { nodeType: 11, host: shadowHost };

    const ev = makeEvent("click", shadowHost, {}, [
      innerShadowBtn,
      fakeShadowRoot,
      shadowHost
    ]);
    dispatchOnElement(shadowHost, ev);

    expect(actions).toHaveLength(1);
    expect(actions[0].target?.testId).toBe("confirm-sign-btn");
    expect(actions[0].target?.inShadowDom).toBe(true);

    ctrl.dispose();
  });

  it("falls back to pointerdown when a custom widget suppresses click or unmounts on pointerdown", () => {
    const { win, dispatchOnElement } = createMockEnv();
    let perf = 100;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({ originWallMs: 1_700_000_000_100, originPerfMs: 100 });
      const actions: ActionRecord[] = [];

      const ctrl = installActionCapture(win as unknown as Window, {
        clock,
        isDisabled: () => false,
        onAction: (a) => actions.push(a)
      });

      // Dropdown item that unmounts on pointerdown so no click event ever fires
      const item = makeMockElement("button", { role: "menuitem", text: "15m", isConnected: true });
      dispatchOnElement(item, makeEvent("pointerdown", item, { button: 0, clientX: 120, clientY: 60 }));
      item.isConnected = false;

      // Flush (simulates beforeunload / snapshot / next action)
      perf += 150;
      ctrl.flushPending();

      expect(actions).toHaveLength(1);
      expect(actions[0].kind).toBe("pointerdown");
      expect(actions[0].target?.label).toBe("15m");

      // When a normal click DOES follow pointerdown on the same target, it should NOT double-record
      const normalBtn = makeMockElement("button", { id: "submit-btn", text: "Submit" });
      perf += 50;
      dispatchOnElement(normalBtn, makeEvent("pointerdown", normalBtn, { button: 0 }));
      perf += 20;
      dispatchOnElement(normalBtn, makeEvent("click", normalBtn));
      ctrl.flushPending();

      expect(actions).toHaveLength(2);
      expect(actions[1].kind).toBe("click");
      expect(actions[1].target?.id).toBe("submit-btn");

      ctrl.dispose();
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("captures 100% of rapid consecutive clicks without throttling loss", () => {
    const { win, dispatchOnElement } = createMockEnv();
    let perf = 0;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({ originWallMs: 1_700_000_000_000, originPerfMs: 0 });
      const actions: ActionRecord[] = [];

      const ctrl = installActionCapture(win as unknown as Window, {
        clock,
        isDisabled: () => false,
        onAction: (a) => actions.push(a)
      });

      for (let i = 1; i <= 15; i++) {
        perf += 10;
        const btn = makeMockElement("button", { id: `btn-${i}`, text: `Action ${i}` });
        dispatchOnElement(btn, makeEvent("click", btn));
      }

      expect(actions).toHaveLength(15);
      for (let i = 1; i < actions.length; i++) {
        expect(actions[i].seq).toBeGreaterThan(actions[i - 1].seq);
        expect(actions[i].wallTs).toBeGreaterThanOrEqual(actions[i - 1].wallTs);
      }

      ctrl.dispose();
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("captures keyboard shortcuts, form submit, coalesced input with password masking, and flushes on pagehide", () => {
    const { win, dispatchOnElement } = createMockEnv();
    let perf = 10;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({ originWallMs: 1_700_000_000_010, originPerfMs: 10 });
      const actions: ActionRecord[] = [];

      const ctrl = installActionCapture(win as unknown as Window, {
        clock,
        isDisabled: () => false,
        onAction: (a) => actions.push(a)
      });

      // 1. Regular text input (coalesced, flushed on pagehide)
      const amountInput = makeMockElement("input", { name: "amount", type: "text", value: "0.5" });
      dispatchOnElement(amountInput, makeEvent("input", amountInput));
      amountInput.value = "0.55";
      perf += 10;
      dispatchOnElement(amountInput, makeEvent("input", amountInput));

      // Page navigates away immediately before debounce timer fires -> pagehide must flush pending input!
      perf += 10;
      win.invoke("pagehide", makeEvent("pagehide", win), "capture");

      const inputAction = actions.find((a) => a.kind === "input");
      expect(inputAction).toBeDefined();
      expect(inputAction?.value).toBe("0.55");

      // 2. Password input must NEVER record raw value
      const pwdInput = makeMockElement("input", { name: "password", type: "password", value: "SuperSecret123!" });
      perf += 10;
      dispatchOnElement(pwdInput, makeEvent("input", pwdInput));
      perf += 10;
      dispatchOnElement(pwdInput, makeEvent("change", pwdInput));

      const pwdActions = actions.filter((a) => a.target?.name === "password");
      expect(pwdActions.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(pwdActions)).not.toContain("SuperSecret123!");
      expect(pwdActions.every((a) => a.value === "[MASKED]")).toBe(true);

      // 3. Keyboard shortcut (Cmd+K) and Enter key
      perf += 10;
      dispatchOnElement(amountInput, makeEvent("keydown", amountInput, { key: "k", metaKey: true }));
      perf += 10;
      dispatchOnElement(amountInput, makeEvent("keydown", amountInput, { key: "Enter" }));

      const keyActions = actions.filter((a) => a.kind === "keydown");
      expect(keyActions.map((a) => a.key)).toEqual(["Meta+k", "Enter"]);

      // 4. Form submit
      const form = makeMockElement("form", { id: "order-form" });
      perf += 10;
      dispatchOnElement(form, makeEvent("submit", form));
      expect(actions.some((a) => a.kind === "submit" && a.target?.id === "order-form")).toBe(true);

      ctrl.dispose();
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("captures SPA route transitions (pushState, replaceState, hashchange)", () => {
    const { win } = createMockEnv("https://app.example.com/trade/BTC-USD");
    let perf = 10;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({ originWallMs: 1_700_000_000_010, originPerfMs: 10 });
      const actions: ActionRecord[] = [];

      const ctrl = installActionCapture(win as unknown as Window, {
        clock,
        isDisabled: () => false,
        onAction: (a) => actions.push(a)
      });

      perf += 10;
      win.history.pushState({}, "", "/perpetual/ETH-USDC");
      perf += 10;
      win.history.replaceState({}, "", "/perpetual/SOL-USDC");
      perf += 10;
      win.location.href = "https://app.example.com/trade/SOL-USD#positions";
      win.invoke("hashchange", makeEvent("hashchange", win), "capture");

      const navs = actions.filter((a) => a.kind === "route_change");
      expect(navs).toHaveLength(3);
      expect(navs[0].url).toContain("/perpetual/ETH-USDC");
      expect(navs[1].url).toContain("/perpetual/SOL-USDC");
      expect(navs[2].url).toContain("#positions");

      ctrl.dispose();
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("captures clicks inside accessible same-origin iframes (e.g. TradingView chart toolbar)", () => {
    const { win, iframes } = createMockEnv();
    const clock = new MonotonicClock({ originWallMs: 1_700_000_000_000, originPerfMs: 0 });
    const actions: ActionRecord[] = [];

    const iframeWin = new MockEventTarget();
    const iframeDoc = new MockEventTarget();
    const fakeIframe = Object.assign(new MockEventTarget(), {
      tagName: "IFRAME",
      contentWindow: iframeWin,
      contentDocument: iframeDoc
    });
    iframes.push(fakeIframe);

    const ctrl = installActionCapture(win as unknown as Window, {
      clock,
      isDisabled: () => false,
      onAction: (a) => actions.push(a)
    });

    const tfBtn = makeMockElement("button", { text: "4H", testId: "tv-timeframe-4h" });
    iframeWin.invoke("click", makeEvent("click", tfBtn), "capture");

    expect(actions).toHaveLength(1);
    expect(actions[0].kind).toBe("click");
    expect(actions[0].target?.testId).toBe("tv-timeframe-4h");
    expect(actions[0].target?.inIframe).toBe(true);

    ctrl.dispose();
  });

  it("maintains strictly increasing seq when shortcuts or clicks interleave with pending input/pointerdown", () => {
    const { win, dispatchOnElement } = createMockEnv();
    let perf = 10;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({ originWallMs: 1_700_000_000_010, originPerfMs: 10 });
      const actions: ActionRecord[] = [];

      const ctrl = installActionCapture(win as unknown as Window, {
        clock,
        isDisabled: () => false,
        onAction: (a) => actions.push(a)
      });

      const inputEl = makeMockElement("input", { name: "amount", type: "text", value: "100" });
      dispatchOnElement(inputEl, makeEvent("input", inputEl));
      perf += 15;
      // Ctrl+s fires while pendingInput is still buffered -> must flush input BEFORE keydown
      dispatchOnElement(inputEl, makeEvent("keydown", inputEl, { key: "s", ctrlKey: true }));
      perf += 15;
      const btn = makeMockElement("button", { id: "submit-btn" });
      dispatchOnElement(btn, makeEvent("pointerdown", btn, { button: 0 }));
      perf += 10;
      dispatchOnElement(btn, makeEvent("click", btn));
      ctrl.flushPending();

      expect(actions.map((a) => a.kind)).toEqual(["input", "keydown", "click"]);
      for (let i = 1; i < actions.length; i++) {
        expect(actions[i].seq).toBeGreaterThan(actions[i - 1].seq);
        expect(actions[i].wallTs).toBeGreaterThanOrEqual(actions[i - 1].wallTs);
      }

      ctrl.dispose();
    } finally {
      perfSpy.mockRestore();
    }
  });
});
