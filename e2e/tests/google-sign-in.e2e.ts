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

  test("a Google signup is counted once, and coming back to the page isn't", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();
    // A loaded GTM container whose tags need a moment to send. Leaving the page
    // before then loses them, as it does with the real one.
    await page.addInitScript(() => {
      window.google_tag_manager = {};
      window.dataLayer = {
        push: (entry: Record<string, unknown>) => {
          setTimeout(() => {
            const { eventCallback, eventTimeout: _eventTimeout, ...rest } = entry;
            const sent: unknown[] = JSON.parse(localStorage.getItem("__sent") ?? "[]");
            localStorage.setItem("__sent", JSON.stringify([...sent, rest]));
            if (typeof eventCallback === "function") eventCallback();
          }, 300);
          return 1;
        },
      } as unknown as Record<string, unknown>[];
    });
    const conversions = async (): Promise<Record<string, unknown>[]> =>
      (await page.evaluate(() => JSON.parse(localStorage.getItem("__sent") ?? "[]") as Record<string, unknown>[])).filter(
        (e) => e.event === "signup_completed",
      );

    // The ad click lands on signup, before the trip to Google.
    await page.goto(`${WEB_URL}/signup?utm_source=reddit&rdt_cid=click-abc`);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("atrium.signup-attribution")))
      .toContain("click-abc");
    const signUp = await page.request.post(`${API_URL}/api/auth/sign-up/email`, {
      headers: { Origin: WEB_URL },
      data: { name: "Gee Counted", email: `google-counted-${Date.now()}@test.local`, password: "GoogleLike123!" },
    });
    expect(signUp.ok()).toBeTruthy();

    await page.goto(`${WEB_URL}/create-workspace`);
    await page.getByLabel("Agency / Company Name").fill("Counted Studio");
    const created = page.waitForRequest((r) => r.url().endsWith("/onboarding/workspace") && r.method() === "POST");
    await page.getByRole("button", { name: "Create workspace" }).click();
    const sent = (await created).postDataJSON() as { conversionId?: string; attribution?: { rdt_cid?: string } };
    await expect(page).toHaveURL(/\/(setup|dashboard)/, { timeout: 15000 });

    // The server gets the ad click, and the same id as the pixel.
    expect(sent.attribution?.rdt_cid).toBe("click-abc");
    expect(sent.conversionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await conversions()).toEqual([{ event: "signup_completed", conversion_id: sent.conversionId }]);

    // Someone who already has a workspace is only signing in.
    await page.goto(`${WEB_URL}/create-workspace`);
    await expect(page).toHaveURL(/\/(setup|dashboard)/, { timeout: 15000 });
    await page.waitForTimeout(500);
    expect(await conversions()).toHaveLength(1);
    await context.close();
  });
});
