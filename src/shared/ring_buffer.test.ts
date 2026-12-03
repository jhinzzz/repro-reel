import { describe, expect, it } from "vitest";
import { RingBuffer } from "./ring_buffer";
import {
  DEFAULT_ALLOWED_PATTERNS,
  isUrlAllowed,
  isValidChromeMatchPattern,
  normalizeToMatchPattern,
  patternForUrl
} from "./domain_matcher";

describe("RingBuffer", () => {
  it("stores items in FIFO chronological order up to capacity", () => {
    const rb = new RingBuffer<number>(3);
    rb.push(1);
    rb.push(2);
    expect(rb.size).toBe(2);
    expect(rb.toArray()).toEqual([1, 2]);
  });

  it("evicts oldest items when overflowing capacity", () => {
    const rb = new RingBuffer<string>(3);
    rb.push("a");
    rb.push("b");
    rb.push("c");
    rb.push("d");
    rb.push("e");
    expect(rb.size).toBe(3);
    expect(rb.toArray()).toEqual(["c", "d", "e"]);
  });

  it("resets cleanly on clear()", () => {
    const rb = new RingBuffer<number>(5);
    rb.push(10);
    rb.push(20);
    rb.clear();
    expect(rb.size).toBe(0);
    expect(rb.toArray()).toEqual([]);
    rb.push(30);
    expect(rb.toArray()).toEqual([30]);
  });

  it("throws RangeError for non-positive capacity", () => {
    expect(() => new RingBuffer<number>(0)).toThrow(RangeError);
    expect(() => new RingBuffer<number>(-4)).toThrow(RangeError);
  });
});

describe("domain_matcher", () => {
  it("validates legal Chrome MV3 match patterns and rejects invalid trailing wildcards", () => {
    expect(isValidChromeMatchPattern("*://*.example.com/*")).toBe(true);
    expect(isValidChromeMatchPattern("*://localhost/*")).toBe(true);
    expect(isValidChromeMatchPattern("*://*.example.*/*")).toBe(false);
    expect(isValidChromeMatchPattern("not a pattern")).toBe(false);
  });

  it("normalizes hostnames and full URLs into valid Chrome match patterns", () => {
    expect(normalizeToMatchPattern("staging.example.com")).toBe("*://staging.example.com/*");
    expect(normalizeToMatchPattern("*.example.com")).toBe("*://*.example.com/*");
    expect(normalizeToMatchPattern("https://app.example.org:8443/dashboard")).toBe(
      "*://app.example.org/*"
    );
    expect(normalizeToMatchPattern("http://127.0.0.1:3000/app")).toBe(
      "*://127.0.0.1/*"
    );
  });

  it("matches URLs against allowlist patterns including localhost ports", () => {
    const patterns = ["*://*.example.com/*", "*://127.0.0.1/*"];
    expect(isUrlAllowed("https://staging.example.com/dashboard", patterns)).toBe(true);
    expect(isUrlAllowed("https://example.com/en/app", patterns)).toBe(true);
    expect(isUrlAllowed("http://127.0.0.1:4173/test", patterns)).toBe(true);
    expect(isUrlAllowed("https://untrusted.org/search?q=test", patterns)).toBe(false);
    expect(patternForUrl("chrome://extensions/")).toBeNull();
  });

  it("defaults strictly to localhost and 127.0.0.1 in DEFAULT_ALLOWED_PATTERNS", () => {
    expect(DEFAULT_ALLOWED_PATTERNS).toEqual(["*://localhost/*", "*://127.0.0.1/*"]);
    expect(DEFAULT_ALLOWED_PATTERNS.every(isValidChromeMatchPattern)).toBe(true);
    expect(isUrlAllowed("http://localhost:3000/app", DEFAULT_ALLOWED_PATTERNS)).toBe(true);
    expect(isUrlAllowed("https://localhost:8443/app", DEFAULT_ALLOWED_PATTERNS)).toBe(true);
    expect(isUrlAllowed("http://127.0.0.1:5173/", DEFAULT_ALLOWED_PATTERNS)).toBe(true);
    expect(isUrlAllowed("https://127.0.0.1:8080/api", DEFAULT_ALLOWED_PATTERNS)).toBe(true);
    expect(isUrlAllowed("https://example.com/", DEFAULT_ALLOWED_PATTERNS)).toBe(false);
  });

  it("rejects spoofed suffixes on wildcard patterns", () => {
    const patterns = ["*://*.example.com/*"];
    expect(isUrlAllowed("https://evilexample.com/", patterns)).toBe(false);
    expect(isUrlAllowed("https://example.com.evil.com/", patterns)).toBe(false);
  });
});
