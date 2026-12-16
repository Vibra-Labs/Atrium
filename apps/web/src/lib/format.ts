import { DEFAULT_CURRENCY, formatMoney, isWholeUnitCurrency } from "@atrium/shared";

export function formatCurrency(cents: number, currency?: string): string {
  return formatMoney(cents, currency);
}

interface InvoiceAmounts {
  type: string;
  amount?: number | null;
  lineItems?: { quantity: number; unitPrice: number }[];
}

/** An invoice's total in cents: the stored amount for uploaded PDFs, otherwise the sum of its line items. */
export function invoiceTotal(invoice: InvoiceAmounts): number {
  if (invoice.type === "uploaded") return invoice.amount ?? 0;
  return (invoice.lineItems ?? []).reduce((sum, li) => sum + li.quantity * li.unitPrice, 0);
}

/** The symbol for a currency, e.g. "€" for "eur". */
export function currencySymbol(currency: string = DEFAULT_CURRENCY): string {
  try {
    const parts = new Intl.NumberFormat("en-US", { style: "currency", currency }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? "$";
  } catch (err) {
    console.error(`Invalid currency code "${currency}"`, err);
    return "$";
  }
}

/** The `step` for an amount input: whole units for JPY and the like, hundredths otherwise (amounts are stored in hundredths). */
export function currencyStep(currency: string = DEFAULT_CURRENCY): string {
  return isWholeUnitCurrency(currency) ? "1" : "0.01";
}

/** Parses an amount input into hundredths, rounding to whole units where the currency has no minor unit. */
export function parseAmountInput(value: string, currency: string = DEFAULT_CURRENCY): number {
  const amount: number = parseFloat(value || "0");
  return isWholeUnitCurrency(currency) ? Math.round(amount) * 100 : Math.round(amount * 100);
}

/** A note for totals that leave out invoices in other currencies; empty when none were left out. */
export function otherCurrencyNote(count: number | undefined): string {
  if (!count) return "";
  return count === 1 ? "Excludes 1 invoice in another currency" : `Excludes ${count} invoices in other currencies`;
}
