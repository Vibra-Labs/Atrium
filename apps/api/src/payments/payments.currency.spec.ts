import { describe, expect, mock, test } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { PaymentsService } from "./payments.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { StripeService } from "../billing/stripe.service";
import type { SettingsService } from "../settings/settings.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ContactSyncService } from "../contact-sync/contact-sync.service";

interface Saved {
  currency?: string | null;
  stripePaymentMethods?: string[];
}

interface UpsertArgs {
  create: Saved;
  update: Saved;
}

function harness(saved: Saved | null, instanceCurrency: string = "usd") {
  const upsert = mock((args: UpsertArgs) => Promise.resolve({ ...saved, ...args.update }));
  const prisma = {
    systemSettings: {
      findUnique: mock(() => Promise.resolve(saved)),
      upsert,
    },
  };
  const config = {
    get: (key: string, fallback?: string) => {
      if (key === "WEB_URL") return "http://localhost:3000";
      if (key === "STRIPE_CURRENCY") return instanceCurrency;
      return fallback;
    },
    getOrThrow: () => "x".repeat(32),
  };
  const service: PaymentsService = new PaymentsService(
    prisma as unknown as PrismaService,
    {} as StripeService,
    {} as SettingsService,
    config as unknown as ConfigService,
    {} as NotificationsService,
    {} as ContactSyncService,
  );
  return { service, upsert };
}

describe("PaymentsService workspace currency", () => {
  test("reports the workspace's own currency, and the instance default it overrides", async () => {
    const { service } = harness({ currency: "gbp" }, "eur");
    expect(await service.getWorkspaceCurrency("org-1")).toEqual({ currency: "gbp", defaultCurrency: "eur" });
  });

  test("without a setting, the workspace uses the instance default", async () => {
    const { service } = harness(null, "eur");
    expect(await service.getWorkspaceCurrency("org-1")).toEqual({ currency: "eur", defaultCurrency: "eur" });
  });

  test("rejects a code that isn't an ISO 4217 currency", async () => {
    const { service, upsert } = harness(null);
    await expect(service.saveWorkspaceCurrency("org-1", "abc")).rejects.toBeInstanceOf(BadRequestException);
    expect(upsert).not.toHaveBeenCalled();
  });

  test("saves the code lowercased", async () => {
    const { service, upsert } = harness({ stripePaymentMethods: ["card"] });
    await service.saveWorkspaceCurrency("org-1", "EUR");
    expect(upsert.mock.calls[0][0].update.currency).toBe("eur");
  });

  test("switching currency leaves saved payment methods alone, so open USD invoices keep ACH", async () => {
    const { service, upsert } = harness({ stripePaymentMethods: ["card", "us_bank_account"] });
    await service.saveWorkspaceCurrency("org-1", "eur");
    expect(upsert.mock.calls[0][0].update).toEqual({ currency: "eur" });
  });

  test("rejects a currency Stripe can't charge in", async () => {
    const { service } = harness(null);
    await expect(service.saveWorkspaceCurrency("org-1", "xau")).rejects.toBeInstanceOf(BadRequestException);
  });
});
