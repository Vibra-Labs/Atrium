import { describe, expect, it, mock } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import type Stripe from "stripe";
import { BillingService } from "./billing.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "./stripe.service";

const LIFETIME_PLAN = { id: "plan-lifetime", slug: "lifetime", isRecurring: false };

function build(): { service: BillingService; update: ReturnType<typeof mock> } {
  const update = mock((): Promise<unknown> => Promise.resolve({ id: "sub-1" }));
  const prisma = {
    subscriptionPlan: { findUnique: mock((): Promise<unknown> => Promise.resolve(LIFETIME_PLAN)) },
    subscription: { update },
  };
  const config = { get: (_key: string, fallback?: string): string | undefined => fallback };
  const service = new BillingService(
    prisma as unknown as PrismaService,
    { stripe: {} } as unknown as StripeService,
    config as unknown as ConfigService,
  );
  return { service, update };
}

function event(type: string, paymentStatus: string): Stripe.Event {
  return {
    type,
    data: {
      object: {
        object: "checkout.session",
        payment_status: paymentStatus,
        payment_intent: "pi_1",
        subscription: null,
        metadata: { organizationId: "org-1", planSlug: "lifetime" },
      },
    },
  } as unknown as Stripe.Event;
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
});
