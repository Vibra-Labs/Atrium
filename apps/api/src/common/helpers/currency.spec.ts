import { describe, expect, it } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { getCurrency, invoiceCurrency } from "./currency";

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
