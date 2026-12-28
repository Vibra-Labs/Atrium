import { test, expect, type Page } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001";

/**
 * The global-setup account starts in a single workspace. These tests create a second
 * one through the settings page and then exercise switching between the two.
 *
 * A newly created org has setupCompleted=false, so the owner is sent to the
 * setup wizard straight after creating it — complete it via the API (the same
 * path global-setup uses) to get back to the dashboard.
 */
async function completeSetupIfNeeded(page: Page): Promise<void> {
  if (!page.url().includes("/setup")) return;
  // Any GET sets the csrf-token cookie the mutating POST has to echo back.
  await page.request.get(`${API}/api/setup/status`);
  const csrf = await getCsrfTokenFromContext(page.context());
  await page.request.post(`${API}/api/setup/complete`, {
    headers: { "x-csrf-token": csrf },
  });
  await page.goto("/dashboard", { waitUntil: "networkidle" });
}

async function createOrg(page: Page, name: string): Promise<void> {
  // A previous test may have left a freshly created org mid-wizard, which
  // redirects every dashboard route to /setup. Clear that first.
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await completeSetupIfNeeded(page);

  await page.goto("/dashboard/settings/organizations");
  // Placeholder, not label: the setup wizard also has a "Company Name"
  // field, and a label match would hit it when a redirect lands us there.
  await page.getByPlaceholder("Company name").fill(name);
  await page.getByRole("button", { name: /^create$/i }).click();
  // Anchored: the settings URL we start on also contains "dashboard",
  // so an unanchored match would resolve before the create even lands.
  await page.waitForURL(/\/(dashboard|setup)$/, { timeout: 20000 });
  await page.waitForLoadState("networkidle");
  await completeSetupIfNeeded(page);
}

test.describe("Workspaces", () => {
  // These tests create organizations on the shared global-setup account. Left
  // behind, they change what the post-login handler picks as the active org
  // (lib/api.ts takes orgs[0]), which strands later test files in an empty
  // organization. So put the account back the way it was found.
  let originalOrgId = "";

  // browser.newPage() does not apply the config's storageState (only the
  // page/context fixtures do), so build an authenticated context explicitly
  // or these hooks run unauthenticated and silently do nothing.
  const STORAGE_STATE = "e2e/.auth/user.json";

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: STORAGE_STATE });
    const page = await context.newPage();
    const active = await page.request
      .get(`${API}/api/auth/organization/get-full-organization`)
      .then((r) => r.json());
    originalOrgId = active?.id ?? "";
    expect(originalOrgId, "beforeAll must resolve the active org").not.toBe("");
    await context.close();
  });

  test.afterAll(async ({ browser }) => {
    const context = await browser.newContext({ storageState: STORAGE_STATE });
    const page = await context.newPage();
    await page.request.get(`${API}/api/auth/organization/list`);
    const csrf = await getCsrfTokenFromContext(page.context());
    // The orgs created here are left in place — deletion isn't exposed and
    // each run uses a fresh account anyway. What matters is the active org:
    // restore it, or later files run against an organization with no data.
    if (originalOrgId) {
      await page.request.post(`${API}/api/auth/organization/set-active`, {
        headers: { "x-csrf-token": csrf, "Content-Type": "application/json" },
        data: { organizationId: originalOrgId },
      });
    }
    await context.close();
  });

  test("the Workspaces page lists the current one", async ({
    page,
  }) => {
    await page.goto("/dashboard/settings/organizations");
    await expect(
      page.getByRole("heading", { name: /^workspaces$/i }),
    ).toBeVisible();
    await expect(page.getByText(/current/i)).toBeVisible();
  });

  test("the menu opens with a single workspace, and works from the keyboard", async ({ browser }) => {
    // A fresh owner, so other tests that add workspaces can't affect this one.
    const { context, page } = await createOwner(browser, "single-org");
    try {
      const org: { name: string } = await page.request.get(`${API}/api/organization/current`).then((r) => r.json());
      await page.goto("http://localhost:3000/dashboard");
      const trigger = page.getByRole("button", { name: /workspace menu/i });
      await expect(trigger).toContainText(org.name, { timeout: 15000 });

      await trigger.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu", { name: "Workspace" });
      await expect(menu.getByRole("menuitem")).toHaveText(["Settings", "Customize menu", "New workspace", "Sign out"]);
      await expect(menu.getByRole("menuitemradio")).toHaveText([org.name]);
      await expect(menu.getByRole("menuitemradio")).toHaveAttribute("aria-checked", "true");

      await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeFocused();
      await page.keyboard.press("ArrowUp");
      await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem", { name: "Customize menu" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();

      await page.keyboard.press("Enter");
      await menu.getByRole("menuitem", { name: "Sign out" }).click();
      await expect(page).toHaveURL(/\/login/, { timeout: 15000 });
    } finally {
      await context.close();
    }
  });

  test("New workspace is offered only when the server would accept one", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "no-new-org");
    try {
      const current: { canCreateWorkspace: boolean } = await page.request
        .get(`${API}/api/organization/current`)
        .then((r) => r.json());
      expect(current.canCreateWorkspace).toBe(true);

      // The settings page asks from the browser, so answer as a locked-down install (ALLOW_SIGNUPS=false) would.
      await page.route("**/api/organization/current", (route) =>
        route.fulfill({ json: { ...current, canCreateWorkspace: false } }),
      );
      await page.goto("http://localhost:3000/dashboard/settings/organizations");
      await expect(page.getByText("Current", { exact: true })).toBeVisible({ timeout: 15000 });
      await expect(page.getByPlaceholder("Company name")).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("creating a workspace makes it active", async ({
    page,
  }) => {
    const name = `Second Co ${Date.now()}`;
    await createOrg(page, name);

    const switcher = page.getByRole("button", {
      name: /workspace menu/i,
    });
    await expect(switcher).toBeVisible();
    await expect(switcher).toContainText(name.slice(0, 6));
  });

  test("switching workspaces changes the active one", async ({ page }) => {
    const name = `Switch Co ${Date.now()}`;
    await createOrg(page, name);

    await page.getByRole("button", { name: /workspace menu/i }).click();
    await page.getByRole("menuitemradio", { name: /E2E Test Org/ }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 20000 });
    await page.waitForLoadState("networkidle");

    await expect(
      page.getByRole("button", { name: /workspace menu/i }),
    ).toContainText("E2E Test");
  });

  test("the workspace menu links to creating another", async ({
    page,
  }) => {
    await createOrg(page, `Link Co ${Date.now()}`);

    await page.getByRole("button", { name: /workspace menu/i }).click();
    await page.getByRole("menuitem", { name: "New workspace" }).click();
    await expect(page).toHaveURL(/\/dashboard\/settings\/organizations$/);
  });

  test("the phone menu can switch workspaces", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await createOrg(page, `Mobile Co ${Date.now()}`);

    await page.getByRole("button", { name: /open menu/i }).click();
    const switcher = page.getByRole("button", {
      name: /workspace menu/i,
    });
    await expect(switcher).toBeVisible();

    await switcher.click();
    await page.getByRole("menuitemradio", { name: /E2E Test Org/ }).click();
    await page.waitForURL(/\/dashboard$/, { timeout: 20000 });
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("E2E Test Org").first()).toBeVisible();
  });
});
