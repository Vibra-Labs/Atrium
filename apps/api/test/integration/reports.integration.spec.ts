import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { Test } from "@nestjs/testing";
import { ConfigModule } from "@nestjs/config";
import type { Invoice } from "@atrium/database";
import { assertDisposableDatabase } from "./guard";
import { PrismaService } from "../../src/prisma/prisma.service";
import { ReportsService } from "../../src/reports/reports.service";

const NOW: Date = new Date("2026-06-15T15:00:00Z");
let prisma: PrismaService;
let reports: ReportsService;
const orgIds: string[] = [];

beforeAll(async () => {
  assertDisposableDatabase();
  const mod = await Test.createTestingModule({
    imports: [ConfigModule.forRoot()],
    providers: [ReportsService, PrismaService],
  }).compile();
  prisma = mod.get(PrismaService);
  reports = mod.get(ReportsService);
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch((e: unknown) => console.error(e));
  await prisma?.$disconnect();
});

const stamp = (): string => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function workspace(settings: { currency?: string; timezone?: string } = {}): Promise<string> {
  const s = stamp();
  const org = await prisma.organization.create({ data: { id: `rp-${s}`, name: `rp-${s}`, slug: `rp-${s}` } });
  orgIds.push(org.id);
  await prisma.systemSettings.create({ data: { organizationId: org.id, currency: "usd", ...settings } });
  return org.id;
}

function invoice(organizationId: string, data: Partial<Invoice>): Promise<Invoice> {
  return prisma.invoice.create({
    data: { organizationId, invoiceNumber: `INV-${stamp()}`, type: "uploaded", currency: "usd", ...data },
  });
}

describe("ReportsService.invoiceAging", () => {
  it("puts each unpaid invoice in one bucket by days past due", async () => {
    const org = await workspace();
    const due = (day: string | null, amount: number): Promise<Invoice> =>
      invoice(org, { status: "sent", amount, dueDate: day ? new Date(`${day}T00:00:00Z`) : null });
    await due(null, 1);
    await due("2026-06-15", 2); // due today
    await due("2026-06-14", 4); // 1 day
    await due("2026-05-16", 8); // 30 days
    await due("2026-05-15", 16); // 31 days
    await due("2026-04-16", 32); // 60 days
    await due("2026-04-15", 64); // 61 days
    await due("2026-03-17", 128); // 90 days
    await due("2026-03-16", 256); // 91 days
    await invoice(org, { status: "draft", amount: 9999 });
    await invoice(org, { status: "paid", amount: 9999, paidAt: NOW });
    await invoice(org, { status: "cancelled", amount: 9999 });
    await invoice(await workspace(), { status: "sent", amount: 9999 });

    const { currencies, invoices } = await reports.invoiceAging(org, NOW);
    expect(currencies).toEqual([
      {
        currency: "usd",
        totalCents: 511,
        buckets: [
          { bucket: "Not due yet", invoices: 1, totalCents: 2 },
          { bucket: "1-30 days", invoices: 2, totalCents: 12 },
          { bucket: "31-60 days", invoices: 2, totalCents: 48 },
          { bucket: "61-90 days", invoices: 2, totalCents: 192 },
          { bucket: "Over 90 days", invoices: 1, totalCents: 256 },
          { bucket: "No due date", invoices: 1, totalCents: 1 },
        ],
      },
    ]);
    expect(invoices.map((i) => i.daysOverdue)).toEqual([91, 90, 61, 60, 31, 30, 1, 0, null]);
  });

  it("lists invoices that aren't due yet soonest first", async () => {
    const org = await workspace();
    for (const day of ["2026-08-01", "2026-06-20", "2026-07-01"]) {
      await invoice(org, { status: "sent", amount: 1, dueDate: new Date(`${day}T00:00:00Z`) });
    }
    const { invoices } = await reports.invoiceAging(org, NOW);
    expect(invoices.map((i) => i.dueDate?.toISOString().slice(0, 10))).toEqual(["2026-06-20", "2026-07-01", "2026-08-01"]);
  });

  it("adds up line items, and never adds currencies together", async () => {
    const org = await workspace({ currency: "gbp" });
    const inv = await invoice(org, { type: "itemized", status: "overdue", currency: "eur" });
    await prisma.invoiceLineItem.createMany({
      data: [
        { invoiceId: inv.id, description: "a", quantity: 3, unitPrice: 100 },
        { invoiceId: inv.id, description: "b", quantity: 1, unitPrice: 25 },
      ],
    });
    await invoice(org, { status: "sent", amount: 30, currency: "gbp" });
    const { currencies } = await reports.invoiceAging(org, NOW);
    expect(currencies.map((c) => [c.currency, c.totalCents])).toEqual([["gbp", 30], ["eur", 325]]);
  });

  it("counts days from the workspace's own date", async () => {
    const org = await workspace({ timezone: "Australia/Sydney" });
    await invoice(org, { status: "sent", amount: 5, dueDate: new Date("2026-06-15T00:00:00Z") }); // it's June 16 there
    expect((await reports.invoiceAging(org, NOW)).invoices[0].daysOverdue).toBe(1);
  });
});
