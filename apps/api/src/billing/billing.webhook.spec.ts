import { describe, expect, it, mock } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import type Stripe from "stripe";
import { BillingService } from "./billing.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "./stripe.service";
import type { RedditConversionsService, RedditPurchase } from "../onboarding/reddit-conversions";

const LIFETIME_PLAN = { id: "plan-lifetime", slug: "lifetime", isRecurring: false };

interface Built {
  service: BillingService;
  update: ReturnType<typeof mock>;
  sendPurchase: ReturnType<typeof mock>;
}

function build(attribution: unknown = { rdt_cid: "click-abc" }): Built {
  const update = mock((): Promise<unknown> => Promise.resolve({ id: "sub-1" }));
  const sendPurchase = mock((_p: RedditPurchase): Promise<void> => Promise.resolve());
  const prisma = {
    subscriptionPlan: { findUnique: mock((): Promise<unknown> => Promise.resolve(LIFETIME_PLAN)) },
    subscription: { update },
    organization: {
      findUnique: mock((): Promise<unknown> => Promise.resolve({ signupAttribution: attribution })),
    },
  };
  const config = { get: (_key: string, fallback?: string): string | undefined => fallback };
  const service = new BillingService(
    prisma as unknown as PrismaService,
    { stripe: {} } as unknown as StripeService,
    config as unknown as ConfigService,
    { sendPurchase } as unknown as RedditConversionsService,
  );
  return { service, update, sendPurchase };
}

function event(type: string, paymentStatus: string): Stripe.Event {
  return {
    type,
    data: {
      object: {
        object: "checkout.session",
        payment_status: paymentStatus,
        id: "cs_1",
        payment_intent: "pi_1",
        amount_total: 14900,
        currency: "usd",
        customer_details: { email: "pat@example.com" },
        subscription: null,
        metadata: { organizationId: "org-1", planSlug: "lifetime" },
      },
    },
  } as unknown as Stripe.Event;
}

/** Lets the un-awaited Reddit report finish before a test checks it. */
function flush(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("BillingService checkout webhooks", () => {
  it("activates a plan paid by card at checkout", async () => {
    const { service, update } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "paid"));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("activates a trial checkout that needs no payment", async () => {
    const { service, update } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "no_payment_required"));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("does not activate a plan while a bank debit is clearing", async () => {
    const { service, update } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "unpaid"));
    expect(update).not.toHaveBeenCalled();
  });

  it("activates the plan when the bank debit clears", async () => {
    const { service, update } = build();
    await service.handleWebhookEvent(event("checkout.session.async_payment_succeeded", "paid"));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("does not activate the plan when the bank debit fails", async () => {
    const { service, update } = build();
    await service.handleWebhookEvent(event("checkout.session.async_payment_failed", "unpaid"));
    expect(update).not.toHaveBeenCalled();
  });

  it("reports a paid plan to Reddit when the workspace came from a Reddit ad", async () => {
    const { service, sendPurchase } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "paid"));
    await flush();
    expect(sendPurchase).toHaveBeenCalledWith({
      conversionId: "cs_1",
      clickId: "click-abc",
      email: "pat@example.com",
      value: 149,
      currency: "usd",
    });
  });

  // Stripe retries a slow webhook, so the reply must not wait on Reddit.
  it("answers the webhook without waiting for Reddit", async () => {
    const { service, sendPurchase, update } = build();
    sendPurchase.mockImplementation(() => new Promise<void>(() => {}));
    const result: string = await Promise.race([
      service.handleWebhookEvent(event("checkout.session.completed", "paid")).then(() => "answered"),
      new Promise<string>((resolve) => setTimeout(() => resolve("stuck"), 100)),
    ]);
    expect(result).toBe("answered");
    expect(update).toHaveBeenCalled();
  });

  it("reports a bank debit to Reddit once it clears", async () => {
    const { service, sendPurchase } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "unpaid"));
    await flush();
    expect(sendPurchase).not.toHaveBeenCalled();
    await service.handleWebhookEvent(event("checkout.session.async_payment_succeeded", "paid"));
    await flush();
    expect(sendPurchase).toHaveBeenCalledTimes(1);
  });

  it("does not report a trial checkout that took no payment", async () => {
    const { service, sendPurchase } = build();
    await service.handleWebhookEvent(event("checkout.session.completed", "no_payment_required"));
    await flush();
    expect(sendPurchase).not.toHaveBeenCalled();
  });

  it("does not report a workspace that did not come from a Reddit ad", async () => {
    const { service, sendPurchase } = build({ utm_source: "google" });
    await service.handleWebhookEvent(event("checkout.session.completed", "paid"));
    await flush();
    expect(sendPurchase).not.toHaveBeenCalled();
  });

  it("does not report a workspace with no recorded signup source", async () => {
    const { service, sendPurchase } = build(null);
    await service.handleWebhookEvent(event("checkout.session.completed", "paid"));
    await flush();
    expect(sendPurchase).not.toHaveBeenCalled();
  });
});
