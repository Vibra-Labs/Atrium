import { describe, expect, it } from "bun:test";
import {
  attributionSource,
  pickSignupAttribution,
  rememberSignupAttribution,
  type SignupAttribution,
} from "./signup-attribution";

/** A Storage stand-in backed by a plain object. */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data: Record<string, string> = { ...initial };
  return {
    getItem: (key: string): string | null => data[key] ?? null,
    setItem: (key: string, value: string): void => {
      data[key] = value;
    },
    removeItem: (key: string): void => {
      delete data[key];
    },
    clear: (): void => {},
    key: (): string | null => null,
    length: 0,
  };
}

describe("pickSignupAttribution", () => {
  it("keeps only the allowlisted campaign keys", () => {
    const picked: SignupAttribution = pickSignupAttribution(
      "?plan=pro&utm_source=reddit&utm_campaign=r-agency&ref=hero&src=reddit&rdt_cid=abc&email=x@y.com",
    );
    expect(picked).toEqual({
      utm_source: "reddit",
      utm_campaign: "r-agency",
      ref: "hero",
      src: "reddit",
      rdt_cid: "abc",
    });
  });

  it("trims values and caps their length", () => {
    const picked: SignupAttribution = pickSignupAttribution(`?ref=${"a".repeat(500)}&src=%20x%20`);
    expect(picked.ref?.length).toBe(200);
    expect(picked.src).toBe("x");
  });

  it("drops empty values", () => {
    expect(pickSignupAttribution("?utm_source=&ref=")).toEqual({});
  });
});

describe("rememberSignupAttribution", () => {
  it("stores fresh params and returns them", () => {
    const storage: Storage = memoryStorage();
    const result: SignupAttribution = rememberSignupAttribution("?utm_source=reddit", storage);
    expect(result).toEqual({ utm_source: "reddit" });
    expect(rememberSignupAttribution("", storage)).toEqual({ utm_source: "reddit" });
  });

  it("lets a new campaign visit replace an older one", () => {
    const storage: Storage = memoryStorage();
    rememberSignupAttribution("?utm_source=reddit", storage);
    expect(rememberSignupAttribution("?utm_source=google", storage)).toEqual({ utm_source: "google" });
  });

  it("does not let a plain visit wipe the stored source", () => {
    const storage: Storage = memoryStorage();
    rememberSignupAttribution("?ref=pricing&utm_source=reddit", storage);
    expect(rememberSignupAttribution("?plan=pro", storage)).toEqual({ ref: "pricing", utm_source: "reddit" });
  });

  it("ignores unreadable storage and still returns fresh params", () => {
    const storage: Storage = memoryStorage({ "atrium.signup-attribution": "{not json" });
    expect(rememberSignupAttribution("", storage)).toEqual({});
    expect(rememberSignupAttribution("?src=github", storage)).toEqual({ src: "github" });
  });

  it("works without storage", () => {
    expect(rememberSignupAttribution("?src=github", undefined)).toEqual({ src: "github" });
  });
});

describe("attributionSource", () => {
  it("prefers the explicit utm_source", () => {
    expect(attributionSource({ utm_source: "reddit", src: "google" })).toBe("reddit");
  });

  it("falls back to the site's detected source", () => {
    expect(attributionSource({ src: "chatgpt" })).toBe("chatgpt");
  });

  it("calls a Reddit click id Reddit even without a source", () => {
    expect(attributionSource({ rdt_cid: "abc" })).toBe("reddit");
  });

  it("is direct when nothing is known", () => {
    expect(attributionSource({})).toBe("direct");
  });
});
