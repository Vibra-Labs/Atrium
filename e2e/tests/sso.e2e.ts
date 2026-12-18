import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { createOwner, markEmailVerified, withDb } from "./helpers";

/**
 * The sign-in round trip itself is covered by the API integration test
 * (sso.integration.spec.ts), which signs ID tokens with a fake identity
 * provider: Better Auth fetches its keys and tokens from the server, out of a
 * browser test's reach. This covers what a browser sees: the owner's settings,
 * the /sso page, and an admin held to "Require SSO".
 */
const WEB = "http://localhost:3000";
const API = "http://localhost:3001";

/** The context's CSRF token. Any Atrium (non-auth) request sets the cookie, so make one if needed. */
async function csrf(context: BrowserContext): Promise<string> {
  const find = async (): Promise<string | undefined> =>
    (await context.cookies()).find((c) => c.name === "csrf-token")?.value;
  const existing: string | undefined = await find();
  if (existing) return existing;
  await context.request.get(`${API}/api/two-factor/status`);
  return (await find()) ?? "";
}

function authPost(page: Page, path: string, data: unknown = {}) {
  return page.request.post(`${API}/api/auth${path}`, { data, headers: { Origin: WEB } });
}

async function addAdmin(browser: Browser, ownerPage: Page): Promise<{ page: Page; context: BrowserContext }> {
  const email = `sso-admin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  const invite = await authPost(ownerPage, "/organization/invite-member", { email, role: "admin" });
  expect(invite.ok(), await invite.text()).toBe(true);
  const invitationId: string = ((await invite.json()) as { id: string }).id;

  const context: BrowserContext = await browser.newContext({ storageState: undefined });
  const page: Page = await context.newPage();
  const signUp = await authPost(page, "/sign-up/email", { name: "SSO Admin", email, password: "Admin123!x" });
  expect(signUp.ok(), await signUp.text()).toBe(true);
  await markEmailVerified(email);
  const accept = await authPost(page, "/organization/accept-invitation", { invitationId });
  expect(accept.ok(), await accept.text()).toBe(true);
  return { page, context };
}

/** What the owner's form plus a found DNS record leave behind; saving needs a reachable identity provider. */
async function addVerifiedProvider(ownerPage: Page): Promise<string> {
  const org = await ownerPage.request.get(`${API}/api/organization/current`);
  const organizationId: string = ((await org.json()) as { id: string }).id;
  const domain = `sso-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.test`;
  await withDb((prisma) =>
    prisma.ssoProvider.create({
      data: {
        id: `e2e-${organizationId}`,
        providerId: `ws-${organizationId}`,
        organizationId,
        userId: "e2e",
        issuer: "https://idp.e2e.invalid",
        oidcConfig: JSON.stringify({ issuer: "https://idp.e2e.invalid", clientId: "e2e-client", clientSecret: "x" }),
        domain,
        domainVerified: true,
      },
    }),
  );
  return organizationId;
}

async function removeProvider(organizationId: string): Promise<void> {
  await withDb((prisma) => prisma.ssoProvider.deleteMany({ where: { organizationId } }));
}

test.describe("Single sign-on", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the SSO page says when no workspace uses SSO for an email domain", async ({ page }) => {
    await page.goto(`${WEB}/sso`);
    await expect(page.getByRole("heading", { name: "Sign in with SSO" })).toBeVisible();
    await page.getByLabel("Work email").fill(`nobody@no-sso-${Date.now()}.test`);
    await page.getByRole("button", { name: "Continue with SSO" }).click();
    await expect(page.getByText("No workspace uses single sign-on for that email domain.")).toBeVisible();
    await expect(page).toHaveURL(/\/sso$/);
  });

  test("the SSO page explains a refusal the identity provider round trip came back with", async ({ page }) => {
    await page.goto(`${WEB}/sso?error=SSO_NOT_STAFF`);
    await expect(page.getByText(/only for the workspace's owners and admins/)).toBeVisible();
  });

  test("the plugin's own provider management is closed", async ({ page }) => {
    const res = await page.request.post(`${API}/api/auth/sso/register`, {
      headers: { Origin: WEB },
      data: { providerId: "x", issuer: "https://idp.example.com", domain: "example.com" },
    });
    expect(res.status()).toBe(404);
  });

  test("an owner sees the redirect URI and gets a plain error for a non-https issuer", async ({ browser }) => {
    const { page, context } = await createOwner(browser, "sso-settings");
    await page.goto(`${WEB}/dashboard/settings/security`);
    const section = page.getByTestId("sso-section");
    await expect(section).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("sso-redirect-uri")).toContainText("/api/auth/sso/callback/ws-");
    // No provider yet, so nothing to require.
    await expect(page.getByTestId("sso-require")).toHaveCount(0);

    await section.getByLabel("Issuer URL").fill("http://idp.example.com");
    await section.getByLabel("Client ID").fill("client");
    await section.getByLabel("Client secret").fill("secret");
    await section.getByLabel("Email domain").fill("example.com");
    await section.getByRole("button", { name: "Save provider" }).click();
    await expect(section.getByRole("alert")).toContainText("must start with https://");

    const required = await page.request.put(`${API}/api/sso/requirement`, {
      headers: { "x-csrf-token": await csrf(context) },
      data: { required: true },
    });
    expect(required.status()).toBe(400);
    await context.close();
  });

  test("a verified provider shows on the login page, with its status and the require switch in settings", async ({ browser }) => {
    const { page, context } = await createOwner(browser, "sso-verified");
    const organizationId: string = await addVerifiedProvider(page);
    try {
      await page.goto(`${WEB}/dashboard/settings/security`);
      await expect(page.getByTestId("sso-domain-verified")).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId("sso-require")).toBeVisible();
      await expect(page.getByTestId("sso-verification")).toHaveCount(0);

      const anonymous: BrowserContext = await browser.newContext({ storageState: undefined });
      const login: Page = await anonymous.newPage();
      await login.goto(`${WEB}/login`);
      await login.getByTestId("sso-link").click();
      await expect(login).toHaveURL(/\/sso$/);
      await anonymous.close();
    } finally {
      await removeProvider(organizationId);
      await context.close();
    }
  });

  test("an admin is held to Require SSO, the owner is not, and only owners manage SSO", async ({ browser }) => {
    const { page, context } = await createOwner(browser, "sso-require");
    const organizationId: string = await addVerifiedProvider(page);
    const admin = await addAdmin(browser, page);
    try {
      // No request from the admin before this: an ungated session is cached for up
      // to 30 seconds, so the switch (like "Require 2FA") reaches it within that.
      const on = await page.request.put(`${API}/api/sso/requirement`, {
        headers: { "x-csrf-token": await csrf(context) },
        data: { required: true },
      });
      expect(on.ok(), await on.text()).toBe(true);

      // The admin signed in with a password: refused, but can still switch workspace.
      const refused = await admin.page.request.get(`${API}/api/projects`);
      expect(refused.status()).toBe(403);
      expect(((await refused.json()) as { code?: string }).code).toBe("SSO_REQUIRED");
      expect((await admin.page.request.get(`${API}/api/auth/organization/list`)).status()).toBe(200);
      await admin.page.goto(`${WEB}/dashboard`);
      await admin.page.waitForURL(/\/sso/, { timeout: 20000 });

      // The owner is the break-glass path.
      expect((await page.request.get(`${API}/api/projects`)).status()).toBe(200);

      const off = await page.request.put(`${API}/api/sso/requirement`, {
        headers: { "x-csrf-token": await csrf(context) },
        data: { required: false },
      });
      expect(off.ok()).toBe(true);
      // A gated session is never cached, so turning it off frees the admin at once.
      expect((await admin.page.request.get(`${API}/api/projects`)).status()).toBe(200);
      // Only the owner manages SSO.
      expect((await admin.page.request.get(`${API}/api/sso`)).status()).toBe(403);
    } finally {
      await removeProvider(organizationId);
      await admin.context.close();
      await context.close();
    }
  });
});
