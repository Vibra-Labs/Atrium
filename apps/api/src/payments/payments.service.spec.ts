import { describe, test, expect, mock } from "bun:test";
import { BadRequestException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { PaymentsService } from "./payments.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "../billing/stripe.service";
import type { SettingsService } from "../settings/settings.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ContactSyncService } from "../contact-sync/contact-sync.service";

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
}

function makeService(
  status: string,
  existingSessionId: string | null = null,
  checkoutSessions: StripeCheckoutMock | null = null,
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
  };
  const prisma = {
    invoice: {
      findFirst: mock(({ where }: { where: InvoiceWhere }) =>
        Promise.resolve(where.status?.notIn?.includes(invoice.status) ? null : invoice),
      ),
      updateMany: mock(() => Promise.resolve({ count: 1 })),
    },
    systemSettings: {
      findUnique: mock(() =>
        Promise.resolve({ stripeConnectEnabled: true, stripeConnectAccountId: "acct_1", stripePaymentMethods: null }),
      ),
    },
    projectClient: { findFirst: mock(() => Promise.resolve({ id: "pc-1" })) },
  };
  const config = {
    get: (key: string, fallback?: string) => (key === "WEB_URL" ? "http://localhost:3000" : fallback),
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

  test("an expired session is replaced", async () => {
    const { result, create } = checkoutWith(() => Promise.resolve({ status: "expired", url: null }));
    expect(await result).toEqual({ url: "https://checkout.stripe.com/new" });
    expect(create).toHaveBeenCalled();
  });
});
