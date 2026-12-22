import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { getCsrfTokenFromContext } from "./helpers";

/**
 * The Google round trip itself is covered by the API integration test
 * (google-sign-in.integration.spec.ts), which stubs Google's token endpoint:
 * Better Auth calls it from the server, out of a browser test's reach. This
 * covers what a browser sees: no Google anywhere by default, and the
 * "Name your workspace" step a Google signup lands on.
 */
const WEB_URL = "http://localhost:3000";
const API_URL = "http://localhost:3001";

test.describe("Google sign-in", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("is off without GOOGLE_CLIENT_ID: no button and no request to Google", async ({ page }) => {
    const googleRequests: string[] = [];
    page.on("request", (req) => {
      if (/google(apis)?\.com/.test(new URL(req.url()).hostname) && !/fonts\./.test(req.url())) googleRequests.push(req.url());
    });
    const options = await page.request.get(`${API_URL}/api/sign-in-options`);
    expect((await options.json()).google).toBe(false);

    for (const path of ["/login", "/signup"]) {
      await page.goto(`${WEB_URL}${path}`);
      await expect(page.getByRole("heading").first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
    }
    expect(googleRequests).toEqual([]);
  });

  test("with Google on, signup starts with a choice and keeps the form behind email", async ({ page }) => {
    await page.route("**/api/sign-in-options", (route) =>
      route.fulfill({ json: { magicLink: true, passkey: true, google: true } }),
    );
    await page.goto(`${WEB_URL}/signup`);
    const google = page.getByRole("button", { name: "Continue with Google" });
    await expect(google).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveCount(0);

    await page.getByRole("button", { name: "Continue with email" }).click();
    await expect(page.getByLabel("Your Name")).toBeFocused();
    await expect(google).toBeHidden();
    await page.getByLabel("Password").fill("abcdefgh");
    await expect(page.getByText("Still needs an uppercase letter, a number, a special character.")).toBeVisible();

    await page.getByRole("button", { name: "Other ways to sign up" }).click();
    await expect(google).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveCount(0);
  });

  test("a signed-in user with no workspace names one and lands in it", async ({ browser }) => {
    // What a Google signup leaves behind: an account and a session, but no workspace.
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();
    const email: string = `google-like-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
    const signUp = await page.request.post(`${API_URL}/api/auth/sign-up/email`, {
      headers: { Origin: WEB_URL },
      data: { name: "Gee Person", email, password: "GoogleLike123!" },
    });
    expect(signUp.ok()).toBeTruthy();

    await page.goto(`${WEB_URL}/dashboard`);
    await expect(page).toHaveURL(/\/create-workspace/, { timeout: 15000 });
    await page.getByLabel("Agency / Company Name").fill("Gee Studio");
    await page.getByRole("button", { name: "Create workspace" }).click();

    // A new owner goes on to the setup wizard, inside the new workspace.
    await expect(page).toHaveURL(/\/(setup|dashboard)/, { timeout: 15000 });
    const current = await page.request.get(`${API_URL}/api/organization/current`);
    expect((await current.json()).name).toBe("Gee Studio");

    // It acts on the session, so a request without the CSRF token is refused.
    const forged = await page.request.post(`${API_URL}/api/onboarding/workspace`, {
      headers: { Origin: WEB_URL },
      data: { orgName: "Forged" },
    });
    expect(forged.status()).toBe(403);

    // Naming a second one is refused: this step is only for someone with none.
    const again = await page.request.post(`${API_URL}/api/onboarding/workspace`, {
      headers: { Origin: WEB_URL, "x-csrf-token": await getCsrfTokenFromContext(context) },
      data: { orgName: "Another" },
    });
    expect(again.status()).toBe(409);
    await context.close();
  });
});
