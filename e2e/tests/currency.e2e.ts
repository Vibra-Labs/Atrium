import { test, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { getCsrfToken, getOrCreateProject, openProjectTab } from "./helpers";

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

  test("dashboard formats amounts in the configured currency", async ({ page }) => {
    await useCurrency(page, "eur");

    await page.goto("/dashboard");
    await expect(outstandingCard(page)).toContainText("€");
    await expect(outstandingCard(page)).not.toContainText("$");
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
