import { describe, expect, test } from "bun:test";
import { fromStripeAmount, isWholeUnitCurrency, toStripeAmount } from "./index";

describe("toStripeAmount", () => {
  test("two-decimal currencies pass through unchanged", () => {
    expect(toStripeAmount(1234, "usd")).toBe(1234);
    expect(toStripeAmount(1234, "EUR")).toBe(1234);
  });

  test("zero-decimal currencies send whole units", () => {
    expect(toStripeAmount(100000, "jpy")).toBe(1000);
    expect(toStripeAmount(100000, "KRW")).toBe(1000);
  });

  test("zero-decimal currencies round fractional amounts", () => {
    expect(toStripeAmount(1050, "jpy")).toBe(11);
    expect(toStripeAmount(1049, "jpy")).toBe(10);
  });

  test("three-decimal currencies send thousandths ending in 0", () => {
    expect(toStripeAmount(1234, "kwd")).toBe(12340);
    expect(toStripeAmount(1234, "bhd") % 10).toBe(0);
  });

  test("ISK and UGX send two-decimal amounts rounded to whole units", () => {
    expect(toStripeAmount(123456, "ugx")).toBe(123500);
    expect(toStripeAmount(50000, "isk")).toBe(50000);
  });
});

describe("fromStripeAmount", () => {
  test("is the inverse of toStripeAmount for whole amounts", () => {
    for (const currency of ["usd", "jpy", "kwd", "isk", "ugx"]) {
      expect(fromStripeAmount(toStripeAmount(100000, currency), currency)).toBe(100000);
    }
  });

  test("converts each class back to hundredths", () => {
    expect(fromStripeAmount(1000, "jpy")).toBe(100000);
    expect(fromStripeAmount(12340, "kwd")).toBe(1234);
    expect(fromStripeAmount(5000, "usd")).toBe(5000);
  });

  test("a third KWD decimal rounds to the nearest hundredth", () => {
    expect(fromStripeAmount(12345, "kwd")).toBe(1235);
  });
});

describe("isWholeUnitCurrency", () => {
  test("is true for zero-decimal currencies and for ISK and UGX", () => {
    for (const currency of ["jpy", "krw", "vnd", "isk", "ugx", "JPY"]) {
      expect(isWholeUnitCurrency(currency)).toBe(true);
    }
  });

  test("is false for two- and three-decimal currencies", () => {
    for (const currency of ["usd", "eur", "kwd", "huf"]) {
      expect(isWholeUnitCurrency(currency)).toBe(false);
    }
  });
});
