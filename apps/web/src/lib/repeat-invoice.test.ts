import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { EMPTY_REPEAT, defaultNextInvoice, repeatRequest } from "./repeat-invoice";

afterEach(() => setSystemTime());

describe("repeatRequest", () => {
  it("sends nothing for an invoice that doesn't repeat", () => {
    expect(repeatRequest(EMPTY_REPEAT)).toEqual({});
  });

  it("leaves the next day to the server until one is picked", () => {
    expect(repeatRequest({ recurrence: "monthly", nextIssueOn: "", autoSend: false })).toEqual({
      recurrence: "monthly",
      autoSend: false,
    });
  });

  it("sends a picked next day and automatic sending", () => {
    expect(repeatRequest({ recurrence: "weekly", nextIssueOn: "2027-01-05", autoSend: true })).toEqual({
      recurrence: "weekly",
      nextIssueOn: "2027-01-05",
      autoSend: true,
    });
  });
});

describe("defaultNextInvoice", () => {
  it("is one week ahead for a weekly repeat", () => {
    setSystemTime(new Date(2026, 11, 1, 12));
    expect(defaultNextInvoice("weekly")).toBe("2026-12-08");
  });

  it("keeps month-end in a shorter month", () => {
    setSystemTime(new Date(2027, 0, 31, 12));
    expect(defaultNextInvoice("monthly")).toBe("2027-02-28");
  });
});
