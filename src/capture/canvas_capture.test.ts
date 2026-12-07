import { describe, expect, it } from "vitest";
import { captureCanvasOverlayFrame } from "./canvas_capture";

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({})
  } as DOMRect;
}

describe("captureCanvasOverlayFrame (native same-origin canvas compositing)", () => {
  it("composites visible same-origin iframe <canvas> layers into a JPEG CanvasFrameRecord", () => {
    const drawCalls: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];
    const fillCalls: Array<{ fillStyle: string; w: number; h: number }> = [];

    const mockInnerCanvas = {
      tagName: "CANVAS",
      width: 1000,
      height: 500,
      getBoundingClientRect: () => makeRect(10, 20, 900, 450)
    };

    const mockSubDoc = {
      body: { ownerDocument: null },
      documentElement: { ownerDocument: null },
      defaultView: {
        getComputedStyle: () => ({
          display: "block",
          visibility: "visible",
          opacity: "1",
          backgroundColor: "rgb(19, 23, 34)"
        })
      },
      querySelectorAll: (sel: string) => (sel === "canvas" ? [mockInnerCanvas] : [])
    };

    const mockIframe = {
      tagName: "IFRAME",
      id: "tradingview_abc",
      name: "",
      title: "Financial Chart",
      className: "",
      parentElement: null,
      getAttribute: (k: string) => (k === "data-qa-chart-block" ? "1" : ""),
      setAttribute: () => {},
      getBoundingClientRect: () => makeRect(100, 80, 1000, 500),
      contentDocument: mockSubDoc
    };

    const mockOffscreen = {
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: "",
        fillRect(_x: number, _y: number, w: number, h: number) {
          fillCalls.push({ fillStyle: this.fillStyle, w, h });
        },
        drawImage(_src: unknown, dx: number, dy: number, dw: number, dh: number) {
          drawCalls.push({ dx, dy, dw, dh });
        }
      }),
      toDataURL: (mime: string) => {
        expect(mime).toBe("image/jpeg");
        return "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";
      }
    };

    const mockDoc = {
      documentElement: { clientWidth: 1440, clientHeight: 900 },
      body: {},
      createElement: (tag: string) => (tag === "canvas" ? mockOffscreen : {}),
      querySelectorAll: (sel: string) => {
        if (sel.includes("iframe")) return [mockIframe];
        return [];
      }
    } as unknown as Document;

    const mockWin = {
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 2,
      location: { href: "https://app.example.com/trade/BTC-USD", origin: "https://app.example.com" },
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "rgb(19, 23, 34)"
      })
    } as unknown as Window;

    const res = captureCanvasOverlayFrame(mockDoc, mockWin, { reason: "enable", maxWidth: 800 });

    expect(res.captureMethod).toBe("canvas");
    expect(res.hasChartContainer).toBe(true);
    expect(res.frame).not.toBeNull();
    expect(res.frame?.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(mockOffscreen.width).toBe(800);
    expect(mockOffscreen.height).toBe(400);
    expect(drawCalls).toHaveLength(1);
    expect(drawCalls[0]).toEqual({ dx: 8, dy: 16, dw: 720, dh: 360 });
    expect(fillCalls[0].fillStyle).toBe("rgb(19, 23, 34)");
  });

  it("reports captureMethod='external-required' when chart is in a cross-origin iframe", () => {
    const crossOriginIframe = {
      tagName: "IFRAME",
      id: "tradingview_cross",
      name: "",
      title: "Financial Chart",
      className: "",
      parentElement: null,
      getAttribute: (k: string) => (k === "src" ? "https://charts.external.example/tv" : ""),
      setAttribute: () => {},
      getBoundingClientRect: () => makeRect(100, 80, 900, 500),
      contentDocument: null
    };

    const mockDoc = {
      documentElement: { clientWidth: 1440, clientHeight: 900 },
      body: {},
      createElement: () => ({}),
      querySelectorAll: (sel: string) => (sel.includes("iframe") ? [crossOriginIframe] : [])
    } as unknown as Document;

    const mockWin = {
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 1,
      location: { href: "https://app.example.com/trade/BTC-USD", origin: "https://app.example.com" },
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "rgb(0, 0, 0)"
      })
    } as unknown as Window;

    const res = captureCanvasOverlayFrame(mockDoc, mockWin);
    expect(res.frame).toBeNull();
    expect(res.captureMethod).toBe("external-required");
    expect(res.hint).toMatch(/cross-origin/i);
  });

  it("reports captureMethod='external-required' when toDataURL throws SecurityError", () => {
    const taintedCanvas = {
      tagName: "CANVAS",
      width: 600,
      height: 400,
      parentElement: null,
      getBoundingClientRect: () => makeRect(50, 50, 600, 400)
    };

    const mockOffscreen = {
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: "",
        fillRect: () => {},
        drawImage: () => {}
      }),
      toDataURL: () => {
        const err = new Error("Tainted canvases may not be exported");
        err.name = "SecurityError";
        throw err;
      }
    };

    const mockDoc = {
      documentElement: { clientWidth: 1280, clientHeight: 800 },
      body: {},
      createElement: () => mockOffscreen,
      querySelectorAll: (sel: string) => (sel === "canvas" ? [taintedCanvas] : [])
    } as unknown as Document;

    const mockWin = {
      innerWidth: 1280,
      innerHeight: 800,
      devicePixelRatio: 1,
      location: { href: "https://app.example.com/", origin: "https://app.example.com" },
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        backgroundColor: "rgb(19, 23, 34)"
      })
    } as unknown as Window;

    const res = captureCanvasOverlayFrame(mockDoc, mockWin);
    expect(res.frame).toBeNull();
    expect(res.captureMethod).toBe("external-required");
    expect(res.hint).toMatch(/SecurityError/i);
  });

  it("locks captureStartedAt, ts, perfTs, and seq BEFORE slow toDataURL() encoding", async () => {
    const { vi } = await import("vitest");
    const { MonotonicClock } = await import("../shared/timeline");
    let perf = 100;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => perf);
    try {
      const clock = new MonotonicClock({
        originWallMs: 1_700_000_000_000,
        originPerfMs: 100
      });

      const mockCanvas = {
        tagName: "CANVAS",
        width: 900,
        height: 450,
        getBoundingClientRect: () => makeRect(10, 20, 900, 450)
      };

      const mockOffscreen = {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect() {},
          drawImage() {}
        }),
        toDataURL: () => {
          // Simulate 350ms canvas JPEG encoding lag
          perf += 350;
          return "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";
        }
      };

      const mockDoc = {
        documentElement: { clientWidth: 1280, clientHeight: 800 },
        body: {},
        createElement: () => mockOffscreen,
        querySelectorAll: (sel: string) => (sel === "canvas" ? [mockCanvas] : [])
      } as unknown as Document;

      const mockWin = {
        innerWidth: 1280,
        innerHeight: 800,
        devicePixelRatio: 1,
        location: { href: "https://app.example.com/", origin: "https://app.example.com" },
        getComputedStyle: () => ({
          display: "block",
          visibility: "visible",
          opacity: "1",
          backgroundColor: "rgb(19, 23, 34)"
        })
      } as unknown as Window;

      const res = captureCanvasOverlayFrame(mockDoc, mockWin, {
        reason: "interaction",
        clock
      });

      expect(res.frame).not.toBeNull();
      // Timestamp MUST reflect capture start (1_700_000_000_000), NOT post-encode (+350ms)!
      expect(res.frame?.ts).toBe(1_700_000_000_000);
      expect(res.frame?.captureStartedAt).toBe(1_700_000_000_000);
      expect(res.frame?.perfTs).toBe(100);
      expect(res.frame?.seq).toBe(1);
    } finally {
      perfSpy.mockRestore();
    }
  });
});
