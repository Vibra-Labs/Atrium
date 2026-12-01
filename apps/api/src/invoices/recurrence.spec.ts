import { describe, expect, it } from "bun:test";
import { nextIssueDate, RECURRENCES } from "./recurrence";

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
});
