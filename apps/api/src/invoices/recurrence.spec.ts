import { describe, expect, it } from "bun:test";
import { firstPeriodAfter, issueDateOn, nextIssueDate, paymentTermDays, RECURRENCES } from "./recurrence";

describe("nextIssueDate", () => {
  it("offers weekly, monthly, quarterly and yearly", () => {
    expect([...RECURRENCES]).toEqual(["weekly", "monthly", "quarterly", "yearly"]);
  });

  it("adds a week", () => {
    expect(nextIssueDate(new Date("2026-12-01T12:00:00Z"), "weekly")).toEqual(new Date("2026-12-08T12:00:00Z"));
  });

  it("adds a month", () => {
    expect(nextIssueDate(new Date("2026-12-15T12:00:00Z"), "monthly")).toEqual(new Date("2027-01-15T12:00:00Z"));
  });

  it("keeps month-end invoices at the end of a shorter month instead of spilling over", () => {
    expect(nextIssueDate(new Date("2027-01-31T12:00:00Z"), "monthly")).toEqual(new Date("2027-02-28T12:00:00Z"));
  });

  it("adds three months", () => {
    expect(nextIssueDate(new Date("2026-11-30T12:00:00Z"), "quarterly")).toEqual(new Date("2027-02-28T12:00:00Z"));
  });

  it("adds a year, clamping a leap day", () => {
    expect(nextIssueDate(new Date("2028-02-29T12:00:00Z"), "yearly")).toEqual(new Date("2029-02-28T12:00:00Z"));
  });

  it("goes back to the original day after a short month instead of drifting", () => {
    expect(nextIssueDate(new Date("2027-02-28T12:00:00Z"), "monthly", 31)).toEqual(new Date("2027-03-31T12:00:00Z"));
  });
});

describe("issueDateOn", () => {
  it("issues at 10:00 UTC, which is still the chosen day from Hawaii to New Zealand summer time", () => {
    expect(issueDateOn("2027-01-01")).toEqual(new Date("2027-01-01T10:00:00Z"));
  });
});

describe("paymentTermDays", () => {
  it("counts whole days from the workspace's creation date to the due date", () => {
    expect(paymentTermDays("2026-12-01", new Date("2026-12-31T00:00:00Z"))).toBe(30);
  });
});

describe("firstPeriodAfter", () => {
  it("steps a schedule that fell behind to its first period after now", () => {
    const now: Date = new Date("2027-01-25T15:00:00Z");
    expect(firstPeriodAfter(new Date("2027-01-04T10:00:00Z"), "weekly", 4, now)).toEqual(new Date("2027-02-01T10:00:00Z"));
  });

  it("leaves a schedule that's already ahead alone", () => {
    const next: Date = new Date("2027-02-01T10:00:00Z");
    expect(firstPeriodAfter(next, "weekly", 1, new Date("2027-01-25T15:00:00Z"))).toEqual(next);
  });

  it("keeps the schedule's day of the month while stepping", () => {
    const now: Date = new Date("2027-03-05T00:00:00Z");
    expect(firstPeriodAfter(new Date("2027-01-31T10:00:00Z"), "monthly", 31, now)).toEqual(new Date("2027-03-31T10:00:00Z"));
  });
});
