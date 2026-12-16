import { Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { DEFAULT_CURRENCY, STRIPE_CURRENCIES } from "@atrium/shared";
import { Prisma } from "@atrium/database";

const logger = new Logger("Currency");
let warnedFor: string | null = null;

function isValidCurrency(code: string): boolean {
  try {
    new Intl.NumberFormat("en-US", { style: "currency", currency: code });
    return true;
  } catch (err) {
    logger.debug(`Rejected currency code "${code}": ${(err as Error).message}`);
    return false;
  }
}

/**
 * The instance-wide ISO 4217 currency (lowercase), from STRIPE_CURRENCY.
 * An invalid code falls back to USD everywhere, so display and Stripe agree.
 */
export function getCurrency(config: ConfigService): string {
  const value: string = (config.get<string>("STRIPE_CURRENCY")?.trim() || DEFAULT_CURRENCY).toLowerCase();
  if (isValidCurrency(value)) return value;
  if (warnedFor !== value) {
    logger.warn(`STRIPE_CURRENCY "${value}" is not a valid ISO 4217 code; using ${DEFAULT_CURRENCY}`);
    warnedFor = value;
  }
  return DEFAULT_CURRENCY;
}

/**
 * The currency an invoice is in: the one stamped on it at creation, or the
 * instance currency for invoices created before currencies were stamped.
 */
export function invoiceCurrency(invoice: { currency: string | null }, config: ConfigService): string {
  return invoice.currency || getCurrency(config);
}

const SUPPORTED: ReadonlySet<string> = new Set(STRIPE_CURRENCIES);

/** Whether a workspace can use `code`: an ISO 4217 currency Stripe can charge in. */
export function isSupportedCurrency(code: string): boolean {
  return SUPPORTED.has(code.trim().toLowerCase());
}

interface CurrencySettingsReader {
  systemSettings: {
    findUnique(args: {
      where: { organizationId: string };
      select: { currency: true };
    }): Promise<{ currency: string | null } | null>;
  };
}

/**
 * The currency a workspace issues new invoices in: its own setting, else the
 * instance currency (STRIPE_CURRENCY), else usd.
 */
export async function workspaceCurrency(
  prisma: CurrencySettingsReader,
  organizationId: string,
  config: ConfigService,
): Promise<string> {
  const settings = await prisma.systemSettings.findUnique({
    where: { organizationId },
    select: { currency: true },
  });
  return settings?.currency || getCurrency(config);
}

/**
 * SQL condition: invoice `i` is in its workspace's currency. Totals add only these
 * invoices, so amounts in different currencies are never summed together.
 */
export function inWorkspaceCurrencySql(organizationId: string, config: ConfigService): Prisma.Sql {
  const fallback: string = getCurrency(config);
  return Prisma.sql`COALESCE(i."currency", ${fallback}) = COALESCE(
    (SELECT s."currency" FROM "system_settings" s WHERE s."organizationId" = ${organizationId}),
    ${fallback}
  )`;
}
