import { test, expect } from "@playwright/test";
import type { Page, Request } from "@playwright/test";

// The signup bot check (Cloudflare Turnstile) is on only when the instance sets
// both TURNSTILE_* keys. The shared API runs without them, so the enabled case
// intercepts /health/config and stands in a stub for Cloudflare's script.

const CLOUDFLARE = "challenges.cloudflare.com";

// Renders nothing and hands back a token once the visitor ticks the stub box.
const STUB_TURNSTILE = `
window.turnstile = {
  render(el, options) {
    const box = document.createElement("button");
    box.type = "button";
    box.textContent = "I am human";
    box.onclick = () => options.callback("stub-token");
    el.appendChild(box);
    return "w1";
  },
  remove() {},
};`;

async function fillSignup(page: Page): Promise<void> {
  await expect(page.getByLabel("Agency / Company Name")).toBeVisible();
  await page.getByLabel("Your Name").fill("Pat Bot");
  await page.getByLabel("Email").fill(`bot-check-${Date.now()}@test.local`);
  await page.getByLabel("Password").fill("BotCheck123!");
  await page.getByLabel("Agency / Company Name").fill("Bot Check Co");
}

test.describe("signup bot check", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("is off by default and makes no request to Cloudflare", async ({ page }) => {
    const cloudflareRequests: string[] = [];
    page.on("request", (req: Request) => {
      if (req.url().includes(CLOUDFLARE)) cloudflareRequests.push(req.url());
    });

    await page.goto("/signup");
    await fillSignup(page);
    await expect(page.getByRole("button", { name: "Create Account" })).toBeEnabled();
    await expect(page.getByTestId("turnstile")).toHaveCount(0);
    expect(cloudflareRequests).toEqual([]);
  });

  test("when configured, signup waits for the check and sends its token", async ({ page }) => {
    await page.route("**/api/health/config", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ billingEnabled: false, signupEnabled: true, currency: "usd", turnstileSiteKey: "site-key" }),
      }),
    );
    await page.route(`https://${CLOUDFLARE}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/javascript", body: STUB_TURNSTILE }),
    );
    let sent: Record<string, unknown> | undefined;
    await page.route("**/api/onboarding/signup", async (route) => {
      sent = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ success: true }) });
    });
    await page.route("**/setup", (route) => route.fulfill({ status: 200, body: "setup" }));

    await page.goto("/signup");
    await fillSignup(page);
    const submit = page.getByRole("button", { name: "Create Account" });
    await expect(submit).toBeDisabled();

    await page.getByRole("button", { name: "I am human" }).click();
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect.poll(() => sent?.turnstileToken).toBe("stub-token");
  });

  test("says so when Cloudflare's script is blocked", async ({ page }) => {
    await page.route("**/api/health/config", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ billingEnabled: false, signupEnabled: true, currency: "usd", turnstileSiteKey: "site-key" }),
      }),
    );
    await page.route(`https://${CLOUDFLARE}/**`, (route) => route.abort("blockedbyclient"));

    await page.goto("/signup");
    await expect(page.getByText(/couldn't load the bot check/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Create Account" })).toBeDisabled();
  });
});
