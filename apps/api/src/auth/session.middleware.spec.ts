import { describe, expect, it, mock } from "bun:test";
import type { NextFunction, Request, Response } from "express";
import { SessionMiddleware } from "./session.middleware";
import { SessionCache } from "./session-cache";
import { hashApiKey } from "../api-keys/api-keys.service";
import { ORG_MEMBER_FIELDS, RateLimiter } from "../common";

const resolved = {
  apiKeyId: "k1",
  user: { id: "u1", name: "Ada", email: "a@t.co", emailVerified: true, image: null, createdAt: new Date(), updatedAt: new Date() },
  organization: { id: "org1", name: "Acme", slug: null, logo: null, createdAt: new Date(), updatedAt: new Date(), metadata: null },
  member: { id: "m1", userId: "u1", organizationId: "org1", role: "owner", createdAt: new Date() },
};

const oauthActor = { ...resolved, apiKeyId: undefined, oauthClientId: "c1" };

function config(oauthEnabled = "true") {
  return { get: (key: string, fallback?: string) => (key === "MCP_OAUTH_ENABLED" ? oauthEnabled : fallback) };
}

function build(resolveResult: unknown = resolved, oauthResult: unknown = null, oauthEnabled = "true") {
  const getSession = mock((): Promise<unknown> => Promise.resolve(null));
  const authService = { auth: { api: { getSession } } };
  const apiKeys = { resolve: mock(() => Promise.resolve(resolveResult)) };
  const mcpAuth = { resolve: mock(() => Promise.resolve(oauthResult)) };
  const tracker = lastSeen();
  const mw = new SessionMiddleware(
    authService as never,
    apiKeys as never,
    mcpAuth as never,
    config(oauthEnabled) as never,
    tracker as never,
    {} as never,
  );
  return { mw, getSession, apiKeys, mcpAuth, tracker };
}

function req(
  headers: Record<string, string>,
  cookies: Record<string, string> = {},
  ip = "10.0.0.1",
  originalUrl = "/api/projects",
): Request {
  return { headers, cookies, ip, originalUrl } as unknown as Request;
}

function lastSeen() {
  return { touch: mock(() => Promise.resolve()) };
}

const noop = (): NextFunction => mock(() => {}) as unknown as NextFunction;

describe("SessionMiddleware bearer branch", () => {
  it("populates the request from a valid API key", async () => {
    const { mw, getSession } = build();
    const r = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    const next = mock(() => {}) as unknown as NextFunction;

    await mw.use(r, {} as Response, next);

    expect(r.user.id).toBe("u1");
    expect(r.organization.id).toBe("org1");
    expect(r.member.role).toBe("owner");
    expect(r.session.activeOrganizationId).toBe("org1");
    expect(r.apiKeyId).toBe("k1");
    expect(getSession).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("caches a resolved key for subsequent requests", async () => {
    const { mw, apiKeys } = build();
    const next = mock(() => {}) as unknown as NextFunction;
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, next);
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, next);
    expect(apiKeys.resolve).toHaveBeenCalledTimes(1);
  });

  it("leaves the request unauthenticated for an invalid key", async () => {
    const { mw } = build(null);
    const r = req({ authorization: "Bearer atr_bad" }) as Request & Record<string, any>;
    const next = mock(() => {}) as unknown as NextFunction;

    await mw.use(r, {} as Response, next);

    expect(r.user).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("ignores the key when a session cookie is present", async () => {
    const { mw, apiKeys, getSession } = build();
    const r = req({ authorization: "Bearer atr_abc" }, { "better-auth.session_token": "s1" });
    await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(apiKeys.resolve).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("resolves an OAuth token on /api/mcp", async () => {
    const { mw, mcpAuth, apiKeys } = build(resolved, oauthActor);
    const r = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp") as Request &
      Record<string, any>;
    await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(mcpAuth.resolve).toHaveBeenCalledWith("oauth-token");
    expect(apiKeys.resolve).not.toHaveBeenCalled();
    expect(r.user.id).toBe("u1");
    expect(r.session.activeOrganizationId).toBe("org1");
    expect(r.apiKeyId).toBeUndefined();
  });

  it("never resolves an OAuth token on any other route", async () => {
    const { mw, mcpAuth } = build(resolved, oauthActor);
    for (const url of ["/api/projects", "/api/api-keys", "/api/mcp-grants", "/api/mcp/extra", "/api/mcpx"]) {
      const r = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", url) as Request &
        Record<string, any>;
      await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
      expect(r.user).toBeUndefined();
    }
    expect(mcpAuth.resolve).not.toHaveBeenCalled();
  });

  it("treats /api/mcp with a query string as the MCP route", async () => {
    const { mw, mcpAuth } = build(resolved, oauthActor);
    await mw.use(
      req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp?x=1"),
      {} as Response,
      mock(() => {}) as unknown as NextFunction,
    );
    expect(mcpAuth.resolve).toHaveBeenCalledTimes(1);
  });

  it("treats /api/mcp with a trailing slash as the MCP route", async () => {
    // Express routes /api/mcp/ to the same controller, so refusing the OAuth
    // token here sent the client back to log in again, forever.
    const { mw, mcpAuth } = build(resolved, oauthActor);
    const r = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp/") as Request &
      Record<string, any>;
    await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(mcpAuth.resolve).toHaveBeenCalledTimes(1);
    expect(r.user.id).toBe("u1");

    const withQuery = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp/?x=1") as Request &
      Record<string, any>;
    await mw.use(withQuery, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(withQuery.user.id).toBe("u1");
  });

  it("accepts the bearer scheme in any case, per RFC 7235", async () => {
    const { mw, apiKeys } = build();
    const lower = req({ authorization: "bearer atr_abc" }) as Request & Record<string, any>;
    await mw.use(lower, {} as Response, noop());
    expect(apiKeys.resolve).toHaveBeenCalledWith("atr_abc");
    expect(lower.user.id).toBe("u1");

    const mixed = req({ authorization: "BeArEr atr_xyz" }) as Request & Record<string, any>;
    await mw.use(mixed, {} as Response, noop());
    expect(mixed.user.id).toBe("u1");

    const { mw: oauthMw, mcpAuth } = build(resolved, oauthActor);
    const oauth = req({ authorization: "BEARER oauth-token" }, {}, "10.0.0.1", "/api/mcp") as Request &
      Record<string, any>;
    await oauthMw.use(oauth, {} as Response, noop());
    expect(mcpAuth.resolve).toHaveBeenCalledWith("oauth-token");
    expect(oauth.bearerKind).toBe("oauth");
  });

  it("ignores an Authorization header that is not a bearer token", async () => {
    const { mw, apiKeys, mcpAuth } = build(resolved, oauthActor);
    const r = req({ authorization: "Basic atr_abc" }, {}, "10.0.0.1", "/api/mcp") as Request &
      Record<string, any>;
    await mw.use(r, {} as Response, noop());
    expect(apiKeys.resolve).not.toHaveBeenCalled();
    expect(mcpAuth.resolve).not.toHaveBeenCalled();
    expect(r.user).toBeUndefined();
  });

  it("ignores an OAuth token entirely when MCP_OAUTH_ENABLED is false", async () => {
    // The switch hides the connect UI and unmounts the plugin, but tokens
    // already issued live for up to an hour — so the middleware has to refuse
    // them too, otherwise turning OAuth off disconnects nobody.
    const { mw, mcpAuth } = build(resolved, oauthActor, "false");
    const r = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp") as Request &
      Record<string, any>;
    await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(mcpAuth.resolve).not.toHaveBeenCalled();
    expect(r.user).toBeUndefined();
  });

  it("marks bearer-derived identity with its kind, from the cache too", async () => {
    const { mw } = build();
    const first = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    await mw.use(first, {} as Response, noop());
    expect(first.bearerKind).toBe("apiKey");

    const cached = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    await mw.use(cached, {} as Response, noop());
    expect(cached.bearerKind).toBe("apiKey");

    const { mw: oauthMw } = build(resolved, oauthActor);
    const oauth = req({ authorization: "Bearer oauth-token" }, {}, "10.0.0.1", "/api/mcp") as Request &
      Record<string, any>;
    await oauthMw.use(oauth, {} as Response, noop());
    expect(oauth.bearerKind).toBe("oauth");
  });

  it("leaves bearerKind unset for a cookie session", async () => {
    const { mw } = build();
    const r = req({}, { "better-auth.session_token": "s1" }) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());
    expect(r.bearerKind).toBeUndefined();
  });

  it("still prefers a session cookie over an OAuth token on /api/mcp", async () => {
    const { mw, mcpAuth, getSession } = build(resolved, oauthActor);
    const r = req(
      { authorization: "Bearer oauth-token" },
      { "better-auth.session_token": "s1" },
      "10.0.0.1",
      "/api/mcp",
    );
    await mw.use(r, {} as Response, mock(() => {}) as unknown as NextFunction);
    expect(mcpAuth.resolve).not.toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledTimes(1);
  });
});

describe("SessionMiddleware bearer cache isolation", () => {
  it("does not let a session cookie read a cached API-key entry", async () => {
    const { mw, getSession } = build();
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, noop());

    // An attacker who learns the stored keyHash replays it as a session cookie.
    const r = req({}, { "better-auth.session_token": hashApiKey("atr_abc") }) as Request &
      Record<string, any>;
    await mw.use(r, {} as Response, noop());

    expect(getSession).toHaveBeenCalledTimes(1);
    expect(r.user).toBeUndefined();
    expect(r.apiKeyId).toBeUndefined();
  });

  it("does not let a bearer key read a cached cookie session", async () => {
    const { mw, apiKeys } = build(null);
    // A cookie session cached under a token that happens to equal the key hash.
    const cookieCache = (mw as unknown as { cache: Map<string, unknown> }).cache;
    cookieCache.set(hashApiKey("atr_abc"), {
      user: resolved.user,
      session: { id: "s1" },
      expiresAt: Date.now() + 30_000,
    });

    const r = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());

    expect(apiKeys.resolve).toHaveBeenCalledTimes(1);
    expect(r.user).toBeUndefined();
  });

  it("leaves the request unauthenticated and calls next once when resolve rejects", async () => {
    const mw = new SessionMiddleware(
      { auth: { api: { getSession: mock((): Promise<unknown> => Promise.resolve(null)) } } } as never,
      { resolve: mock(() => Promise.reject(new Error("db down"))) } as never,
      { resolve: mock((): Promise<unknown> => Promise.resolve(null)) } as never,
      config() as never,
      lastSeen() as never,
      {} as never,
    );
    const r = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    const next = mock(() => {}) as unknown as NextFunction;

    await mw.use(r, {} as Response, next);

    expect(r.user).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("re-resolves a key once its cached entry has expired", async () => {
    const { mw, apiKeys } = build();
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, noop());

    const cache = (mw as unknown as { cache: SessionCache }).cache;
    const entry = cache.getBearer(`apiKey:${hashApiKey("atr_abc")}`);
    expect(entry).toBeDefined();
    entry!.expiresAt = Date.now() - 1;

    const r = req({ authorization: "Bearer atr_abc" }) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());

    expect(apiKeys.resolve).toHaveBeenCalledTimes(2);
    expect(r.user.id).toBe("u1");
  });
});

describe("SessionMiddleware bearer cache and revocation", () => {
  it("stops honouring a cached API key as soon as its user's entries are dropped", async () => {
    const cache = new SessionCache();
    const apiKeys = { resolve: mock((): Promise<unknown> => Promise.resolve(resolved)) };
    const mw = new SessionMiddleware(
      { auth: { api: { getSession: mock((): Promise<unknown> => Promise.resolve(null)) } } } as never,
      apiKeys as never,
      { resolve: mock((): Promise<unknown> => Promise.resolve(null)) } as never,
      config() as never,
      lastSeen() as never,
      {} as never,
      cache,
    );
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, noop());
    expect(apiKeys.resolve).toHaveBeenCalledTimes(1);

    // The key is revoked: resolve now finds nothing, and revocation drops the cache.
    apiKeys.resolve.mockImplementation(() => Promise.resolve(null));
    cache.deleteUser("u1");

    const r = req({ authorization: "Bearer atr_abc" }) as Request & { user?: unknown };
    await mw.use(r, {} as Response, noop());
    expect(apiKeys.resolve).toHaveBeenCalledTimes(2);
    expect(r.user).toBeUndefined();
  });
});

describe("SessionMiddleware failed-key limiter", () => {
  async function fail(mw: SessionMiddleware, ip: string): Promise<Request & Record<string, any>> {
    const r = req({ authorization: "Bearer atr_bad" }, {}, ip) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());
    return r;
  }

  it("stops looking keys up after 30 failures from one IP", async () => {
    const { mw, apiKeys } = build(null);
    for (let i = 0; i < 30; i++) {
      const r = await fail(mw, "1.2.3.4");
      expect(r.authRateLimited).toBeUndefined();
    }
    expect(apiKeys.resolve).toHaveBeenCalledTimes(30);

    const blocked = await fail(mw, "1.2.3.4");
    expect(apiKeys.resolve).toHaveBeenCalledTimes(30);
    expect(blocked.authRateLimited).toBe(true);
    expect(blocked.user).toBeUndefined();
  });

  it("keeps resolving keys from other IPs", async () => {
    const { mw, apiKeys } = build(null);
    for (let i = 0; i < 31; i++) await fail(mw, "1.2.3.4");
    const other = await fail(mw, "5.6.7.8");
    expect(other.authRateLimited).toBeUndefined();
    expect(apiKeys.resolve).toHaveBeenCalledTimes(31);
  });

  it("still serves a cached valid key from a limited IP", async () => {
    const { mw, apiKeys } = build();
    // Warm the cache with a good key, then exhaust the IP with bad ones.
    await mw.use(req({ authorization: "Bearer atr_abc" }, {}, "1.2.3.4"), {} as Response, noop());
    (apiKeys.resolve as unknown as { mockImplementation: (f: () => Promise<null>) => void })
      .mockImplementation(() => Promise.resolve(null));
    for (let i = 0; i < 31; i++) await fail(mw, "1.2.3.4");

    const r = req({ authorization: "Bearer atr_abc" }, {}, "1.2.3.4") as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());
    expect(r.user.id).toBe("u1");
    expect(r.authRateLimited).toBeUndefined();
  });

  it("stops looking OAuth tokens up after 30 failures from one IP", async () => {
    const { mw, mcpAuth } = build(resolved, null);
    for (let i = 0; i < 30; i++) {
      const r = req({ authorization: "Bearer oauth-bad" }, {}, "1.2.3.4", "/api/mcp") as Request &
        Record<string, any>;
      await mw.use(r, {} as Response, noop());
      expect(r.authRateLimited).toBeUndefined();
    }
    expect(mcpAuth.resolve).toHaveBeenCalledTimes(30);

    const blocked = req({ authorization: "Bearer oauth-bad" }, {}, "1.2.3.4", "/api/mcp") as Request &
      Record<string, any>;
    await mw.use(blocked, {} as Response, noop());
    expect(mcpAuth.resolve).toHaveBeenCalledTimes(30);
    expect(blocked.authRateLimited).toBe(true);
    expect(blocked.user).toBeUndefined();
  });

  it("does not count successful resolutions against the IP", async () => {
    const { mw, apiKeys } = build();
    for (let i = 0; i < 40; i++) {
      const r = req({ authorization: `Bearer atr_${i}` }, {}, "1.2.3.4") as Request & Record<string, any>;
      await mw.use(r, {} as Response, noop());
      expect(r.user.id).toBe("u1");
    }
    expect(apiKeys.resolve).toHaveBeenCalledTimes(40);
  });
});

describe("SessionMiddleware failed-key limiter at capacity", () => {
  /** The limiter is a gate in front of auth, so a full map must not block valid keys. */
  function fillLimiter(mw: SessionMiddleware): void {
    const holder = mw as unknown as { failedBearer: RateLimiter };
    holder.failedBearer = new RateLimiter(30, 60_000, 1, false);
    holder.failedBearer.allow("9.9.9.9");
  }

  it("still authenticates a valid key from a never-seen IP", async () => {
    const { mw, apiKeys } = build();
    fillLimiter(mw);

    const r = req({ authorization: "Bearer atr_abc" }, {}, "1.2.3.4") as Request &
      Record<string, any>;
    const next = mock(() => {}) as unknown as NextFunction;
    await mw.use(r, {} as Response, next);

    expect(apiKeys.resolve).toHaveBeenCalledTimes(1);
    expect(r.user.id).toBe("u1");
    expect(r.authRateLimited).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("records a failure when resolve rejects", async () => {
    const resolve = mock(() => Promise.reject(new Error("db down")));
    const mw = new SessionMiddleware(
      { auth: { api: { getSession: mock((): Promise<unknown> => Promise.resolve(null)) } } } as never,
      { resolve } as never,
      { resolve: mock((): Promise<unknown> => Promise.resolve(null)) } as never,
      config() as never,
      lastSeen() as never,
      {} as never,
    );
    // 30 expected rejections would otherwise fill the test output with warnings.
    (mw as unknown as { logger: { warn: () => void } }).logger = { warn: mock(() => {}) };

    for (let i = 0; i < 30; i++) {
      const r = req({ authorization: "Bearer atr_bad" }, {}, "1.2.3.4") as Request &
        Record<string, any>;
      const next = mock(() => {}) as unknown as NextFunction;
      await mw.use(r, {} as Response, next);
      expect(r.authRateLimited).toBeUndefined();
      expect(next).toHaveBeenCalledTimes(1);
    }
    expect(resolve).toHaveBeenCalledTimes(30);

    const blocked = req({ authorization: "Bearer atr_bad" }, {}, "1.2.3.4") as Request &
      Record<string, any>;
    const next = mock(() => {}) as unknown as NextFunction;
    await mw.use(blocked, {} as Response, next);

    expect(resolve).toHaveBeenCalledTimes(30);
    expect(blocked.authRateLimited).toBe(true);
    expect(blocked.user).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("SessionMiddleware cookie session", () => {
  const COOKIE = { "better-auth.session_token": "s1" };

  function cookieBuild(
    memberRow: unknown = { id: "m1", userId: "u1", organizationId: "org1", role: "member", createdAt: new Date() },
    sessionExtra: Record<string, unknown> = {},
    userExtra: Record<string, unknown> = {},
  ) {
    const getSession = mock((): Promise<unknown> =>
      Promise.resolve({
        user: { ...resolved.user, ...userExtra },
        session: { id: "s1", userId: "u1", activeOrganizationId: "org1", ...sessionExtra },
      }),
    );
    const getFullOrganization = mock((): Promise<unknown> => Promise.resolve(null));
    const prisma = {
      organization: { findUnique: mock(() => Promise.resolve(resolved.organization)) },
      member: {
        findFirst: mock(() => Promise.resolve(memberRow)),
        findMany: mock((): Promise<{ organizationId: string }[]> => Promise.resolve([])),
      },
      systemSettings: {
        findUnique: mock(
          (): Promise<{ requireTwoFactor: boolean; requireSso?: boolean } | null> => Promise.resolve(null),
        ),
      },
      passkey: { findFirst: mock((): Promise<{ id: string } | null> => Promise.resolve(null)) },
    };
    const tracker = lastSeen();
    const ssoOnPlan = mock((): Promise<boolean> => Promise.resolve(true));
    const mw = new SessionMiddleware(
      { auth: { api: { getSession, getFullOrganization } }, ssoOnPlan } as never,
      { resolve: mock((): Promise<unknown> => Promise.resolve(null)) } as never,
      { resolve: mock((): Promise<unknown> => Promise.resolve(null)) } as never,
      config() as never,
      tracker as never,
      prisma as never,
    );
    return { mw, tracker, getSession, getFullOrganization, prisma, ssoOnPlan };
  }

  const ADMIN = { id: "m1", userId: "u1", organizationId: "org1", role: "admin", createdAt: new Date() };

  it("marks an admin of a workspace that requires SSO, on a password session, and never caches it", async () => {
    const { mw, prisma, getSession } = cookieBuild(ADMIN, { ssoWorkspaceId: null });
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve({ requireTwoFactor: false, requireSso: true }),
    );
    const r = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());
    expect(r.ssoOwed).toBe(true);
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("does not hold a session from this workspace's SSO, an owner, or a workspace whose plan lost SSO", async () => {
    const settings = () => Promise.resolve({ requireTwoFactor: false, requireSso: true });

    const sso = cookieBuild(ADMIN, { ssoWorkspaceId: "org1" });
    sso.prisma.systemSettings.findUnique.mockImplementation(settings);
    const r1 = req({}, COOKIE) as Request & Record<string, any>;
    await sso.mw.use(r1, {} as Response, noop());
    expect(r1.ssoOwed).toBe(false);

    const owner = cookieBuild({ ...ADMIN, role: "owner" });
    owner.prisma.systemSettings.findUnique.mockImplementation(settings);
    const r2 = req({}, COOKIE) as Request & Record<string, any>;
    await owner.mw.use(r2, {} as Response, noop());
    expect(r2.ssoOwed).toBe(false);
    expect(owner.ssoOnPlan).not.toHaveBeenCalled();

    const lapsed = cookieBuild(ADMIN);
    lapsed.prisma.systemSettings.findUnique.mockImplementation(settings);
    lapsed.ssoOnPlan.mockImplementation(() => Promise.resolve(false));
    const r3 = req({}, COOKIE) as Request & Record<string, any>;
    await lapsed.mw.use(r3, {} as Response, noop());
    expect(r3.ssoOwed).toBe(false);
  });

  it("holds an admin whose session came from another workspace's SSO", async () => {
    const { mw, prisma } = cookieBuild(ADMIN, { ssoWorkspaceId: "org2" });
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve({ requireTwoFactor: false, requireSso: true }),
    );
    const r = req({}, COOKIE) as Request & Record<string, unknown>;
    await mw.use(r, {} as Response, noop());
    expect(r.ssoOwed).toBe(true);
  });

  it("looks up whether an admin owes SSO in another workspace, on auth routes", async () => {
    const { mw, prisma } = cookieBuild();
    prisma.member.findMany.mockImplementation(() => Promise.resolve([{ organizationId: "org2" }]));
    const authReq = req({}, COOKIE, "10.0.0.1", "/api/auth/organization/invite-member") as Request & Record<string, any>;
    await mw.use(authReq, {} as Response, noop());
    expect(authReq.ssoOwedElsewhere).toBe(true);
    expect(authReq.sessionLookupFailed).toBeUndefined();

    // The workspace whose SSO signed the session in is left out of the lookup.
    const viaSso = cookieBuild(undefined, { ssoWorkspaceId: "org2" });
    const ssoReq = req({}, COOKIE, "10.0.0.1", "/api/auth/organization/invite-member") as Request & Record<string, any>;
    await viaSso.mw.use(ssoReq, {} as Response, noop());
    expect(ssoReq.ssoOwedElsewhere).toBe(false);
    expect((viaSso.prisma.member.findMany.mock.calls[0] as unknown[])[0]).toMatchObject({
      where: { userId: "u1", organizationId: { not: "org2" } },
    });
  });

  it("reads the active organization and the caller's own member row directly", async () => {
    const { mw, prisma, getFullOrganization } = cookieBuild();
    const r = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());

    expect(r.organization.id).toBe("org1");
    expect(r.member.role).toBe("member");
    expect(prisma.organization.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.member.findFirst).toHaveBeenCalledWith({
      where: { organizationId: "org1", userId: "u1" },
      select: ORG_MEMBER_FIELDS,
    });
    expect(getFullOrganization).not.toHaveBeenCalled();
  });

  it("sets no organization when the user is not a member of the active one", async () => {
    const { mw } = cookieBuild(null);
    const r = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());

    expect(r.user.id).toBe("u1");
    expect(r.organization).toBeUndefined();
    expect(r.member).toBeUndefined();
  });

  it("resolves the session afresh on an auth route without caching it", async () => {
    const { mw, getSession } = cookieBuild();
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(1);

    // The gate needs to know who is calling the Better Auth proxy.
    const authReq = req({}, COOKIE, "10.0.0.1", "/api/auth/organization/invite-member") as Request &
      Record<string, any>;
    const next = noop();
    await mw.use(authReq, {} as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(authReq.user.id).toBe("u1");
    expect(getSession).toHaveBeenCalledTimes(2);

    // Auth routes can change the session, so the entry was dropped, not refreshed.
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(3);
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(3);
  });

  it("sets workspaceRequiresTwoFactor from the active workspace's settings, cached too", async () => {
    const { mw, prisma } = cookieBuild();
    prisma.systemSettings.findUnique.mockImplementation(() => Promise.resolve({ requireTwoFactor: true }));
    const first = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(first, {} as Response, noop());
    expect(first.workspaceRequiresTwoFactor).toBe(true);
    const second = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(second, {} as Response, noop());
    expect(second.workspaceRequiresTwoFactor).toBe(true);
    expect(prisma.systemSettings.findUnique).toHaveBeenCalledTimes(1);
  });

  it("never caches a session that has not passed its second factor", async () => {
    const { mw, getSession } = cookieBuild(undefined, { secondFactor: null }, { twoFactorEnabled: true });
    await mw.use(req({}, COOKIE), {} as Response, noop());
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("never caches a session of staff who owe 2FA setup", async () => {
    const { mw, getSession, prisma } = cookieBuild({ id: "m1", userId: "u1", organizationId: "org1", role: "admin", createdAt: new Date() });
    prisma.systemSettings.findUnique.mockImplementation(() => Promise.resolve({ requireTwoFactor: true }));
    await mw.use(req({}, COOKIE), {} as Response, noop());
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("marks an auth-route request whose session could not be resolved", async () => {
    const { mw, getSession } = cookieBuild();
    getSession.mockImplementation(() => Promise.reject(new Error("db down")));
    const r = req({}, COOKIE, "10.0.0.1", "/api/auth/organization/invite-member") as Request & Record<string, any>;
    await mw.use(r, {} as Response, noop());
    expect(r.user).toBeUndefined();
    expect(r.sessionLookupFailed).toBe(true);
  });

  it("looks up whether staff owe 2FA in any workspace, on auth routes only", async () => {
    const { mw, prisma } = cookieBuild();
    (prisma as unknown as { member: { findFirst: ReturnType<typeof mock> } }).member.findFirst.mockImplementation(
      ((args: { where: { role?: unknown } }) =>
        Promise.resolve(
          args.where.role
            ? { id: "m-other" }
            : { id: "m1", userId: "u1", organizationId: "org1", role: "member", createdAt: new Date() },
        )) as unknown as () => Promise<unknown>,
    );
    const authReq = req({}, COOKIE, "10.0.0.1", "/api/auth/organization/invite-member") as Request & Record<string, any>;
    await mw.use(authReq, {} as Response, noop());
    expect(authReq.staffInRequiringWorkspace).toBe(true);
    const apiReq = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(apiReq, {} as Response, noop());
    expect(apiReq.staffInRequiringWorkspace).toBeUndefined();
  });

  it("marks a user who has a passkey, and looks it up only on a cache miss", async () => {
    const { mw, prisma } = cookieBuild(undefined, { secondFactor: "passkey" });
    prisma.passkey.findFirst.mockImplementation(() => Promise.resolve({ id: "pk1" }));
    const first = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(first, {} as Response, noop());
    expect(first.user.hasPasskey).toBe(true);
    expect(prisma.passkey.findFirst).toHaveBeenCalledWith({ where: { userId: "u1" }, select: { id: true } });
    // A passkey user whose session passed a factor is cached; the second request is a hit.
    const second = req({}, COOKIE) as Request & Record<string, any>;
    await mw.use(second, {} as Response, noop());
    expect(second.user.hasPasskey).toBe(true);
    expect(prisma.passkey.findFirst).toHaveBeenCalledTimes(1);
  });

  it("never caches a passkey-only user's unverified session", async () => {
    const { mw, getSession, prisma } = cookieBuild(undefined, { secondFactor: null });
    prisma.passkey.findFirst.mockImplementation(() => Promise.resolve({ id: "pk1" }));
    await mw.use(req({}, COOKIE), {} as Response, noop());
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("resolves the caller's role on the staff-only organization routes the auth proxy gates", async () => {
    const { mw, getSession } = cookieBuild({ id: "m1", userId: "u1", organizationId: "org1", role: "owner", createdAt: new Date() });
    for (const url of [
      "/api/auth/organization/list-members",
      "/api/auth/organization/get-full-organization?organizationId=org1",
      "/api/auth//Organization/List-Invitations/",
      "/api/auth/organization/get-active-member-role",
    ]) {
      const r = req({}, COOKIE, "10.0.0.1", url) as Request & Record<string, any>;
      await mw.use(r, {} as Response, noop());
      expect(r.member.role).toBe("owner");
      expect(r.organization.id).toBe("org1");
    }
    // Never served from the cache: each one resolves afresh.
    expect(getSession).toHaveBeenCalledTimes(4);
  });

  it("records a visit for a cookie session, including one served from the cache", async () => {
    const { mw, tracker } = cookieBuild();
    await mw.use(req({}, COOKIE), {} as Response, noop());
    await mw.use(req({}, COOKIE), {} as Response, noop());
    expect(tracker.touch).toHaveBeenCalledTimes(2);
    expect(tracker.touch).toHaveBeenCalledWith("m1");
  });

  it("does not count an API key request as a visit", async () => {
    const { mw, tracker } = build();
    await mw.use(req({ authorization: "Bearer atr_abc" }), {} as Response, noop());
    expect(tracker.touch).not.toHaveBeenCalled();
  });
});
