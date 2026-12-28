import { test, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { getCsrfToken } from "./helpers";

/** The crash-report question waits until the getting-started checklist is finished or dismissed. */
async function openDashboardPastChecklist(page: Page): Promise<void> {
  await page.goto("/dashboard");
  const checklist: Locator = page.getByTestId("getting-started");
  await expect(checklist.or(page.getByText(/help improve atrium/i)).first()).toBeVisible();
  if (!(await checklist.isVisible())) return;
  const saved = page.waitForResponse((r) => r.url().includes("/api/dashboard-layout") && r.request().method() === "PUT");
  await checklist.getByRole("button", { name: "Dismiss getting started" }).click();
  expect((await saved).ok()).toBe(true);
  await page.reload();
}

test.describe("System Settings", () => {
  test("the old General page opens Company and branding", async ({ page }) => {
    await page.goto("/dashboard/settings/workspace");
    await expect(page).toHaveURL(/\/dashboard\/settings\/branding$/);
    await expect(page.getByRole("heading", { level: 1, name: "Company and branding" })).toBeVisible();
  });

  test("shows email configuration section", async ({ page }) => {
    await page.goto("/dashboard/settings/email");
    await expect(page.getByRole("heading", { name: /^email$/i })).toBeVisible();
    await expect(page.getByText(/email provider/i)).toBeVisible();
  });

  test("shows file settings section", async ({ page }) => {
    await page.goto("/dashboard/settings/advanced");
    await expect(page.getByRole("heading", { name: /^files$/i })).toBeVisible();
    await expect(page.getByText(/maximum file size/i)).toBeVisible();
  });

  test("email provider selector works", async ({ page }) => {
    await page.goto("/dashboard/settings/email");

    const select = page.locator("select").first();
    await expect(select).toBeVisible();

    await expect(select).toHaveValue("");

    await select.selectOption("resend");
    await expect(page.getByText(/resend api key/i)).toBeVisible();

    await select.selectOption("smtp");
    await expect(page.getByText(/smtp host/i)).toBeVisible();
    await expect(page.getByLabel("Port", { exact: true })).toBeVisible();
    await expect(page.getByText("Username", { exact: true })).toBeVisible();
    await expect(page.getByText("Password", { exact: true })).toBeVisible();

    await select.selectOption("");
    await expect(page.getByText(/resend api key/i)).not.toBeVisible();
    await expect(page.getByText(/smtp host/i)).not.toBeVisible();
  });

  test("SMTP security dropdown sets the usual port and keeps a port typed by hand", async ({ page }) => {
    await page.goto("/dashboard/settings/email");
    await page.locator("select").first().selectOption("smtp");

    const security = page.getByLabel("Security");
    const port = page.getByLabel("Port", { exact: true });

    // A real value, not a placeholder, so people see what will be used.
    await expect(security).toHaveValue("starttls");
    await expect(port).toHaveValue("587");

    await security.selectOption("tls");
    await expect(port).toHaveValue("465");

    await security.selectOption("none");
    await expect(port).toHaveValue("25");

    await port.fill("2465");
    await security.selectOption("tls");
    await expect(port).toHaveValue("2465");
  });

  test("can update max file size", async ({ page, request }) => {
    await page.goto("/dashboard/settings/advanced");
    const slider = page.getByLabel(/maximum file size/i);
    await expect(slider).toBeVisible();
    const value: string = await slider.inputValue();
    expect(parseInt(value, 10)).toBeGreaterThanOrEqual(1);
    expect(parseInt(value, 10)).toBeLessThanOrEqual(500);

    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
    const saved = await (await request.get("http://localhost:3001/api/settings")).json();
    expect(saved.maxFileSizeMb).toBe(parseInt(value, 10) + 1);

    // Put it back so other tests see the default.
    await slider.focus();
    await page.keyboard.press("ArrowLeft");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  });

  test("test email button appears when provider is selected", async ({ page }) => {
    await page.goto("/dashboard/settings/email");

    await expect(
      page.getByRole("button", { name: /send test email/i }),
    ).not.toBeVisible();

    await page.locator("select").first().selectOption("resend");
    await expect(
      page.getByRole("button", { name: /send test email/i }),
    ).toBeVisible();
  });

  test("settings API returns data", async ({ page }) => {
    await page.goto("/dashboard/settings/advanced");

    await expect(page.locator('input[type="range"]')).toBeVisible();
  });

  test("can save email settings without errors", async ({ page, request }) => {
    await page.goto("/dashboard/settings/email");
    await page.getByLabel("From email").fill("studio@example.com");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
    expect((await (await request.get("http://localhost:3001/api/settings")).json()).emailFrom).toBe("studio@example.com");

    await page.getByLabel("From email").fill("");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  });

  test("shows error reporting section", async ({ page }) => {
    await page.goto("/dashboard/settings/advanced");
    await expect(page.getByRole("heading", { name: /error reporting/i })).toBeVisible();
    await expect(
      page.locator("section").filter({ hasText: /error reporting/i }).getByText(/share anonymous crash reports/i)
    ).toBeVisible();
  });

  test("can toggle error reporting on and off", async ({ page }) => {
    await page.goto("/dashboard/settings/advanced");
    const checkbox = page.locator('section:has(h2:text-is("Error reporting")) input[type="checkbox"]');
    await expect(checkbox).toBeVisible();

    const initial = await checkbox.isChecked();
    await checkbox.click();
    await expect(page.getByText(initial ? /error reporting turned off/i : /error reporting turned on/i)).toBeVisible({ timeout: 5000 });

    await checkbox.click();
    await expect(page.getByText(initial ? /error reporting turned on/i : /error reporting turned off/i)).toBeVisible({ timeout: 5000 });
  });

  test("telemetry consent banner appears when preference not yet set", async ({ page, request }) => {
    const csrfToken = getCsrfToken();
    await request.patch("http://localhost:3001/api/settings", {
      data: { telemetryEnabled: null },
      headers: { "x-csrf-token": csrfToken },
    });

    await openDashboardPastChecklist(page);
    await expect(page.getByText(/help improve atrium/i)).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole("button", { name: /share anonymously/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /no thanks/i })).toBeVisible();
  });

  test("accepting telemetry consent banner dismisses it", async ({ page, request }) => {
    const csrfToken = getCsrfToken();
    await request.patch("http://localhost:3001/api/settings", {
      data: { telemetryEnabled: null },
      headers: { "x-csrf-token": csrfToken },
    });

    await openDashboardPastChecklist(page);
    await page.getByRole("button", { name: /share anonymously/i }).click();
    await expect(page.getByText(/help improve atrium/i)).not.toBeVisible({ timeout: 5000 });
  });

  test("declining telemetry consent banner dismisses it", async ({ page, request }) => {
    const csrfToken = getCsrfToken();
    await request.patch("http://localhost:3001/api/settings", {
      data: { telemetryEnabled: null },
      headers: { "x-csrf-token": csrfToken },
    });

    await openDashboardPastChecklist(page);
    await page.getByRole("button", { name: /no thanks/i }).click();
    await expect(page.getByText(/help improve atrium/i)).not.toBeVisible({ timeout: 5000 });
  });

  test("consent banner does not appear when preference already set", async ({ page, request }) => {
    const csrfToken = getCsrfToken();
    await request.patch("http://localhost:3001/api/settings", {
      data: { telemetryEnabled: false },
      headers: { "x-csrf-token": csrfToken },
    });

    await page.goto("/dashboard");
    await expect(page.getByText(/help improve atrium/i)).not.toBeVisible({ timeout: 3000 });
  });

  test("SMTP settings refuse a port outside 25, 465, 587 and 2525", async ({ request }) => {
    const res = await request.patch("http://localhost:3001/api/settings", {
      data: { smtpPort: 22 },
      headers: { "x-csrf-token": getCsrfToken() },
    });
    expect(res.status()).toBe(400);
    expect(await res.text()).toContain("SMTP port must be one of 25, 465, 587 or 2525");
  });
});
