import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createOwner } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

function bar(page: Page): Locator {
  return page.getByRole("complementary", { name: "Unsaved changes" });
}

function warning(page: Page): Locator {
  return page.getByRole("dialog", { name: "Leave without saving?" });
}

test.describe("Unsaved settings", () => {
  test.describe.configure({ mode: "serial" });
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    ({ context, page } = await createOwner(browser, "settings-unsaved"));
  });
  test.afterAll(async () => {
    await context.close();
  });

  async function openProfileAndEdit(name: string): Promise<Locator> {
    await page.goto(`${WEB}/dashboard/settings/account`);
    const input: Locator = page.getByLabel("Name", { exact: true });
    await expect(input).toBeVisible({ timeout: 20000 });
    await input.fill(name);
    await expect(bar(page)).toContainText("Unsaved changes: name");
    return input;
  }

  test("the bar shows only while something differs, and Discard puts it back", async () => {
    await page.goto(`${WEB}/dashboard/settings/account`);
    const input: Locator = page.getByLabel("Name", { exact: true });
    await expect(input).toBeVisible({ timeout: 20000 });
    const original: string = await input.inputValue();
    await expect(bar(page)).toHaveCount(0);

    await input.fill("Someone Else");
    await expect(bar(page)).toBeVisible();
    await input.fill(original);
    await expect(bar(page)).toHaveCount(0);

    await input.fill("Someone Else");
    await bar(page).getByRole("button", { name: "Discard" }).click();
    await expect(input).toHaveValue(original);
    await expect(bar(page)).toHaveCount(0);
  });

  test("one save covers every changed field on the page", async () => {
    await page.goto(`${WEB}/dashboard/settings/branding`);
    await page.getByLabel("Company name").fill("Harbor Works");
    await page.getByLabel("Timezone").selectOption("Europe/Berlin");
    await page.getByLabel("Brand color code").fill("#7c2d92");
    await expect(bar(page)).toContainText("company name, timezone and brand color");
    await bar(page).getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Changes saved")).toBeVisible();
    await expect(bar(page)).toHaveCount(0);

    await page.reload();
    await expect(page.getByLabel("Company name")).toHaveValue("Harbor Works");
    await expect(page.getByLabel("Timezone")).toHaveValue("Europe/Berlin");
    await expect(page.getByLabel("Brand color code")).toHaveValue("#7c2d92");
  });

  test("a part that fails is named and stays unsaved, while the rest is saved", async () => {
    await page.goto(`${WEB}/dashboard/settings/branding`);
    await page.getByLabel("Company name").fill("");
    await page.getByLabel("Timezone").selectOption("Asia/Tokyo");
    await bar(page).getByRole("button", { name: "Save changes" }).click();
    await expect(bar(page).getByRole("alert")).toHaveText("Couldn't save company name: Enter a company name");
    await expect(bar(page)).toContainText("Unsaved changes: company name");
    await expect(page.getByText("Changes saved")).toHaveCount(0);
    expect((await (await page.request.get(`${API}/settings`)).json()).timezone).toBe("Asia/Tokyo");
    await bar(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByLabel("Company name")).toHaveValue("Harbor Works");
  });

  test("a menu link asks first: Cancel stays with the edit, Leave drops it", async () => {
    const input: Locator = await openProfileAndEdit("Not Saved");
    const security: Locator = page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Sign-in and security" });
    await security.click();
    await expect(warning(page)).toContainText("Your changes to name will be lost.");
    await warning(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(input).toHaveValue("Not Saved");

    await security.click();
    await warning(page).getByRole("button", { name: "Leave" }).click();
    await expect(page).toHaveURL(/\/settings\/security$/);
    await expect(bar(page)).toHaveCount(0);
  });

  test("Back to app, the browser's Back button and signing out ask too", async () => {
    await page.goto(`${WEB}/dashboard/settings/team`);
    await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Profile" }).click();
    const input: Locator = page.getByLabel("Name", { exact: true });
    await expect(input).toBeVisible({ timeout: 20000 });
    await input.fill("Not Saved");
    await expect(bar(page)).toBeVisible();

    await page.getByRole("link", { name: "Back to app" }).click();
    await warning(page).getByRole("button", { name: "Cancel" }).click();

    await page.getByRole("button", { name: "Sign Out" }).click();
    await warning(page).getByRole("button", { name: "Cancel" }).click();
    expect((await page.request.get(`${API}/settings`)).status()).toBe(200);

    await page.goBack();
    await expect(warning(page)).toBeVisible();
    await warning(page).getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(input).toHaveValue("Not Saved");

    await page.goBack();
    await warning(page).getByRole("button", { name: "Leave" }).click();
    await expect(page).toHaveURL(/\/settings\/team$/);
  });

  test("reloading asks through the browser's own dialog", async () => {
    await openProfileAndEdit("Not Saved");
    const dialog = page.waitForEvent("dialog");
    // Started from the page: page.reload() would wait for a load that is cancelled below.
    await page.evaluate(() => setTimeout(() => window.location.reload()));
    const shown = await dialog;
    expect(shown.type()).toBe("beforeunload");
    await shown.dismiss();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Not Saved");
    await bar(page).getByRole("button", { name: "Discard" }).click();
  });

  test("Enter in a field saves, with only the keyboard", async () => {
    const input: Locator = await openProfileAndEdit("Keyboard Kim");
    await input.press("Enter");
    await expect(page.getByText("Changes saved")).toBeVisible();
    await page.reload();
    await expect(input).toHaveValue("Keyboard Kim");
  });

  test("the bar covers no field or button at the end of a page on a phone", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openProfileAndEdit("Phone Edit");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await page.getByRole("button", { name: "Delete account" }).boundingBox();
    const box = await bar(page).boundingBox();
    expect(last!.y + last!.height).toBeLessThanOrEqual(box!.y);
    await bar(page).getByRole("button", { name: "Discard" }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
  });
});
