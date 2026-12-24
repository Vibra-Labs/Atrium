import { describe, expect, it, mock } from "bun:test";
import { ForbiddenException, BadRequestException, ConflictException, HttpException, UnauthorizedException } from "@nestjs/common";
import { OnboardingController } from "./onboarding.controller";
import { SessionCache } from "../auth/session-cache";
import type { AuthService } from "../auth/auth.service";
import type { BillingService } from "../billing/billing.service";
import type { MailService } from "../mail/mail.service";
import type { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import type { SignupDto } from "./signup.dto";

const makeConfig = (vals: Record<string, string> = {}) =>
  ({ get: (key: string, def?: string) => vals[key] ?? def }) as unknown as ConfigService;

const makeLogger = () =>
  ({ error: mock(() => {}), warn: mock(() => {}), info: mock(() => {}) }) as unknown as never;

const makeRes = () =>
  ({ append: mock(() => {}), status: mock(() => {}) }) as unknown as Response;

const body: SignupDto = {
  name: "A",
  email: "a@b.com",
  password: "TestPass123!",
  orgName: "Acme",
} as SignupDto;

describe("OnboardingController signup gate", () => {
  it("throws ForbiddenException and never calls auth when ALLOW_SIGNUPS is false", async () => {
    const handler = mock(() => Promise.resolve(new Response()));
    const authService = { auth: { handler } } as unknown as AuthService;
    const controller = new OnboardingController(
      authService,
      {} as BillingService,
      makeConfig({ ALLOW_SIGNUPS: "false" }),
      {} as MailService,
      makeLogger(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(controller.signup(body, makeRes())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it("passes the gate (reaches Better Auth) when ALLOW_SIGNUPS is unset", async () => {
    const handler = mock(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: async () => ({ message: "boom" }),
        headers: { getSetCookie: () => [] },
      } as unknown as Response),
    );
    const authService = { auth: { handler } } as unknown as AuthService;
    const controller = new OnboardingController(
      authService,
      {} as BillingService,
      makeConfig(), // ALLOW_SIGNUPS unset -> defaults to enabled
      {} as MailService,
      makeLogger(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(controller.signup(body, makeRes())).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("OnboardingController checkout from the pricing page", () => {
  function okResponse(json: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: async () => json,
      headers: { getSetCookie: () => ["session=abc; Path=/"] },
    } as unknown as Response;
  }

  it("records the checkout as the early plan offer", async () => {
    const handler = mock((req: Request) =>
      Promise.resolve(okResponse(req.url.endsWith("/organization/create") ? { id: "org-1" } : {})),
    );
    const billing = { createCheckoutSession: mock(() => Promise.resolve({ url: "https://stripe.test/c" })) };
    const planOffers = { recordSignupCheckout: mock((): Promise<void> => Promise.resolve()) };
    const controller = new OnboardingController(
      { auth: { handler } } as unknown as AuthService,
      billing as unknown as BillingService,
      makeConfig({ BILLING_ENABLED: "true" }),
      { send: mock(() => Promise.resolve({ sent: true })) } as unknown as MailService,
      makeLogger(),
      planOffers as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await controller.signup({ ...body, planSlug: "pro" } as SignupDto, makeRes());
    expect(result).toEqual({ success: true, checkoutUrl: "https://stripe.test/c" });
    expect(planOffers.recordSignupCheckout).toHaveBeenCalledWith("org-1");
    // The return page reads the plan from the success URL to count the purchase.
    const [, , successUrl, cancelUrl] = billing.createCheckoutSession.mock.calls[0] as unknown as string[];
    expect(successUrl).toEndWith("/setup?checkout=success&purchased=pro");
    expect(cancelUrl).toEndWith("/setup?checkout=cancelled");
  });

  it("passes yearly billing on to checkout", async () => {
    const handler = mock((req: Request) =>
      Promise.resolve(okResponse(req.url.endsWith("/organization/create") ? { id: "org-1" } : {})),
    );
    const billing = { createCheckoutSession: mock(() => Promise.resolve({ url: "https://stripe.test/c" })) };
    const controller = new OnboardingController(
      { auth: { handler } } as unknown as AuthService,
      billing as unknown as BillingService,
      makeConfig({ BILLING_ENABLED: "true" }),
      { send: mock(() => Promise.resolve({ sent: true })) } as unknown as MailService,
      makeLogger(),
      { recordSignupCheckout: mock((): Promise<void> => Promise.resolve()) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await controller.signup({ ...body, planSlug: "pro", interval: "year" } as SignupDto, makeRes());
    const args = billing.createCheckoutSession.mock.calls[0] as unknown as string[];
    expect(args[1]).toBe("pro");
    expect(args[4]).toBe("year");
  });
});

describe("OnboardingController signup attribution", () => {
  function okResponse(json: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: async () => json,
      headers: { getSetCookie: () => ["session=abc; Path=/"] },
    } as unknown as Response;
  }

  function setup() {
    const handler = mock((req: Request) =>
      Promise.resolve(okResponse(req.url.endsWith("/organization/create") ? { id: "org-1" } : {})),
    );
    const update = mock((): Promise<unknown> => Promise.resolve({}));
    const reddit = { sendSignup: mock((): Promise<void> => Promise.resolve()) };
    const controller = new OnboardingController(
      { auth: { handler } } as unknown as AuthService,
      {} as BillingService,
      makeConfig(),
      { send: mock(() => Promise.resolve({ sent: true })) } as unknown as MailService,
      makeLogger(),
      {} as never,
      { organization: { update } } as never,
      reddit as never,
      {} as never,
    );
    return { controller, update, reddit };
  }

  const attribution = {
    utm_source: "reddit",
    rdt_cid: "click-abc",
    ref: "hero",
    plan: "pro",
    referrer: "https://atrium.vibralabs.co",
  };

  it("saves where the signup came from on the new workspace", async () => {
    const { controller, update } = setup();
    await controller.signup({ ...body, attribution } as SignupDto, makeRes(), "Mozilla/5.0");
    expect(update).toHaveBeenCalledWith({
      where: { id: "org-1" },
      data: { signupAttribution: attribution },
    });
  });

  it("reports the signup to Reddit with the new workspace as the conversion id", async () => {
    const { controller, reddit } = setup();
    await controller.signup({ ...body, attribution } as SignupDto, makeRes(), "Mozilla/5.0");
    expect(reddit.sendSignup).toHaveBeenCalledWith({
      conversionId: "org-1",
      email: "a@b.com",
      userAgent: "Mozilla/5.0",
      attribution,
    });
  });

  // The browser sends the same id to the Reddit pixel, so Reddit counts the
  // signup once when both report it.
  it("uses the browser's conversion id when the signup sends one", async () => {
    const { controller, reddit } = setup();
    const conversionId = "0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11";
    await controller.signup({ ...body, attribution, conversionId } as SignupDto, makeRes(), "Mozilla/5.0");
    expect(reddit.sendSignup).toHaveBeenCalledWith({
      conversionId,
      email: "a@b.com",
      userAgent: "Mozilla/5.0",
      attribution,
    });
  });

  it("does not save the conversion id with the attribution", async () => {
    const { controller, update } = setup();
    const conversionId = "0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11";
    await controller.signup({ ...body, attribution, conversionId } as SignupDto, makeRes(), "Mozilla/5.0");
    expect(update).toHaveBeenCalledWith({
      where: { id: "org-1" },
      data: { signupAttribution: attribution },
    });
  });

  it("saves nothing when the signup carries no attribution", async () => {
    const { controller, update } = setup();
    await controller.signup(body, makeRes(), "Mozilla/5.0");
    expect(update).not.toHaveBeenCalled();
  });

  it("still completes the signup when saving the attribution fails", async () => {
    const { controller, update } = setup();
    update.mockImplementation(() => Promise.reject(new Error("db down")));
    const result = await controller.signup({ ...body, attribution } as SignupDto, makeRes(), "Mozilla/5.0");
    expect(result).toEqual({ success: true });
  });
});

describe("OnboardingController sample project", () => {
  function okResponse(json: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: async () => json,
      headers: { getSetCookie: () => ["session=abc; Path=/"] },
    } as unknown as Response;
  }

  function setup(orgJson: unknown = { id: "org-1" }) {
    const handler = mock((req: Request) => {
      if (req.url.endsWith("/sign-up/email")) return Promise.resolve(okResponse({ user: { id: "user-1" } }));
      if (req.url.endsWith("/organization/create")) return Promise.resolve(okResponse(orgJson));
      return Promise.resolve(okResponse({}));
    });
    const sample = { seed: mock((): Promise<void> => Promise.resolve()) };
    const logger = makeLogger();
    const controller = new OnboardingController(
      { auth: { handler } } as unknown as AuthService,
      {} as BillingService,
      makeConfig(),
      { send: mock(() => Promise.resolve({ sent: true })) } as unknown as MailService,
      logger,
      {} as never,
      {} as never,
      {} as never,
      sample as never,
    );
    return { controller, sample, logger };
  }

  it("seeds the sample project into the new workspace for its owner", async () => {
    const { controller, sample } = setup();
    await controller.signup(body, makeRes());
    expect(sample.seed).toHaveBeenCalledWith("org-1", "user-1");
  });

  it("still completes the signup when seeding fails", async () => {
    const { controller, sample, logger } = setup();
    sample.seed.mockImplementation(() => Promise.reject(new Error("db down")));
    const result = await controller.signup(body, makeRes());
    expect(result).toEqual({ success: true });
    expect((logger as unknown as { error: ReturnType<typeof mock> }).error).toHaveBeenCalled();
  });

  it("seeds nothing when the workspace was not created", async () => {
    const { controller, sample } = setup(null);
    await controller.signup(body, makeRes());
    expect(sample.seed).not.toHaveBeenCalled();
  });
});

describe("OnboardingController workspace for a signed-in user without one", () => {
  function okResponse(json: unknown): Response {
    return {
      ok: true,
      status: 200,
      json: async () => json,
      headers: { getSetCookie: () => [] },
    } as unknown as Response;
  }

  function setup(opts: { memberships?: number; allowSignups?: string; mayCreate?: boolean; orgCreateFails?: boolean } = {}) {
    // Memberships the user has: the starting count plus every workspace created since.
    let memberships: number = opts.memberships ?? 0;
    const handler = mock(async (req: Request): Promise<Response> => {
      if (!req.url.endsWith("/organization/create")) return okResponse({});
      if (opts.orgCreateFails) {
        return { ok: false, status: 403, json: async () => ({}), headers: { getSetCookie: () => [] } } as unknown as Response;
      }
      // Yield first, as the real Better Auth call does, so a concurrent request could slip in.
      await new Promise((resolve) => setTimeout(resolve, 5));
      memberships += 1;
      return okResponse({ id: "org-g" });
    });
    // A Postgres advisory lock: a second transaction asking for a held key waits for the first to end.
    let lockTail: Promise<void> = Promise.resolve();
    const locks: string[] = [];
    const memberCount = mock(() => Promise.resolve(memberships));
    const prisma = {
      member: { count: memberCount },
      organization: { update: mock(() => Promise.resolve({})) },
      invitation: {
        findMany: mock(() => Promise.resolve([{ id: "inv-1", organization: { name: "Agency" } }])),
      },
      $transaction: mock(async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
        let release: () => void = () => {};
        let held: boolean = false;
        const tx = {
          member: { count: memberCount },
          $executeRaw: async (sql: TemplateStringsArray, ...values: unknown[]): Promise<number> => {
            locks.push(sql.join("?") + " " + values.join(","));
            const previous: Promise<void> = lockTail;
            lockTail = new Promise<void>((resolve) => (release = resolve));
            held = true;
            await previous;
            return 1;
          },
        };
        try {
          return await fn(tx);
        } finally {
          if (held) release();
        }
      }),
    };
    // Like the real one, which refuses while signups are closed.
    const mayCreateOrganization = mock(() => Promise.resolve(opts.mayCreate ?? opts.allowSignups !== "false"));
    const seed = mock(() => Promise.resolve());
    const send = mock(() => Promise.resolve());
    const sendSignup = mock((): Promise<void> => Promise.resolve());
    const cache = new SessionCache();
    cache.set("tok.sig", { user: { id: "u-g" }, session: { id: "s-g" }, expiresAt: Date.now() + 30_000 } as never);
    const controller = new OnboardingController(
      { auth: { handler }, mayCreateOrganization } as unknown as AuthService,
      {} as BillingService,
      makeConfig(opts.allowSignups ? { ALLOW_SIGNUPS: opts.allowSignups } : {}),
      { send } as unknown as MailService,
      makeLogger(),
      {} as never,
      prisma as never,
      { sendSignup } as never,
      { seed } as never,
      cache,
    );
    const req = {
      user: { id: "u-g", name: "Gee", email: "g@example.test" },
      headers: { cookie: "better-auth.session_token=tok.sig" },
    } as never;
    return { controller, handler, prisma, seed, sendSignup, req, cache, locks };
  }

  it("creates the named workspace with the caller's session, sets it active and seeds it", async () => {
    const { controller, handler, seed, req } = setup();
    expect(await controller.createWorkspace(req, { orgName: "Gee Studio" }, makeRes())).toEqual({ success: true });
    const urls: string[] = handler.mock.calls.map((c: [Request]) => c[0].url);
    expect(urls.some((u: string) => u.endsWith("/organization/create"))).toBe(true);
    expect(urls.some((u: string) => u.endsWith("/organization/set-active"))).toBe(true);
    const create: Request = handler.mock.calls.map((c: [Request]) => c[0]).find((r: Request) => r.url.endsWith("/organization/create"))!;
    expect(create.headers.get("cookie")).toBe("better-auth.session_token=tok.sig");
    expect(seed).toHaveBeenCalledWith("org-g", "u-g");
  });

  // The email came from Google, whose user data may not be used for ads.
  it("reports the signup to Reddit without the email", async () => {
    const { controller, req, sendSignup } = setup();
    const attribution = { utm_source: "reddit", rdt_cid: "click-abc" };
    await controller.createWorkspace(req, { orgName: "Gee Studio", attribution }, makeRes(), "Mozilla/5.0");
    expect(sendSignup).toHaveBeenCalledWith({
      conversionId: "org-g",
      email: undefined,
      userAgent: "Mozilla/5.0",
      attribution,
    });
  });

  // The browser gives the Reddit pixel the same id, so Reddit counts the signup once.
  it("uses the browser's conversion id when one is sent", async () => {
    const { controller, req, sendSignup } = setup();
    const attribution = { rdt_cid: "click-abc" };
    const conversionId = "0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11";
    await controller.createWorkspace(req, { orgName: "Gee Studio", attribution, conversionId }, makeRes(), "Mozilla/5.0");
    expect(sendSignup).toHaveBeenCalledWith(expect.objectContaining({ conversionId, email: undefined }));
  });

  it("drops the cached session, which still has no workspace", async () => {
    const { controller, req, cache } = setup();
    await controller.createWorkspace(req, { orgName: "Gee Studio" }, makeRes());
    expect(cache.get("tok.sig")).toBeUndefined();
  });

  it("tells the page about waiting invitations and whether signups are open", async () => {
    const { controller, req } = setup({ allowSignups: "false" });
    expect(await controller.workspaceStatus(req)).toEqual({
      hasWorkspace: false,
      canCreate: false,
      invitations: [{ id: "inv-1", organizationName: "Agency" }],
    });
  });

  it("refuses anyone not signed in", async () => {
    const { controller, handler } = setup();
    await expect(controller.createWorkspace({ headers: {} } as never, { orgName: "X" }, makeRes())).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses someone who already belongs to a workspace", async () => {
    const { controller, handler, req } = setup({ memberships: 1 });
    await expect(controller.createWorkspace(req, { orgName: "X" }, makeRes())).rejects.toBeInstanceOf(ConflictException);
    expect(handler).not.toHaveBeenCalled();
  });

  it("refuses when signups are disabled", async () => {
    const { controller, handler, req } = setup({ allowSignups: "false" });
    await expect(controller.createWorkspace(req, { orgName: "X" }, makeRes())).rejects.toBeInstanceOf(ForbiddenException);
    expect(handler).not.toHaveBeenCalled();
  });

  it("makes one workspace from a double submit, refusing the second", async () => {
    const { controller, handler, req, locks } = setup();
    const results: PromiseSettledResult<unknown>[] = await Promise.allSettled([
      controller.createWorkspace(req, { orgName: "Gee Studio" }, makeRes()),
      controller.createWorkspace(req, { orgName: "Gee Studio" }, makeRes()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused?.reason).toBeInstanceOf(ConflictException);
    const creates: number = handler.mock.calls.filter((c: [Request]) => c[0].url.endsWith("/organization/create")).length;
    expect(creates).toBe(1);
    expect(locks.every((l: string) => l.includes("pg_advisory_xact_lock") && l.includes("u-g"))).toBe(true);
  });

  it("refuses an account that may not create a workspace, such as a former portal client", async () => {
    const { controller, handler, req } = setup({ mayCreate: false });
    await expect(controller.createWorkspace(req, { orgName: "X" }, makeRes())).rejects.toBeInstanceOf(ForbiddenException);
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails the request when Better Auth refuses the workspace, rather than reporting success", async () => {
    const { controller, req } = setup({ orgCreateFails: true });
    await expect(controller.createWorkspace(req, { orgName: "X" }, makeRes())).rejects.toBeInstanceOf(HttpException);
  });

  it("doesn't offer the form to an account that may not create a workspace", async () => {
    const { controller, req } = setup({ mayCreate: false });
    expect((await controller.workspaceStatus(req)).canCreate).toBe(false);
  });
});
