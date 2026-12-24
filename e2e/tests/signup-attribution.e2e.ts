import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

// The marketing site carries campaign params onto signup links. The signup
// page sends the allowlisted ones with the new account, and the API accepts
// them, so the workspace records where it came from.

async function fillSignup(page: Page, email: string): Promise<void> {
  await expect(page.getByLabel("Agency / Company Name")).toBeVisible();
  await page.getByLabel("Your Name").fill("Pat Source");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("SourcePass123!");
  await page.getByLabel("Agency / Company Name").fill("Source Co");
  await page.getByRole("button", { name: "Create Account" }).click();
}

/** Answers the signup request without the API and returns what it carried. */
async function stubSignup(page: Page): Promise<() => unknown> {
  let sent: Record<string, unknown> | undefined;
  await page.route("**/api/onboarding/signup", async (route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ success: true }) });
  });
  await page.route("**/setup", (route) => route.fulfill({ status: 200, body: "setup" }));
  return (): unknown => sent?.attribution;
}

test.describe("signup attribution", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("sends only the allowlisted campaign params with the signup", async ({ page }) => {
    const sentAttribution: () => unknown = await stubSignup(page);

    await page.goto("/signup?utm_source=reddit&utm_campaign=r-agency&ref=hero&rdt_cid=click-abc&secret=nope");
    await fillSignup(page, `attr-stub-${Date.now()}@test.local`);

    await expect.poll(sentAttribution).toEqual({
      utm_source: "reddit",
      utm_campaign: "r-agency",
      ref: "hero",
      rdt_cid: "click-abc",
    });
  });

  test("remembers the source when the visitor comes back without params", async ({ page }) => {
    const sentAttribution: () => unknown = await stubSignup(page);

    await page.goto("/signup?utm_source=github");
    await expect(page.getByLabel("Agency / Company Name")).toBeVisible();
    await page.goto("/signup");
    await fillSignup(page, `attr-return-${Date.now()}@test.local`);

    await expect.poll(sentAttribution).toEqual({ utm_source: "github" });
  });

  test("sends the plan and the site the visitor came from, as its origin only", async ({ page }) => {
    const sentAttribution: () => unknown = await stubSignup(page);

    await page.goto("/signup?plan=pro&utm_source=reddit", {
      referer: "https://atrium.vibralabs.co/pricing?token=private",
    });
    await fillSignup(page, `attr-plan-${Date.now()}@test.local`);

    await expect.poll(sentAttribution).toEqual({
      utm_source: "reddit",
      plan: "pro",
      referrer: "https://atrium.vibralabs.co",
    });
  });

  test("the API accepts a signup that carries attribution", async ({ page }) => {
    await page.goto("/signup?utm_source=reddit&ref=vs-assembly&rdt_cid=click-real&plan=pro", {
      referer: "https://atrium.vibralabs.co/",
    });
    await fillSignup(page, `attr-real-${Date.now()}@test.local`);
    await expect(page).toHaveURL(/\/setup/, { timeout: 15000 });
  });
});
