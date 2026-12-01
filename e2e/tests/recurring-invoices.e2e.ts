import { test, expect } from "@playwright/test";
import { getCsrfToken, getOrCreateProject, openProjectTab } from "./helpers";

const API = "http://localhost:3001/api";

interface ListedInvoice {
  id: string;
  invoiceNumber: string;
  recurrence: string | null;
  nextIssueAt: string | null;
  recurrenceDay: number | null;
  autoSend: boolean;
  lineItems: { description: string }[];
}

test.describe.serial("Repeating invoices", () => {
  let projectId: string;
  const description: string = `Monthly retainer ${Date.now()}`;
  let invoice: ListedInvoice | undefined;

  test.beforeAll(async ({ request }) => {
    projectId = await getOrCreateProject(request, "Repeating invoices E2E");
  });

  test("an invoice can repeat monthly from a chosen day and send itself", async ({ page, request }) => {
    await openProjectTab(page, projectId, "invoices");
    await page.getByRole("button", { name: /new invoice/i }).click({ timeout: 10000 });
    await page.getByRole("menuitem", { name: /create new/i }).click();

    await page.getByPlaceholder("Description").fill(description);
    await page.getByPlaceholder("0.00").fill("1500");
    await page.getByLabel("Repeat").selectOption("monthly");
    await expect(page.getByText(/a draft copy with the same items is created/i)).toBeVisible();
    // Defaults to one period from today; a month-end day keeps to the month end.
    await expect(page.getByLabel("First copy on")).not.toHaveValue("");
    await page.getByLabel("First copy on").fill("2099-01-31");
    await page.getByLabel("Send automatically").check();
    await expect(page.getByText(/a copy with the same items is sent to this project's clients/i)).toBeVisible();
    await page.getByRole("button", { name: "Save as Draft" }).click();
    await expect(page.getByRole("heading", { name: "New Invoice" })).toBeHidden({ timeout: 10000 });

    await expect
      .poll(async () => {
        const res = await request.get(`${API}/invoices?projectId=${projectId}&limit=100`);
        const body: { data: ListedInvoice[] } = await res.json();
        invoice = body.data.find((inv: ListedInvoice) => inv.lineItems.some((li) => li.description === description));
        return invoice?.recurrence;
      }, { timeout: 10000 })
      .toBe("monthly");
    expect(invoice!.nextIssueAt).toBe("2099-01-31T12:00:00.000Z");
    expect(invoice!.recurrenceDay).toBe(31);
    expect(invoice!.autoSend).toBe(true);

    const row = page.getByRole("button").filter({ hasText: invoice!.invoiceNumber });
    await expect(row).toContainText(/repeats monthly · next .* · sends automatically/i, { timeout: 10000 });
  });

  test("automatic sending can be turned off, leaving copies as drafts", async ({ page, request }) => {
    await openProjectTab(page, projectId, "invoices");
    await page.getByText(invoice!.invoiceNumber, { exact: true }).click({ timeout: 10000 });
    await page.getByRole("button", { name: "Stop sending automatically" }).click();
    await expect(page.getByText("Future copies will wait for you as drafts")).toBeVisible();

    const row = page.getByRole("button").filter({ hasText: invoice!.invoiceNumber });
    await expect(row).not.toContainText(/sends automatically/i, { timeout: 10000 });
    const res = await request.get(`${API}/invoices/${invoice!.id}`);
    const body: ListedInvoice = await res.json();
    expect(body.autoSend).toBe(false);
    expect(body.recurrence).toBe("monthly");
  });

  test("it can be stopped from the invoice row", async ({ page, request }) => {
    await openProjectTab(page, projectId, "invoices");
    await page.getByText(invoice!.invoiceNumber, { exact: true }).click({ timeout: 10000 });
    await page.getByRole("button", { name: "Stop repeating" }).click();
    await expect(page.getByText("Invoice will no longer repeat")).toBeVisible();

    const row = page.getByRole("button").filter({ hasText: invoice!.invoiceNumber });
    await expect(row).not.toContainText(/repeats/i, { timeout: 10000 });
    const res = await request.get(`${API}/invoices/${invoice!.id}`);
    const body: ListedInvoice = await res.json();
    expect(body.recurrence).toBeNull();
    expect(body.nextIssueAt).toBeNull();
  });

  test("the API rejects a schedule it doesn't support", async ({ request }) => {
    const res = await request.post(`${API}/invoices`, {
      data: { projectId, recurrence: "daily", lineItems: [{ description: "x", quantity: 1, unitPrice: 100 }] },
      headers: { "x-csrf-token": getCsrfToken() },
    });
    expect(res.status()).toBe(400);
  });

  test("the API refuses a first copy in the past", async ({ request }) => {
    const res = await request.post(`${API}/invoices`, {
      data: {
        projectId,
        recurrence: "monthly",
        firstIssueOn: "2020-01-01",
        lineItems: [{ description: "x", quantity: 1, unitPrice: 100 }],
      },
      headers: { "x-csrf-token": getCsrfToken() },
    });
    expect(res.status()).toBe(400);
  });

  test("an invoice without a project can't send itself", async ({ request }) => {
    const res = await request.post(`${API}/invoices`, {
      data: { recurrence: "monthly", autoSend: true, lineItems: [{ description: "x", quantity: 1, unitPrice: 100 }] },
      headers: { "x-csrf-token": getCsrfToken() },
    });
    expect(res.status()).toBe(400);
  });
});
