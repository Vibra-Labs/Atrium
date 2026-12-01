import { describe, expect, it } from "bun:test";
import { BadRequestException } from "@nestjs/common";
import { NOT_REPEATING, newRepeat, repeatChanges, type RepeatingInvoice } from "./repeat-changes";

const today = async (): Promise<string> => "2026-12-01";
const NOW: Date = new Date("2026-12-01T15:00:00.000Z");

const monthly: RepeatingInvoice = {
  type: "itemized",
  projectId: "p1",
  status: "sent",
  recurrence: "monthly",
  nextIssueAt: new Date("2027-01-01T10:00:00.000Z"),
  recurrenceDay: 1,
};
const oneOff: RepeatingInvoice = { ...monthly, recurrence: null, nextIssueAt: null, recurrenceDay: null };

describe("newRepeat", () => {
  it("doesn't repeat without a recurrence", async () => {
    expect(await newRepeat({}, today)).toEqual(NOT_REPEATING);
  });

  it("starts one period after the workspace's today, keeping today's day of the month", async () => {
    expect(await newRepeat({ recurrence: "monthly", projectId: "p1" }, today)).toEqual({
      recurrence: "monthly",
      nextIssueAt: new Date("2027-01-01T10:00:00.000Z"),
      recurrenceDay: 1,
      autoSend: false,
    });
  });

  it("uses a chosen next day after today", async () => {
    expect(await newRepeat({ recurrence: "monthly", nextIssueOn: "2027-01-31", autoSend: true, projectId: "p1" }, today)).toEqual({
      recurrence: "monthly",
      nextIssueAt: new Date("2027-01-31T10:00:00.000Z"),
      recurrenceDay: 31,
      autoSend: true,
    });
  });

  it("refuses a next day of today or earlier", async () => {
    await expect(newRepeat({ recurrence: "monthly", nextIssueOn: "2026-12-01" }, today)).rejects.toThrow("The next invoice has to be after today");
  });

  it("refuses to send itself without a repeat or without a project", async () => {
    await expect(newRepeat({ autoSend: true, projectId: "p1" }, today)).rejects.toThrow("Only a repeating invoice can send itself");
    await expect(newRepeat({ recurrence: "monthly", autoSend: true }, today)).rejects.toThrow("Only an invoice on a project can send itself");
  });
});

describe("repeatChanges", () => {
  it("stops repeating when the repeat is removed or the invoice is cancelled", async () => {
    expect(await repeatChanges(monthly, { recurrence: null }, today, NOW)).toEqual(NOT_REPEATING);
    expect(await repeatChanges(monthly, { status: "cancelled" }, today, NOW)).toEqual(NOT_REPEATING);
  });

  it("refuses to send itself while stopping", async () => {
    await expect(repeatChanges(monthly, { recurrence: null, autoSend: true }, today, NOW)).rejects.toThrow(BadRequestException);
  });

  it("leaves the schedule alone when the same repeat is saved again", async () => {
    expect(await repeatChanges(monthly, { recurrence: "monthly" }, today, NOW)).toEqual({});
  });

  it("reschedules from today when the repeat changes", async () => {
    expect(await repeatChanges(monthly, { recurrence: "weekly" }, today, NOW)).toEqual({
      recurrence: "weekly",
      nextIssueAt: new Date("2026-12-08T10:00:00.000Z"),
      recurrenceDay: 1,
    });
  });

  it("moves the next invoice to a chosen day", async () => {
    expect(await repeatChanges(monthly, { nextIssueOn: "2026-12-20" }, today, NOW)).toEqual({
      recurrence: "monthly",
      nextIssueAt: new Date("2026-12-20T10:00:00.000Z"),
      recurrenceDay: 20,
    });
  });

  it("turns automatic sending on or off without moving the schedule", async () => {
    expect(await repeatChanges(monthly, { autoSend: true }, today, NOW)).toEqual({ autoSend: true });
  });

  it("skips to the first period after now when a late draft is sent", async () => {
    const lateDraft: RepeatingInvoice = { ...monthly, status: "draft", nextIssueAt: new Date("2026-10-01T10:00:00.000Z") };
    expect(await repeatChanges(lateDraft, { status: "sent" }, today, NOW)).toEqual({
      nextIssueAt: new Date("2027-01-01T10:00:00.000Z"),
    });
  });

  it("keeps a draft's schedule when it's sent before the next date", async () => {
    expect(await repeatChanges({ ...monthly, status: "draft" }, { status: "sent" }, today, NOW)).toEqual({});
  });

  it("refuses to move or auto-send an invoice that doesn't repeat", async () => {
    await expect(repeatChanges(oneOff, { nextIssueOn: "2026-12-20" }, today, NOW)).rejects.toThrow("This invoice doesn't repeat");
    await expect(repeatChanges(oneOff, { autoSend: true }, today, NOW)).rejects.toThrow("Only a repeating invoice can send itself");
  });

  it("refuses to repeat an uploaded invoice", async () => {
    await expect(repeatChanges({ ...oneOff, type: "uploaded" }, { recurrence: "monthly" }, today, NOW)).rejects.toThrow("Only itemized invoices can repeat");
  });

  it("refuses automatic sending without a project", async () => {
    await expect(repeatChanges({ ...monthly, projectId: null }, { autoSend: true }, today, NOW)).rejects.toThrow("Only an invoice on a project can send itself");
  });

  it("doesn't look up today's date unless it reschedules", async () => {
    const noLookup = async (): Promise<string> => {
      throw new Error("looked up today");
    };
    expect(await repeatChanges(monthly, { autoSend: false }, noLookup, NOW)).toEqual({ autoSend: false });
  });
});
