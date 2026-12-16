import { describe, expect, it } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { getCurrency, invoiceCurrency, isSupportedCurrency, workspaceCurrency } from "./currency";

const makeConfig = (value?: string): ConfigService =>
  ({ get: () => value }) as unknown as ConfigService;

describe("getCurrency", () => {
  it("defaults to usd", () => {
    expect(getCurrency(makeConfig())).toBe("usd");
  });

  it("lowercases STRIPE_CURRENCY", () => {
    expect(getCurrency(makeConfig("EUR"))).toBe("eur");
  });

  it("falls back to usd for an invalid code", () => {
    expect(getCurrency(makeConfig("euro"))).toBe("usd");
  });

  it("treats a blank value as unset", () => {
    expect(getCurrency(makeConfig("  "))).toBe("usd");
  });
});

describe("invoiceCurrency", () => {
  it("uses the currency stamped on the invoice", () => {
    expect(invoiceCurrency({ currency: "eur" }, makeConfig("usd"))).toBe("eur");
  });

  it("falls back to the instance currency for invoices created before stamping", () => {
    expect(invoiceCurrency({ currency: null }, makeConfig("gbp"))).toBe("gbp");
    expect(invoiceCurrency({ currency: null }, makeConfig())).toBe("usd");
  });
});

describe("isSupportedCurrency", () => {
  it("accepts ISO 4217 codes in either case", () => {
    expect(isSupportedCurrency("eur")).toBe(true);
    expect(isSupportedCurrency("JPY")).toBe(true);
  });

  it("rejects codes Stripe can't charge in, and junk", () => {
    expect(isSupportedCurrency("abc")).toBe(false);
    expect(isSupportedCurrency("xau")).toBe(false);
    expect(isSupportedCurrency("euro")).toBe(false);
    expect(isSupportedCurrency("")).toBe(false);
  });
});

describe("workspaceCurrency", () => {
  const prismaWith = (currency: string | null | undefined) =>
    ({
      systemSettings: {
        findUnique: () => Promise.resolve(currency === undefined ? null : { currency }),
      },
    }) as never;

  it("uses the workspace's own setting first", async () => {
    expect(await workspaceCurrency(prismaWith("gbp"), "org-1", makeConfig("eur"))).toBe("gbp");
  });

  it("falls back to STRIPE_CURRENCY, then usd", async () => {
    expect(await workspaceCurrency(prismaWith(null), "org-1", makeConfig("eur"))).toBe("eur");
    expect(await workspaceCurrency(prismaWith(undefined), "org-1", makeConfig())).toBe("usd");
  });
});
