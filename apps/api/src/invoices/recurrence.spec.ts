import { describe, expect, it } from "bun:test";
import { firstIssueDate, nextIssueDate, RECURRENCES } from "./recurrence";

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

describe("firstIssueDate", () => {
  it("issues on the chosen day at noon UTC, so it's the same day in every timezone", () => {
    expect(firstIssueDate("2027-01-01")).toEqual(new Date("2027-01-01T12:00:00Z"));
  });
});
