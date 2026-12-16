import { describe, expect, it, mock } from "bun:test";
import { ForbiddenException, BadRequestException } from "@nestjs/common";
import { OnboardingController } from "./onboarding.controller";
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

describe("OnboardingController bot check", () => {
  function controllerWith(vals: Record<string, string>): {
    controller: OnboardingController;
    handler: ReturnType<typeof mock>;
  } {
    const handler = mock(() =>
      Promise.resolve({
        ok: false,
        status: 400,
        json: async () => ({ message: "boom" }),
        headers: { getSetCookie: () => [] },
      } as unknown as Response),
    );
    const controller = new OnboardingController(
      { auth: { handler } } as unknown as AuthService,
      {} as BillingService,
      makeConfig(vals),
      {} as MailService,
      makeLogger(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { controller, handler };
  }

  // Better Auth's /sign-up/email checks the token (see AuthService.assertSignupBotCheck),
  // so every route that creates an account is covered. Checking here too would spend
  // the single-use token before Better Auth sees it.
  it("passes the Turnstile token to Better Auth as a header and doesn't verify it itself", async () => {
    const realFetch = globalThis.fetch;
    const fetchSpy = mock(realFetch);
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const { controller, handler } = controllerWith({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" });
      await controller.signup({ ...body, turnstileToken: "tok" } as SignupDto, makeRes()).catch(() => undefined);
      const [req] = handler.mock.calls[0] as unknown as [Request];
      expect(req.headers.get("x-turnstile-token")).toBe("tok");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("sends no token header when the signup has none", async () => {
    const { controller, handler } = controllerWith({});
    await controller.signup(body, makeRes()).catch(() => undefined);
    const [req] = handler.mock.calls[0] as unknown as [Request];
    expect(req.headers.has("x-turnstile-token")).toBe(false);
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

  const attribution = { utm_source: "reddit", rdt_cid: "click-abc", ref: "hero" };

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
