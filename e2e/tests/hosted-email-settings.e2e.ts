import { test, expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

// The page reads hosted vs self-hosted from /api/health/config, so both modes are
// tested by answering that request, and the workspace's saved email provider by
// adjusting the real /api/settings response.
async function openEmailSettings(page: Page, billingEnabled: boolean, emailProvider: string | null): Promise<void> {
  await page.route("**/api/health/config", async (route: Route) => {
    const res = await route.fetch();
    const body: Record<string, unknown> = await res.json();
    await route.fulfill({ response: res, json: { ...body, billingEnabled } });
  });
  await page.route("**/api/settings", async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body: Record<string, unknown> = await res.json();
    await route.fulfill({ response: res, json: { ...body, emailProvider } });
  });
  // Hosted has no Email page: a workspace's own mail settings are under Advanced.
  await page.goto(`/dashboard/settings/${billingEnabled ? "advanced" : "email"}`);
  await expect(page.getByRole("heading", { name: /^email$/i })).toBeVisible();
}

test.describe("Workspace email settings, hosted vs self-hosted", () => {
  test("self-hosted shows the email fields directly", async ({ page }) => {
    await openEmailSettings(page, false, null);
    await expect(page.getByText("Email provider")).toBeVisible();
    await expect(page.getByText("Use my own email (optional)")).toHaveCount(0);
    await expect(page.getByText(/email is already set up/i)).toHaveCount(0);
  });

  test("hosted says email is already set up and tucks the fields away", async ({ page }) => {
    await openEmailSettings(page, true, null);
    await expect(page.getByText(/email is already set up/i)).toBeVisible();
    await expect(page.getByText("Email provider")).not.toBeVisible();

    await page.getByText("Use my own email (optional)").click();
    await expect(page.getByText("Email provider")).toBeVisible();
  });

  test("hosted opens the fields for a workspace that already has its own email", async ({ page }) => {
    await openEmailSettings(page, true, "smtp");
    await expect(page.getByText(/email is already set up/i)).toBeVisible();
    await expect(page.getByText("Email provider")).toBeVisible();
  });
});
