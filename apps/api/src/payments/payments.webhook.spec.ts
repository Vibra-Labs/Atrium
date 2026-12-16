import { describe, test, expect, mock } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type Stripe from "stripe";
import { PaymentsService } from "./payments.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "../billing/stripe.service";
import type { SettingsService } from "../settings/settings.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ContactSyncService } from "../contact-sync/contact-sync.service";

type UpdateArgs = { where: Record<string, unknown>; data: Record<string, unknown> };

interface Harness {
  service: PaymentsService;
  updateMany: ReturnType<typeof mock>;
  notifyInvoicePaid: ReturnType<typeof mock>;
  recordInvoicePaid: ReturnType<typeof mock>;
  endpointUpdate: ReturnType<typeof mock>;
  retrieve: ReturnType<typeof mock>;
}

const ENDPOINT_URL: string = "http://localhost:3001/api/payments/webhook/org-1";

function makeHarness(updatedCount: number = 1, currency: string = "usd", invoiceCurrency: string | null = null): Harness {
  const invoice = {
    id: "inv-1",
    invoiceNumber: "INV-1",
    organizationId: "org-1",
    projectId: "p-1",
    status: "sent",
    type: "itemized",
    amount: null,
    stripeCheckoutSessionId: "cs_1",
    currency: invoiceCurrency,
    lineItems: [{ quantity: 1, unitPrice: 5000 }],
  };
  const updateMany = mock((_args: UpdateArgs): Promise<{ count: number }> => Promise.resolve({ count: updatedCount }));
  const prisma = {
    invoice: {
      findFirst: mock((): Promise<typeof invoice> => Promise.resolve(invoice)),
      updateMany,
    },
    systemSettings: {
      findUnique: mock(() =>
        Promise.resolve({
          stripeConnectEnabled: true,
          stripeConnectAccountId: "acct_1",
          stripeSecretKey: "enc",
          stripePaymentMethods: null,
        }),
      ),
    },
    projectClient: { findFirst: mock(() => Promise.resolve({ id: "pc-1" })) },
  };
  const config = {
    get: (key: string, fallback?: string): string | undefined => {
      if (key === "WEB_URL") return "http://localhost:3000";
      if (key === "API_URL") return "http://localhost:3001";
      if (key === "STRIPE_CURRENCY") return currency;
      return fallback;
    },
    getOrThrow: (): string => "x".repeat(32),
  };
  const notifyInvoicePaid = mock((): void => undefined);
  const recordInvoicePaid = mock((): Promise<void> => Promise.resolve());
  const endpointUpdate = mock((): Promise<unknown> => Promise.resolve({}));
  const retrieve = mock((): Promise<unknown> => Promise.resolve({ status: "expired" }));

  // An org's Stripe account whose endpoint predates the async payment events.
  const orgStripe = {
    webhookEndpoints: {
      list: mock(() =>
        Promise.resolve({
          data: [
            { id: "we_1", url: ENDPOINT_URL, enabled_events: ["checkout.session.completed", "checkout.session.expired"] },
            { id: "we_2", url: "https://elsewhere.example/hook", enabled_events: ["charge.succeeded"] },
          ],
        }),
      ),
      update: endpointUpdate,
    },
  };

  class TestPaymentsService extends PaymentsService {
    protected override createStripeClient(): Stripe {
      return orgStripe as unknown as Stripe;
    }
  }

  const service = new TestPaymentsService(
    prisma as unknown as PrismaService,
    { stripe: { checkout: { sessions: { retrieve } } } } as unknown as StripeService,
    { decrypt: (): string => "sk_test_org" } as unknown as SettingsService,
    config as unknown as ConfigService,
    { notifyInvoicePaid } as unknown as NotificationsService,
    { recordInvoicePaid } as unknown as ContactSyncService,
  );
  return { service, updateMany, notifyInvoicePaid, recordInvoicePaid, endpointUpdate, retrieve };
}

function checkoutEvent(
  type: string,
  paymentStatus: string,
  account?: string,
  amountTotal: number = 5000,
  currency: string | null = "usd",
): Stripe.Event {
  return {
    type,
    account,
    data: {
      object: {
        id: "cs_1",
        object: "checkout.session",
        payment_status: paymentStatus,
        payment_intent: "pi_1",
        amount_total: amountTotal,
        currency,
        metadata: { invoiceId: "inv-1", organizationId: "org-1" },
      },
    },
  } as unknown as Stripe.Event;
}

function updates(h: Harness): UpdateArgs[] {
  return (h.updateMany.mock.calls as unknown as [UpdateArgs][]).map((c) => c[0]);
}

describe("PaymentsService checkout webhooks", () => {
  test("paidAmount is stored in hundredths for zero- and three-decimal currencies", async () => {
    const jpy = makeHarness(1, "jpy");
    await jpy.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "paid", undefined, 1000, "jpy"), "org-1");
    expect(updates(jpy)[0].data).toMatchObject({ paidAmount: 100000 });

    const kwd = makeHarness(1, "kwd");
    await kwd.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "paid", undefined, 12340, "kwd"), "org-1");
    expect(updates(kwd)[0].data).toMatchObject({ paidAmount: 1234 });
  });

  test("without a session currency, paidAmount uses the invoice's own currency", async () => {
    const h = makeHarness(1, "usd", "jpy");
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "paid", undefined, 1000, null), "org-1");
    expect(updates(h)[0].data).toMatchObject({ paidAmount: 100000 });
  });

  test("paidAmount uses the session's currency, not the current setting", async () => {
    const h = makeHarness(1, "jpy");
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "paid", undefined, 5000, "usd"), "org-1");
    expect(updates(h)[0].data).toMatchObject({ paidAmount: 5000 });
  });

  test("a completed card checkout marks the invoice paid and fires paid side effects", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "paid"), "org-1");

    expect(updates(h)).toHaveLength(1);
    expect(updates(h)[0].data).toMatchObject({ status: "paid", paidAmount: 5000, stripePaymentIntentId: "pi_1" });
    expect(h.notifyInvoicePaid).toHaveBeenCalledWith("inv-1");
    expect(h.recordInvoicePaid).toHaveBeenCalledWith("inv-1");
  });

  test("a completed bank-debit checkout leaves the invoice unpaid", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "unpaid"), "org-1");

    expect(updates(h)).toHaveLength(0);
    expect(h.notifyInvoicePaid).not.toHaveBeenCalled();
    expect(h.recordInvoicePaid).not.toHaveBeenCalled();
  });

  test("a pending debit adds the async events to an org endpoint that lacks them", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "unpaid"), "org-1");

    expect(h.endpointUpdate).toHaveBeenCalledTimes(1);
    expect(h.endpointUpdate).toHaveBeenCalledWith("we_1", {
      enabled_events: [
        "checkout.session.completed",
        "checkout.session.expired",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed",
      ],
    });
  });

  test("a pending debit on a Connect account does not touch org endpoints", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.completed", "unpaid", "acct_1"));

    expect(updates(h)).toHaveLength(0);
    expect(h.endpointUpdate).not.toHaveBeenCalled();
  });

  test("async_payment_succeeded marks the invoice paid (Connect)", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.async_payment_succeeded", "paid", "acct_1"));

    expect(updates(h)[0].data).toMatchObject({ status: "paid" });
    expect(h.notifyInvoicePaid).toHaveBeenCalledTimes(1);
  });

  test("a repeated async_payment_succeeded does not notify again", async () => {
    const h = makeHarness(0);
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.async_payment_succeeded", "paid"), "org-1");

    expect(updates(h)[0].where).toMatchObject({ id: "inv-1", status: { not: "paid" } });
    expect(h.notifyInvoicePaid).not.toHaveBeenCalled();
    expect(h.recordInvoicePaid).not.toHaveBeenCalled();
  });

  test("async_payment_succeeded from another account is ignored", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.async_payment_succeeded", "paid", "acct_other"));

    expect(updates(h)).toHaveLength(0);
    expect(h.notifyInvoicePaid).not.toHaveBeenCalled();
  });

  test("async_payment_failed returns an invoice paid by that payment to unpaid and frees checkout", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.async_payment_failed", "unpaid"), "org-1");

    expect(updates(h)).toEqual([
      {
        where: { id: "inv-1", status: "paid", stripePaymentIntentId: "pi_1" },
        data: { status: "sent", paidAt: null, paidAmount: null, stripePaymentIntentId: null },
      },
      {
        where: { id: "inv-1", stripeCheckoutSessionId: "cs_1" },
        data: { stripeCheckoutSessionId: null },
      },
    ]);
    expect(h.notifyInvoicePaid).not.toHaveBeenCalled();
  });

  test("async_payment_failed for another org's invoice changes nothing", async () => {
    const h = makeHarness();
    await h.service.handleWebhookEvent(checkoutEvent("checkout.session.async_payment_failed", "unpaid"), "org-2");

    expect(updates(h)).toHaveLength(0);
  });

  test("new org endpoints are registered for the async payment events", () => {
    expect(PaymentsService.WEBHOOK_EVENTS).toContain("checkout.session.async_payment_succeeded");
    expect(PaymentsService.WEBHOOK_EVENTS).toContain("checkout.session.async_payment_failed");
  });
});

describe("PaymentsService.createCheckoutSession with a debit in flight", () => {
  const returnUrl: string = "http://localhost:3000/portal/invoices/inv-1";

  test("refuses a second checkout while the first payment is processing", async () => {
    const h = makeHarness();
    h.retrieve.mockImplementation(() => Promise.resolve({ status: "complete", payment_status: "unpaid" }));

    const err: unknown = await h.service
      .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).message).toContain("already processing");
  });

  test("reuses an open session", async () => {
    const h = makeHarness();
    h.retrieve.mockImplementation(() =>
      Promise.resolve({ status: "open", url: "https://checkout.stripe.com/x", amount_total: 5000, currency: "usd" }),
    );

    const res = await h.service.createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
    expect(res).toEqual({ url: "https://checkout.stripe.com/x" });
  });
});
