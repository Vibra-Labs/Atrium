import { test, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext, inviteAndAcceptClient, signIn } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

function menu(page: Page): Locator {
  return page.getByRole("navigation", { name: "Settings" });
}

test.describe("Settings menu", () => {
  test("replaces the main menu, and every entry opens its page", async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/dashboard/settings/account");
    await expect(menu(page)).toBeVisible();
    await expect(page.getByRole("link", { name: "Projects", exact: true })).toHaveCount(0);

    for (const name of [
      "Sign-in and security",
      "Company and branding",
      "Team",
      "Side menu",
      "Client payments",
      "Projects and contacts",
      "Integrations",
      "Advanced",
      "Notifications",
      "Profile",
    ]) {
      const link: Locator = menu(page).getByRole("link", { name, exact: true });
      await link.click();
      await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible({ timeout: 20000 });
      await expect(link).toHaveAttribute("aria-current", "page");
    }
  });

  test("Back to app returns to the page settings were opened from", async ({ page }) => {
    await page.goto("/dashboard/contacts");
    await page.getByRole("link", { name: "Settings", exact: true }).first().click();
    await menu(page).getByRole("link", { name: "Team", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible({ timeout: 20000 });

    await page.getByRole("link", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/dashboard\/contacts/);
    await expect(menu(page)).toHaveCount(0);
  });

  test("Projects and contacts counts what is in each list", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "settings-counts");
    await page.goto(`${WEB}/dashboard/settings/lists`);
    const main: Locator = page.getByRole("main");
    await expect(main.getByRole("link", { name: /^Labels/ })).toContainText("None yet", { timeout: 20000 });
    await expect(main.getByRole("link", { name: /^Project statuses/ })).toContainText("5 statuses");
    await expect(main.getByRole("link", { name: /^Pipelines/ })).toContainText("1 pipeline");

    const created = await page.request.post(`${API}/labels`, {
      data: { name: "Rush", color: "#ef4444" },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(context) },
    });
    expect(created.ok(), await created.text()).toBe(true);
    await page.reload();
    await expect(main.getByRole("link", { name: /^Labels/ })).toContainText("1 label");
    await context.close();
  });

  test("on a phone the menu is its own page, and each page leads back to it", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/dashboard/settings");
    await menu(page).getByRole("link", { name: /^Client payments/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Client payments" })).toBeVisible({ timeout: 20000 });
    await page.getByRole("main").getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  });
});

test.describe("Settings that moved", () => {
  test("changing a password is on Sign-in and security, and the new one works", async ({ browser }) => {
    const { context, page, email, password } = await createOwner(browser, "settings-password");
    await page.goto(`${WEB}/dashboard/settings/account`);
    await expect(page.getByRole("heading", { name: "Danger zone" })).toBeVisible({ timeout: 20000 });
    await expect(page.getByLabel("New password", { exact: true })).toHaveCount(0);

    await page.goto(`${WEB}/dashboard/settings/security`);
    await page.getByLabel("Current password").fill(password);
    await page.getByLabel("New password", { exact: true }).fill("Changed123!x");
    await page.getByLabel("Confirm new password").fill("Changed123!x");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("Password changed")).toBeVisible({ timeout: 10000 });

    const signIn = await page.request.post(`${API}/auth/sign-in/email`, {
      data: { email, password: "Changed123!x" },
      headers: { Origin: WEB },
    });
    expect(signIn.ok(), await signIn.text()).toBe(true);
    await context.close();
  });

  test("requiring two-factor for staff is on Team, and needs the owner's own first", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "settings-staff-2fa");
    await page.goto(`${WEB}/dashboard/settings/security`);
    await expect(page.getByRole("heading", { name: "Two-factor authentication" })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText("Require two-factor for staff")).toHaveCount(0);

    await page.goto(`${WEB}/dashboard/settings/team`);
    await expect(page.getByRole("checkbox", { name: "Require two-factor for owners and admins" })).toBeDisabled({
      timeout: 20000,
    });
    await page.getByRole("main").getByRole("link", { name: "Sign-in and security" }).click();
    await expect(page).toHaveURL(/\/dashboard\/settings\/security$/);
    await context.close();
  });

  test("a client is sent to the portal instead of settings", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "nav-client");
    const { clientEmail, password } = await inviteAndAcceptClient(browser, page, "nav-client");
    const { context: clientContext, page: client } = await signIn(browser, clientEmail, password);
    await client.goto(`${WEB}/dashboard/settings/branding`);
    await expect(client).toHaveURL(/\/portal/);
    await clientContext.close();
    await context.close();
  });
});
