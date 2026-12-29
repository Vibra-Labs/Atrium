import { readFileSync } from "fs";
import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

interface CreatedInvoice { id: string; invoiceNumber: string }

// A fresh workspace, so other tests' invoices can't crowd the card.
test.describe.serial("Unpaid invoices", () => {
  test.setTimeout(120000);

  let ctx: BrowserContext;
  let page: Page;
  let projectId: string;
  let headers: Record<string, string>;
  let overdue: CreatedInvoice;
  let upcoming: CreatedInvoice;

  async function createInvoice(data: { dueDate?: string; projectId?: string }, status?: string): Promise<CreatedInvoice> {
    const res = await page.request.post(`${API}/invoices`, {
      headers,
      data: { ...data, lineItems: [{ description: "Work", quantity: 2, unitPrice: 5000 }] },
    });
    expect(res.ok(), await res.text()).toBe(true);
    const invoice: CreatedInvoice = await res.json();
    if (status) await setStatus(invoice.id, status);
    return invoice;
  }

  async function setStatus(id: string, status: string): Promise<void> {
    const res = await page.request.put(`${API}/invoices/${id}`, { headers, data: { status } });
    expect(res.ok(), await res.text()).toBe(true);
  }

  test.beforeAll(async ({ browser }) => {
    ({ context: ctx, page } = await createOwner(browser, "unpaid-owner"));
    headers = { "x-csrf-token": await getCsrfTokenFromContext(ctx) };
    const project = await page.request.post(`${API}/projects`, { headers, data: { name: "Unpaid project" } });
    projectId = (await project.json()).id;
  });

  test.afterAll(async () => {
    await ctx?.close();
  });

  test("the card stays off Overview until an invoice is sent", async () => {
    await createInvoice({ projectId }); // a draft isn't owed yet
    await page.goto(`${WEB}/dashboard`);
    await expect(page.getByRole("heading", { name: "Recent projects" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("outstanding-card")).toContainText("0 open invoices");
    await expect(page.getByTestId("unpaid-invoices-card")).toHaveCount(0);
  });

  test("lists sent and overdue invoices, overdue first", async () => {
    upcoming = await createInvoice({ projectId, dueDate: "2099-01-01" }, "sent");
    overdue = await createInvoice({ projectId, dueDate: "2020-01-01" }, "sent");
    const noProject = await createInvoice({}, "sent");

    await page.goto(`${WEB}/dashboard`);
    const rows = page.getByTestId("unpaid-invoices-card").getByRole("listitem");
    await expect(rows).toHaveCount(3, { timeout: 15000 });
    await expect(rows.nth(0)).toContainText(overdue.invoiceNumber);
    await expect(rows.nth(0)).toContainText("days overdue");
    await expect(rows.nth(0)).toContainText("$100.00");
    await expect(rows.nth(1)).toContainText(upcoming.invoiceNumber);
    await expect(rows.nth(1)).toContainText("Due Jan 1, 2099");
    await expect(rows.nth(2)).toContainText(noProject.invoiceNumber);
    await expect(rows.nth(2)).toContainText("No project");
    await expect(rows.nth(2).getByRole("link")).toHaveCount(0);
  });

  test("an invoice opens in its project, even past the first page", async () => {
    for (let i = 0; i < 10; i++) await createInvoice({ projectId }); // newer drafts fill the first page
    await page.goto(`${WEB}/dashboard`);
    await page.getByTestId("unpaid-invoices-card").getByRole("link", { name: overdue.invoiceNumber }).click();
    await page.waitForURL(new RegExp(`/dashboard/projects/${projectId}\\?tab=invoices&invoice=${overdue.id}$`));
    await expect(page.getByRole("button", { name: overdue.invoiceNumber })).toBeInViewport({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "Mark as Paid" })).toHaveCount(1);
  });

  test("View all opens the full list, which exports and links to the invoice", async () => {
    await page.goto(`${WEB}/dashboard`);
    await page.getByTestId("unpaid-invoices-card").getByRole("link", { name: "View all" }).click();
    await expect(page).toHaveURL(/\/dashboard\/reports\/invoices$/);
    const table = page.getByRole("table", { name: "Unpaid invoices" });
    await expect(table.getByRole("row")).toHaveCount(4, { timeout: 15000 }); // header + 3
    await expect(page.getByRole("heading", { name: "USD: $300.00" })).toBeVisible();

    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const csv: string = readFileSync(await (await downloading).path(), "utf-8");
    expect(csv.split("\r\n")[0]).toBe("Invoice,Project,Due date,Days overdue,Age,Currency,Amount");
    expect(csv).toContain(overdue.invoiceNumber);

    await table.getByRole("link", { name: upcoming.invoiceNumber }).click();
    await expect(page.getByRole("button", { name: upcoming.invoiceNumber })).toBeVisible({ timeout: 15000 });
  });

  test("a paid invoice leaves the card", async () => {
    await setStatus(overdue.id, "paid");
    await page.goto(`${WEB}/dashboard`);
    const card = page.getByTestId("unpaid-invoices-card");
    await expect(card.getByRole("listitem")).toHaveCount(2, { timeout: 15000 });
    await expect(card).not.toContainText(overdue.invoiceNumber);
  });

  test("Reports lists paid invoices, latest payment first", async () => {
    const older = await createInvoice({ projectId }, "sent");
    const res = await page.request.put(`${API}/invoices/${older.id}`, { headers, data: { status: "paid", paidAt: "2021-03-05" } });
    expect(res.ok(), await res.text()).toBe(true);

    await page.goto(`${WEB}/dashboard/reports/time`);
    await page.getByRole("link", { name: "Invoices", exact: true }).click();
    await page.getByRole("button", { name: "Paid", exact: true }).click();
    const rows = page.getByRole("table", { name: "Paid invoices" }).getByRole("row");
    await expect(rows).toHaveCount(3, { timeout: 15000 }); // header + 2
    await expect(rows.nth(1)).toContainText(overdue.invoiceNumber);
    await expect(rows.nth(2)).toContainText(older.invoiceNumber);
    await expect(rows.nth(2)).toContainText("Mar 5, 2021");
    await expect(rows.nth(2)).toContainText("$100.00");

    await rows.nth(1).getByRole("link", { name: overdue.invoiceNumber }).click();
    await expect(page.getByRole("button", { name: overdue.invoiceNumber })).toBeInViewport({ timeout: 15000 });
  });

  test("the Outstanding number opens the same list", async () => {
    await page.goto(`${WEB}/dashboard`);
    await page.getByTestId("outstanding-card").click();
    await expect(page).toHaveURL(/\/dashboard\/reports\/invoices$/);
  });
});
