import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createOwner } from "./helpers";

const WEB_URL = "http://localhost:3000";
const API = "http://localhost:3001/api";

async function signIn(context: BrowserContext, email: string, password: string): Promise<Page> {
  const page: Page = await context.newPage();
  await page.goto(`${WEB_URL}/login`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 15000 });
  return page;
}

test.describe("active sessions", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("lists both browsers and signing one out ends it on its next request", async ({ browser }) => {
    const { context: first, page, email, password } = await createOwner(browser, "sessions-owner");
    const second: BrowserContext = await browser.newContext({ storageState: undefined });
    const other: Page = await signIn(second, email, password);

    // Cache the other browser's session in the API, as normal use would.
    expect((await other.request.get(`${API}/sessions`)).ok()).toBeTruthy();

    await page.goto(`${WEB_URL}/dashboard/settings/security`);
    const rows: Locator = page.getByTestId("session-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: "This browser" })).toHaveCount(1);

    await rows.filter({ hasNotText: "This browser" }).getByRole("button", { name: "Sign out" }).click();
    await expect(rows).toHaveCount(1);

    // Its API calls fail at once, inside the session cache's 30 seconds.
    expect((await other.request.get(`${API}/sessions`)).status()).toBe(401);
    await other.goto(`${WEB_URL}/dashboard`);
    await expect(other).toHaveURL(/\/login/, { timeout: 15000 });

    // The browser that did it is still signed in.
    await page.reload();
    await expect(page.getByTestId("sessions-section")).toBeVisible();
    await second.close();
    await first.close();
  });

  test("sign out everywhere else keeps only this browser", async ({ browser }) => {
    const { context: first, page, email, password } = await createOwner(browser, "sessions-all");
    const second: BrowserContext = await browser.newContext({ storageState: undefined });
    const third: BrowserContext = await browser.newContext({ storageState: undefined });
    const pages: Page[] = [await signIn(second, email, password), await signIn(third, email, password)];

    await page.goto(`${WEB_URL}/dashboard/settings/security`);
    await expect(page.getByTestId("session-row")).toHaveCount(3);
    await page.getByRole("button", { name: "Sign out everywhere else" }).click();
    await expect(page.getByTestId("session-row")).toHaveCount(1);

    for (const other of pages) {
      await other.goto(`${WEB_URL}/dashboard`);
      await expect(other).toHaveURL(/\/login/, { timeout: 15000 });
    }
    await Promise.all([second.close(), third.close(), first.close()]);
  });
});
