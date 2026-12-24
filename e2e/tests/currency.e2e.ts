import { test, expect } from "@playwright/test";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { createOwner, getCsrfToken, getCsrfTokenFromContext, getOrCreateProject, openProjectTab } from "./helpers";

const API = "http://localhost:3001/api";

// The shared API server runs with the default currency. To exercise a
// configured one without a second API, intercept the public /health/config
// response the web app reads.
// Other specs leave invoices on the shared account, so assert on the symbol of
// the Outstanding card rather than an exact amount.
function outstandingCard(page: Page): Locator {
  return page.getByTestId("outstanding-card");
}

async function useCurrency(page: Page, currency: string): Promise<void> {
  // Pages show the workspace's currency, falling back to the instance's.
  await page.route("**/api/payments/currency", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ currency, defaultCurrency: currency }),
    }),
  );
  await page.route("**/api/health/config", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ billingEnabled: false, signupEnabled: true, currency }),
    }),
  );
}

test.describe("configurable currency", () => {
  test("health config exposes the instance currency", async ({ request }) => {
    const res = await request.get(`${API}/health/config`);
    expect(res.ok()).toBeTruthy();
    const config: { currency: string } = await res.json();
    expect(config.currency).toBe("usd");
  });

  test("dashboard shows USD amounts by default", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(outstandingCard(page)).toContainText("$");
  });

  test("an owner sets the workspace currency; only new invoices use it and totals don't mix", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "currency-owner");
    const request: APIRequestContext = page.request;
    const headers = { "x-csrf-token": await getCsrfTokenFromContext(context) };
    const created = await request.post(`${API}/projects`, { data: { name: "Currency Setting E2E" }, headers });
    expect(created.ok()).toBeTruthy();
    const projectId: string = ((await created.json()) as { id: string }).id;

    async function sentInvoice(unitPrice: number): Promise<{ invoiceNumber: string; currency: string }> {
      const res = await request.post(`${API}/invoices`, {
        data: { projectId, lineItems: [{ description: "Work", quantity: 1, unitPrice }] },
        headers,
      });
      expect(res.ok()).toBeTruthy();
      const invoice: { id: string; invoiceNumber: string; currency: string } = await res.json();
      const sent = await request.put(`${API}/invoices/${invoice.id}`, { data: { status: "sent" }, headers });
      expect(sent.ok()).toBeTruthy();
      return invoice;
    }

    const before = await sentInvoice(1000);
    expect(before.currency).toBe("usd");

    await page.goto("/dashboard/settings/billing");
    const section: Locator = page.getByTestId("currency-section");
    await section.getByLabel("Currency").selectOption("eur");
    await section.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("New invoices will be in EUR")).toBeVisible();

    const after = await sentInvoice(2500);
    expect(after.currency).toBe("eur");

    await openProjectTab(page, projectId, "invoices");
    await expect(page.getByRole("button", { name: new RegExp(before.invoiceNumber) })).toContainText("$10.00");
    await expect(page.getByRole("button", { name: new RegExp(after.invoiceNumber) })).toContainText("€25.00");

    await page.goto("/dashboard");
    await expect(outstandingCard(page)).toContainText("€25.00");
    await expect(page.getByTestId("other-currency-note")).toHaveText("Excludes 1 invoice in another currency");

    const bad = await request.put(`${API}/payments/currency`, { data: { currency: "abc" }, headers });
    expect(bad.status()).toBe(400);
    await context.close();
  });

  test("invoice amounts are entered in whole yen", async ({ page, request }) => {
    const projectId: string = await getOrCreateProject(request, "Currency E2E");
    await useCurrency(page, "jpy");

    await openProjectTab(page, projectId, "invoices");
    await page.getByRole("button", { name: /new invoice/i }).click({ timeout: 10000 });
    await page.getByRole("menuitem", { name: /create new/i }).click();

    const unitPrice: Locator = page.getByPlaceholder("0", { exact: true });
    await expect(unitPrice).toHaveAttribute("step", "1");
    await expect(unitPrice.locator("xpath=..")).toContainText("¥");
  });

  test("an invoice keeps the currency it was created in after the setting changes", async ({ page, request }) => {
    const projectId: string = await getOrCreateProject(request, "Currency E2E");
    const res = await request.post(`${API}/invoices`, {
      data: { projectId, lineItems: [{ description: "Stamped work", quantity: 1, unitPrice: 4321 }] },
      headers: { "x-csrf-token": getCsrfToken() },
    });
    expect(res.ok()).toBeTruthy();
    const invoice: { invoiceNumber: string; currency: string | null } = await res.json();
    expect(invoice.currency).toBe("usd");

    // The instance now says EUR, but this invoice was issued in USD.
    await useCurrency(page, "eur");
    await openProjectTab(page, projectId, "invoices");
    const row: Locator = page.getByRole("button", { name: new RegExp(invoice.invoiceNumber) });
    await expect(row).toContainText("$43.21");
    await expect(row).not.toContainText("€");
  });
});
