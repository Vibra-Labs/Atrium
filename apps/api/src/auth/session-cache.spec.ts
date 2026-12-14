import { describe, expect, it } from "bun:test";
import { SessionCache } from "./session-cache";
import type { CachedSession } from "./session-cache";

function entry(userId: string, ttlMs = 30_000): CachedSession {
  return {
    user: { id: userId } as CachedSession["user"],
    session: { id: `s-${userId}` } as CachedSession["session"],
    expiresAt: Date.now() + ttlMs,
  };
}

describe("SessionCache", () => {
  it("returns a live entry", () => {
    const cache = new SessionCache();
    cache.set("t1", entry("u1"));
    expect(cache.get("t1")?.user.id).toBe("u1");
  });

  it("drops an expired entry on read", () => {
    const cache = new SessionCache();
    cache.set("t1", entry("u1", -1));
    expect(cache.get("t1")).toBeUndefined();
  });

  it("deleteUser drops only that user's entries", () => {
    const cache = new SessionCache();
    cache.set("t1", entry("u1"));
    cache.set("t2", entry("u1"));
    cache.set("t3", entry("u2"));
    cache.deleteUser("u1");
    expect(cache.get("t1")).toBeUndefined();
    expect(cache.get("t2")).toBeUndefined();
    expect(cache.get("t3")?.user.id).toBe("u2");
  });

  it("keeps bearer entries apart from cookie sessions", () => {
    const cache = new SessionCache();
    cache.setBearer("apiKey:hash", entry("u1"));
    expect(cache.get("apiKey:hash")).toBeUndefined();
    expect(cache.getBearer("apiKey:hash")?.user.id).toBe("u1");
    cache.set("cookie-token", entry("u1"));
    expect(cache.getBearer("cookie-token")).toBeUndefined();
  });

  it("drops an expired bearer entry on read", () => {
    const cache = new SessionCache();
    cache.setBearer("apiKey:hash", entry("u1", -1));
    expect(cache.getBearer("apiKey:hash")).toBeUndefined();
  });

  it("deleteUser also drops that user's API key and OAuth entries, so revoked tokens stop at once", () => {
    const cache = new SessionCache();
    cache.setBearer("apiKey:a", entry("u1"));
    cache.setBearer("oauth:b", entry("u1"));
    cache.setBearer("apiKey:c", entry("u2"));
    cache.deleteUser("u1");
    expect(cache.getBearer("apiKey:a")).toBeUndefined();
    expect(cache.getBearer("oauth:b")).toBeUndefined();
    expect(cache.getBearer("apiKey:c")?.user.id).toBe("u2");
  });

  it("deleteApiKey drops only that key's entry", () => {
    const cache = new SessionCache();
    cache.setBearer("apiKey:a", { ...entry("u1"), apiKeyId: "k1" });
    cache.setBearer("apiKey:b", { ...entry("u1"), apiKeyId: "k2" });
    cache.deleteApiKey("k1");
    expect(cache.getBearer("apiKey:a")).toBeUndefined();
    expect(cache.getBearer("apiKey:b")?.apiKeyId).toBe("k2");
  });
});
