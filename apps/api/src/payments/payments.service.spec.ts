import { describe, test, expect, mock } from "bun:test";
import { BadRequestException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { PaymentsService } from "./payments.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "../billing/stripe.service";
import type { SettingsService } from "../settings/settings.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ContactSyncService } from "../contact-sync/contact-sync.service";
import type Stripe from "stripe";

interface InvoiceWhere {
  id: string;
  organizationId: string;
  status?: { notIn?: string[] };
}

// A findFirst that honours the status filter, so the test checks what a client
// would actually get back rather than the shape of the query.
interface StripeCheckoutMock {
  retrieve: (id: string) => Promise<unknown>;
  create: (params: unknown) => Promise<unknown>;
  expire?: (id: string) => Promise<unknown>;
}

interface InvoiceOverrides {
  type?: string;
  currency?: string | null;
  amount?: number | null;
  lineItems?: { description: string; quantity: number; unitPrice: number }[];
}

interface InvoiceUpdateWhere {
  id?: string;
  stripeCheckoutSessionId?: string | null;
  OR?: InvoiceUpdateWhere[];
}

// An updateMany that honours its conditions, so races between checkout and webhooks show.
function matchesInvoice(invoice: { id: string; stripeCheckoutSessionId: string | null }, where: InvoiceUpdateWhere): boolean {
  if (where.id !== undefined && where.id !== invoice.id) return false;
  if ("stripeCheckoutSessionId" in where && where.stripeCheckoutSessionId !== invoice.stripeCheckoutSessionId) return false;
  if (where.OR && !where.OR.some((w: InvoiceUpdateWhere) => matchesInvoice(invoice, w))) return false;
  return true;
}

/** The invoice row behind the last service makeService built. */
let currentInvoice: { stripeCheckoutSessionId: string | null } = { stripeCheckoutSessionId: null };

function makeService(
  status: string,
  existingSessionId: string | null = null,
  checkoutSessions: StripeCheckoutMock | null = null,
  currency: string = "usd",
  overrides: InvoiceOverrides = {},
  paymentMethods: string[] | null = null,
): PaymentsService {
  const invoice = {
    id: "inv-1",
    organizationId: "org-1",
    projectId: "p-1",
    status,
    type: "uploaded",
    amount: 5000,
    invoiceNumber: "INV-1",
    stripeCheckoutSessionId: existingSessionId,
    lineItems: [],
    ...overrides,
  };
  currentInvoice = invoice;
  const prisma = {
    invoice: {
      findFirst: mock(({ where }: { where: InvoiceWhere }) =>
        Promise.resolve(where.status?.notIn?.includes(invoice.status) ? null : { ...invoice }),
      ),
      updateMany: mock(({ where, data }: { where: InvoiceUpdateWhere; data: Record<string, unknown> }) => {
        if (!matchesInvoice(invoice, where)) return Promise.resolve({ count: 0 });
        Object.assign(invoice, data);
        return Promise.resolve({ count: 1 });
      }),
    },
    systemSettings: {
      findUnique: mock(() =>
        Promise.resolve({ stripeConnectEnabled: true, stripeConnectAccountId: "acct_1", stripePaymentMethods: paymentMethods }),
      ),
    },
    projectClient: { findFirst: mock(() => Promise.resolve({ id: "pc-1" })) },
  };
  const config = {
    get: (key: string, fallback?: string) => {
      if (key === "WEB_URL") return "http://localhost:3000";
      if (key === "STRIPE_CURRENCY") return currency;
      return fallback;
    },
    getOrThrow: () => "x".repeat(32),
  };
  return new PaymentsService(
    prisma as unknown as PrismaService,
    { stripe: { checkout: { sessions: checkoutSessions ?? {} } } } as unknown as StripeService,
    {} as SettingsService,
    config as unknown as ConfigService,
    {} as NotificationsService,
    {} as ContactSyncService,
  );
}

const returnUrl = "http://localhost:3000/portal/invoices/inv-1";

function checkout(status: string): Promise<unknown> {
  return makeService(status)
    .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)
    .catch((e: unknown) => e);
}

describe("PaymentsService.createCheckoutSession", () => {
  for (const status of ["draft", "cancelled"]) {
    test(`a ${status} invoice is not found for a client`, async () => {
      expect(await checkout(status)).toBeInstanceOf(NotFoundException);
    });
  }

  test("a paid invoice is still rejected as unpayable", async () => {
    expect(await checkout("paid")).toBeInstanceOf(BadRequestException);
  });
});

describe("PaymentsService.createCheckoutSession — existing Stripe session", () => {
  function stripeError(code: string, statusCode: number): Error {
    return Object.assign(new Error(code), { type: "StripeInvalidRequestError", code, statusCode });
  }

  function checkoutWith(retrieve: () => Promise<unknown>): {
    result: Promise<unknown>;
    create: ReturnType<typeof mock>;
  } {
    const create = mock(() => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    const result = makeService("sent", "cs_old", { retrieve, create })
      .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)
      .catch((e: unknown) => e);
    return { result, create };
  }

  test("a debit still clearing blocks a second payment", async () => {
    const { result, create } = checkoutWith(() =>
      Promise.resolve({ status: "complete", payment_status: "unpaid", url: null }),
    );
    expect(await result).toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  test("a network or API error retrieving the session does not open a new one", async () => {
    const { result, create } = checkoutWith(() => Promise.reject(new Error("socket hang up")));
    expect(await result).toBeInstanceOf(ServiceUnavailableException);
    expect(create).not.toHaveBeenCalled();
  });

  test("a Stripe 5xx retrieving the session does not open a new one", async () => {
    const { result, create } = checkoutWith(() => Promise.reject(stripeError("api_error", 500)));
    expect(await result).toBeInstanceOf(ServiceUnavailableException);
    expect(create).not.toHaveBeenCalled();
  });

  test("a session Stripe no longer has (resource_missing) is replaced", async () => {
    const { result, create } = checkoutWith(() => Promise.reject(stripeError("resource_missing", 404)));
    expect(await result).toEqual({ url: "https://checkout.stripe.com/new" });
    expect(create).toHaveBeenCalled();
  });

  test("an open session for the right amount is reused", async () => {
    const { result, create } = checkoutWith(() =>
      Promise.resolve({ status: "open", url: "https://checkout.stripe.com/old", amount_total: 5000, currency: "usd" }),
    );
    expect(await result).toEqual({ url: "https://checkout.stripe.com/old" });
    expect(create).not.toHaveBeenCalled();
  });

  test("an open session priced differently is expired and replaced", async () => {
    const expire = mock((_id: string) => Promise.resolve({}));
    const create = mock(() => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    const retrieve = (): Promise<unknown> =>
      Promise.resolve({ status: "open", url: "https://checkout.stripe.com/old", amount_total: 500000, currency: "usd" });
    const result = await makeService("sent", "cs_old", { retrieve, create, expire })
      .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
    expect(expire).toHaveBeenCalled();
    expect(expire.mock.calls[0][0]).toBe("cs_old");
    expect(result).toEqual({ url: "https://checkout.stripe.com/new" });
  });

  test("a replacement session is saved even when the expired webhook clears the old one first", async () => {
    const create = mock(() => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    const retrieve = (): Promise<unknown> =>
      Promise.resolve({ id: "cs_old", status: "open", url: "https://checkout.stripe.com/old", amount_total: 1, currency: "usd" });
    // Stripe delivers checkout.session.expired before the new session is stored.
    const expire = mock((id: string) =>
      service.handleWebhookEvent({
        type: "checkout.session.expired",
        data: { object: { id, metadata: { invoiceId: "inv-1" } } },
      } as unknown as Stripe.Event),
    );
    const service: PaymentsService = makeService("sent", "cs_old", { retrieve, create, expire });
    await service.createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
    expect(currentInvoice.stripeCheckoutSessionId).toBe("cs_new");
  });

  test("a replacement session does not overwrite one a concurrent checkout saved", async () => {
    const create = mock(() => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    const retrieve = (): Promise<unknown> => Promise.resolve({ status: "expired", url: null });
    const expire = mock(() => Promise.resolve({}));
    const service: PaymentsService = makeService("sent", "cs_old", { retrieve, create, expire });
    // Another Pay click replaced cs_old while this one was talking to Stripe.
    create.mockImplementation(() => {
      currentInvoice.stripeCheckoutSessionId = "cs_other";
      return Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" });
    });
    // cs_other isn't open here either, so the client is asked to try again rather than given cs_new.
    await expect(service.createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(currentInvoice.stripeCheckoutSessionId).toBe("cs_other");
  });

  test("losing to a concurrent checkout cancels this session and returns the saved one", async () => {
    const sessions: Record<string, unknown> = {
      cs_old: { id: "cs_old", status: "expired", url: null },
      cs_other: { id: "cs_other", status: "open", url: "https://checkout.stripe.com/other", amount_total: 1, currency: "usd" },
    };
    const retrieve = mock((id: string): Promise<unknown> => Promise.resolve(sessions[id]));
    const expire = mock(() => Promise.resolve({}));
    const create = mock(() => {
      // Another Pay click saved its session while this one was talking to Stripe.
      currentInvoice.stripeCheckoutSessionId = "cs_other";
      return Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" });
    });
    const service: PaymentsService = makeService("sent", "cs_old", { retrieve, create, expire });
    const result = await service.createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
    // The unsaved session could still be paid, so it is cancelled and never handed out.
    expect(expire.mock.calls.map((c: unknown[]) => c[0])).toContain("cs_new");
    expect(result).toEqual({ url: "https://checkout.stripe.com/other" });
    expect(currentInvoice.stripeCheckoutSessionId).toBe("cs_other");
  });

  test("losing to a concurrent checkout never returns this session's link if it can't be cancelled", async () => {
    const retrieve = (): Promise<unknown> => Promise.resolve({ status: "expired", url: null });
    const expire = mock(() => Promise.reject(new Error("socket hang up")));
    const create = mock(() => {
      currentInvoice.stripeCheckoutSessionId = "cs_other";
      return Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" });
    });
    const service: PaymentsService = makeService("sent", "cs_old", { retrieve, create, expire });
    await expect(service.createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  test("a mispriced open session that can't be expired is not replaced", async () => {
    const expire = mock(() => Promise.reject(new Error("socket hang up")));
    const create = mock(() => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    const retrieve = (): Promise<unknown> =>
      Promise.resolve({ status: "open", url: "https://checkout.stripe.com/old", amount_total: 1, currency: "usd" });
    const result = await makeService("sent", "cs_old", { retrieve, create, expire })
      .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl)
      .catch((e: unknown) => e);
    expect(result).toBeInstanceOf(ServiceUnavailableException);
    expect(create).not.toHaveBeenCalled();
  });

  test("an expired session is replaced", async () => {
    const { result, create } = checkoutWith(() => Promise.resolve({ status: "expired", url: null }));
    expect(await result).toEqual({ url: "https://checkout.stripe.com/new" });
    expect(create).toHaveBeenCalled();
  });
});

describe("PaymentsService.createCheckoutSession — currency units", () => {
  interface LineItemParam {
    price_data: { currency: string; unit_amount: number };
    quantity: number;
  }

  async function lineItemsFor(currency: string, overrides: InvoiceOverrides): Promise<LineItemParam[]> {
    const create = mock((_params: unknown) => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
    await makeService("sent", null, { retrieve: () => Promise.resolve(null), create }, currency, overrides)
      .createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
    const params = create.mock.calls[0][0] as { line_items: LineItemParam[] };
    return params.line_items;
  }

  test("a ¥1,000 invoice charges 1000 yen, not 100000", async () => {
    const [item] = await lineItemsFor("jpy", { amount: 100000 });
    expect(item.price_data).toMatchObject({ currency: "jpy", unit_amount: 1000 });
  });

  test("a 12.34 KWD line item charges 12340 thousandths", async () => {
    const [item] = await lineItemsFor("kwd", {
      type: "itemized",
      amount: null,
      lineItems: [{ description: "Design", quantity: 2, unitPrice: 1234 }],
    });
    expect(item.price_data).toMatchObject({ currency: "kwd", unit_amount: 12340 });
    expect(item.quantity).toBe(2);
  });

  test("fractional yen line items are charged as one line for the rounded total", async () => {
    const items = await lineItemsFor("jpy", {
      type: "itemized",
      amount: null,
      lineItems: [{ description: "Design", quantity: 3, unitPrice: 1050 }],
    });
    expect(items).toHaveLength(1);
    expect(items[0].price_data.unit_amount).toBe(32);
    expect(items[0].quantity).toBe(1);
  });

  test("an invoice is charged in the currency stamped on it, not the current setting", async () => {
    const [item] = await lineItemsFor("usd", { amount: 100000, currency: "jpy" });
    expect(item.price_data).toMatchObject({ currency: "jpy", unit_amount: 1000 });
  });

  test("an invoice from before currencies were stamped uses the instance currency", async () => {
    const [item] = await lineItemsFor("eur", { amount: 5000, currency: null });
    expect(item.price_data).toMatchObject({ currency: "eur", unit_amount: 5000 });
  });

  test("ACH is offered only for USD invoices, whatever was saved", async () => {
    async function methodsFor(invoiceCurrency: string): Promise<string[]> {
      const create = mock((_params: unknown) => Promise.resolve({ id: "cs_new", url: "https://checkout.stripe.com/new" }));
      await makeService(
        "sent",
        null,
        { retrieve: () => Promise.resolve(null), create },
        "usd",
        { amount: 5000, currency: invoiceCurrency },
        ["card", "us_bank_account"],
      ).createCheckoutSession("inv-1", "user-1", "org-1", returnUrl, returnUrl);
      return (create.mock.calls[0][0] as { payment_method_types: string[] }).payment_method_types;
    }
    expect(await methodsFor("usd")).toEqual(["card", "us_bank_account"]);
    expect(await methodsFor("eur")).toEqual(["card"]);
  });

  test("a USD invoice is unchanged", async () => {
    const [item] = await lineItemsFor("usd", { amount: 5000 });
    expect(item.price_data).toMatchObject({ currency: "usd", unit_amount: 5000 });
  });
});
