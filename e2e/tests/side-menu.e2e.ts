import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createAdmin, createOwner, getCsrfTokenFromContext, inviteAndAcceptClient, signIn } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";
const PAGE = `${WEB}/dashboard/settings/side-menu`;
const ALL: string[] = ["Overview", "Projects", "Calendar", "Contacts", "Reports", "Settings"];

function mainMenu(page: Page): Locator {
  return page.getByRole("navigation", { name: "Main" }).getByRole("link");
}

function bar(page: Page): Locator {
  return page.getByRole("complementary", { name: "Unsaved changes" });
}

async function put(page: Page, context: BrowserContext, hidden: unknown): Promise<number> {
  const res = await page.request.put(`${API}/sidebar-menu`, {
    headers: { "x-csrf-token": await getCsrfTokenFromContext(context) },
    data: { hidden },
  });
  return res.status();
}

test.describe("Side menu", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(90_000);

  let ownerContext: BrowserContext;
  let owner: Page;
  let adminContext: BrowserContext;
  let admin: Page;
  let secondContext: BrowserContext;
  let second: Page;

  test.beforeAll(async ({ browser }) => {
    ({ context: ownerContext, page: owner } = await createOwner(browser, "side-menu"));
    ({ context: adminContext, page: admin } = await createAdmin(browser, owner, "side-menu-a"));
    ({ context: secondContext, page: second } = await createAdmin(browser, owner, "side-menu-b"));
  });

  test.afterAll(async () => {
    await secondContext?.close();
    await adminContext?.close();
    await ownerContext?.close();
  });

  test("everything shows until the owner hides something", async () => {
    await owner.goto(`${WEB}/dashboard`);
    await expect(mainMenu(owner)).toHaveText(ALL);
  });

  test("the owner hides items from Customize menu, and the menu follows without a reload", async () => {
    await owner.goto(`${WEB}/dashboard`);
    await owner.evaluate(() => Object.assign(window, { stillTheSamePage: true }));
    await owner.getByRole("button", { name: /workspace menu/i }).click();
    await owner.getByRole("menuitem", { name: "Customize menu" }).click();
    await expect(owner.getByRole("heading", { level: 1, name: "Side menu" })).toBeVisible({ timeout: 20000 });
    await expect(owner.getByRole("checkbox", { name: /^Overview/ })).toBeDisabled();
    await expect(owner.getByRole("checkbox", { name: /^Settings/ })).toBeDisabled();

    await owner.getByRole("checkbox", { name: "Reports" }).uncheck();
    await owner.getByRole("checkbox", { name: "Calendar" }).uncheck();
    await expect(bar(owner)).toContainText("Unsaved changes: side menu");
    await bar(owner).getByRole("button", { name: "Save changes" }).click();
    await expect(owner.getByText("Changes saved")).toBeVisible();
    await expect(bar(owner)).toHaveCount(0);

    await owner.getByRole("link", { name: "Back to app" }).click();
    await expect(mainMenu(owner)).toHaveText(["Overview", "Projects", "Contacts", "Settings"]);
    expect(await owner.evaluate(() => "stillTheSamePage" in window)).toBe(true);
  });

  test("Discard and ticking an item back leave nothing to save", async () => {
    await owner.goto(PAGE);
    await owner.getByRole("checkbox", { name: "Contacts" }).uncheck();
    await expect(bar(owner)).toBeVisible();
    await owner.getByRole("checkbox", { name: "Contacts" }).check();
    await expect(bar(owner)).toHaveCount(0);
    await owner.getByRole("checkbox", { name: "Reports" }).check();
    await bar(owner).getByRole("button", { name: "Discard" }).click();
    await expect(owner.getByRole("checkbox", { name: "Reports" })).not.toBeChecked();
  });

  test("every staff member sees the owner's choice, with nothing flashing in first", async () => {
    for (const staff of [admin, second]) {
      await staff.goto(`${WEB}/dashboard`);
      await expect(mainMenu(staff)).toHaveText(["Overview", "Projects", "Contacts", "Settings"]);
      const html: string = await (await staff.request.get(`${WEB}/dashboard`)).text();
      const menu: string = /<nav aria-label="Main".*?<\/nav>/s.exec(html)?.[0] ?? "";
      expect(menu).toContain("/dashboard/projects");
      expect(menu).not.toContain("/dashboard/reports");
    }
  });

  test("a hidden page still opens by link", async () => {
    await admin.goto(`${WEB}/dashboard/reports`);
    await expect(admin.getByRole("heading", { name: "Time report" })).toBeVisible({ timeout: 20000 });
    await admin.goto(`${WEB}/dashboard/calendar`);
    await expect(admin.getByRole("button", { name: "Today" })).toBeVisible({ timeout: 20000 });
  });

  test("the phone menu hides them too", async () => {
    await admin.setViewportSize({ width: 390, height: 844 });
    await admin.goto(`${WEB}/dashboard`);
    await admin.getByRole("button", { name: "Open menu" }).click();
    await expect(mainMenu(admin)).toHaveText(["Overview", "Projects", "Contacts", "Settings"]);
    await admin.setViewportSize({ width: 1280, height: 720 });
  });

  test("an admin sees the page read-only, and the API refuses them", async () => {
    await admin.goto(PAGE);
    await expect(admin.getByText("Only the owner can change these settings.")).toBeVisible({ timeout: 20000 });
    await expect(admin.getByRole("checkbox", { name: "Projects" })).toBeChecked();
    await expect(admin.getByRole("checkbox", { name: "Reports" })).not.toBeChecked();
    for (const box of await admin.getByRole("checkbox").all()) await expect(box).toBeDisabled();
    expect(await put(admin, adminContext, [])).toBe(403);

    await admin.goto(`${WEB}/dashboard`);
    await admin.getByRole("button", { name: /workspace menu/i }).click();
    await expect(admin.getByRole("menuitem", { name: "Settings" })).toBeVisible();
    await expect(admin.getByRole("menuitem", { name: "Customize menu" })).toHaveCount(0);
  });

  test("the API refuses Overview, Settings and unknown items", async () => {
    for (const key of ["overview", "settings", "billing"]) expect(await put(owner, ownerContext, [key])).toBe(400);
    expect(await put(owner, ownerContext, "reports")).toBe(400);
    expect(await (await owner.request.get(`${API}/sidebar-menu`)).json()).toEqual({ hidden: ["calendar", "reports"] });
  });

  test("a client can't read or change it", async ({ browser }) => {
    const { clientEmail, password } = await inviteAndAcceptClient(browser, owner, "side-menu-client");
    const { context, page } = await signIn(browser, clientEmail, password);
    expect((await page.request.get(`${API}/sidebar-menu`)).status()).toBe(403);
    expect(await put(page, context, [])).toBe(403);
    await context.close();
  });

  test("the owner brings everything back", async () => {
    await owner.goto(PAGE);
    await owner.getByRole("checkbox", { name: "Reports" }).check();
    await owner.getByRole("checkbox", { name: "Calendar" }).check();
    await bar(owner).getByRole("button", { name: "Save changes" }).click();
    await expect(owner.getByText("Changes saved")).toBeVisible();
    await owner.getByRole("link", { name: "Back to app" }).click();
    await expect(mainMenu(owner)).toHaveText(ALL);
  });
});
