import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

// Pro can be billed monthly or yearly once it has a yearly Stripe price.
// Plans and the subscription are stubbed so the test doesn't depend on Stripe.

const API = "http://localhost:3001/api";

const BASE_PLAN = {
  maxProjects: -1,
  maxStorageMb: 10240,
  maxMembers: -1,
  maxClients: -1,
  maxSeats: -1,
  features: ["Unlimited projects"],
  description: "For growing agencies",
  priceLifetime: 0,
};

function plans(proYearlyPriceId: string | null): Array<Record<string, unknown>> {
  return [
    { ...BASE_PLAN, id: "free", name: "Free", slug: "free", stripePriceId: null, stripeYearlyPriceId: null, priceMonthly: 0, priceYearly: 0, isRecurring: false, features: ["3 projects"] },
    { ...BASE_PLAN, id: "pro", name: "Pro", slug: "pro", stripePriceId: "price_m", stripeYearlyPriceId: proYearlyPriceId, priceMonthly: 2999, priceYearly: 29000, isRecurring: true },
  ];
}

async function openBilling(page: Page, proYearlyPriceId: string | null): Promise<{ checkoutBodies: Array<Record<string, unknown>> }> {
  const checkoutBodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/health/config", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ billingEnabled: true, signupEnabled: true }) }),
  );
  await page.route("**/api/billing/plans", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ plans: plans(proYearlyPriceId), lifetimeSeatsRemaining: null }) }),
  );
  await page.route("**/api/billing/subscription", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        subscription: { id: "s", planId: "free", status: "active", stripeSubscriptionId: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, plan: plans(proYearlyPriceId)[0] },
        usage: { projects: 0, storageMb: 0, members: 1, clients: 0 },
      }),
    }),
  );
  await page.route("**/api/billing/checkout", async (route) => {
    checkoutBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    // Point checkout back at the page so nothing leaves the app.
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ url: "/dashboard/settings/billing" }) });
  });
  await page.goto("/dashboard/settings/billing");
  return { checkoutBodies };
}

test.describe("Pro monthly or yearly", () => {
  test("shows cents, so the page matches what Stripe charges", async ({ page }) => {
    await openBilling(page, "price_y");
    await expect(page.locator("#plan-pro")).toContainText("$29.99");
    await expect(page.getByRole("button", { name: "Upgrade to Pro — $29.99/mo" })).toBeVisible();
  });

  test("switching to yearly shows the yearly price and checks out yearly", async ({ page }) => {
    const { checkoutBodies } = await openBilling(page, "price_y");
    await page.getByRole("radio", { name: "Yearly" }).click();
    await expect(page.locator("#plan-pro")).toContainText("$290");
    await expect(page.getByTestId("yearly-per-month")).toContainText("about $24.17 a month");
    await expect(page.getByTestId("yearly-savings")).toContainText("Save 19% yearly");
    await page.getByRole("button", { name: "Upgrade to Pro — $290/yr" }).click();
    await expect.poll(() => checkoutBodies[0]?.interval).toBe("year");
    expect(checkoutBodies[0]?.planSlug).toBe("pro");
  });

  test("monthly checkout sends no interval", async ({ page }) => {
    const { checkoutBodies } = await openBilling(page, "price_y");
    await page.getByRole("button", { name: "Upgrade to Pro — $29.99/mo" }).click();
    await expect.poll(() => checkoutBodies.length).toBe(1);
    expect(checkoutBodies[0]?.interval).toBeUndefined();
  });

  test("no yearly choice until Pro has a yearly price", async ({ page }) => {
    await openBilling(page, null);
    await expect(page.locator("#plan-pro")).toContainText("$29.99");
    await expect(page.getByRole("radio", { name: "Yearly" })).toHaveCount(0);
  });

  test("the API rejects an unknown billing interval", async ({ page, context }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1, name: /^Good (morning|afternoon|evening)/ })).toBeVisible({ timeout: 10000 });
    const csrfToken = (await context.cookies()).find((c) => c.name === "csrf-token")?.value || "";
    const res = await page.request.post(`${API}/billing/checkout`, {
      data: { planSlug: "pro", interval: "weekly", successUrl: "http://localhost:3000/ok", cancelUrl: "http://localhost:3000/cancel" },
      headers: { "x-csrf-token": csrfToken },
    });
    expect(res.status()).toBe(400);
  });
});
