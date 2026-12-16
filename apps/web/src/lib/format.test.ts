import { describe, expect, it } from "bun:test";
import { currencyStep, currencySymbol, formatCurrency, invoiceTotal, otherCurrencyNote, parseAmountInput } from "./format";

describe("formatCurrency", () => {
  it("defaults to USD", () => {
    expect(formatCurrency(123456)).toBe("$1,234.56");
  });

  it("formats in the given currency", () => {
    expect(formatCurrency(123456, "eur")).toContain("€");
    expect(formatCurrency(123456, "gbp")).toContain("£");
  });

  it("accepts upper or lower case codes", () => {
    expect(formatCurrency(100, "EUR")).toBe(formatCurrency(100, "eur"));
  });
});

describe("currencySymbol", () => {
  it("returns the symbol for a currency", () => {
    expect(currencySymbol()).toBe("$");
    expect(currencySymbol("eur")).toBe("€");
    expect(currencySymbol("gbp")).toBe("£");
  });

  it("falls back to $ for an invalid code", () => {
    expect(currencySymbol("nope")).toBe("$");
  });
});

describe("invoiceTotal", () => {
  it("uses the amount of an uploaded invoice", () => {
    expect(invoiceTotal({ type: "uploaded", amount: 5000, lineItems: [] })).toBe(5000);
  });

  it("sums line items when the invoice was built in Atrium", () => {
    const lineItems = [
      { quantity: 2, unitPrice: 1500 },
      { quantity: 1, unitPrice: 250 },
    ];
    expect(invoiceTotal({ type: "standard", amount: null, lineItems })).toBe(3250);
  });

  it("is 0 when there is nothing to add up", () => {
    expect(invoiceTotal({ type: "uploaded", amount: null })).toBe(0);
    expect(invoiceTotal({ type: "standard", amount: null })).toBe(0);
  });
});

describe("currencyStep", () => {
  it("is 1 for currencies without minor units", () => {
    expect(currencyStep("jpy")).toBe("1");
    expect(currencyStep("isk")).toBe("1");
  });

  it("is 0.01 for two- and three-decimal currencies, which store hundredths", () => {
    expect(currencyStep("usd")).toBe("0.01");
    expect(currencyStep("kwd")).toBe("0.01");
  });
});

describe("parseAmountInput", () => {
  it("stores hundredths", () => {
    expect(parseAmountInput("12.34", "usd")).toBe(1234);
    expect(parseAmountInput("1000", "jpy")).toBe(100000);
  });

  it("rounds whole-unit currencies to whole units", () => {
    expect(parseAmountInput("10.5", "jpy")).toBe(1100);
    expect(parseAmountInput("10.4", "isk")).toBe(1000);
  });

  it("treats an empty field as zero", () => {
    expect(parseAmountInput("", "usd")).toBe(0);
  });
});

describe("otherCurrencyNote", () => {
  it("is empty when every invoice is in the workspace currency", () => {
    expect(otherCurrencyNote(0)).toBe("");
    expect(otherCurrencyNote(undefined)).toBe("");
  });

  it("says how many invoices in other currencies the total leaves out", () => {
    expect(otherCurrencyNote(1)).toBe("Excludes 1 invoice in another currency");
    expect(otherCurrencyNote(3)).toBe("Excludes 3 invoices in other currencies");
  });
});
