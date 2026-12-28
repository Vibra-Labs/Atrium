import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createAdmin, createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001/api";
const SETTINGS = "http://localhost:3000/dashboard/settings";

function saveBar(page: Page): Locator {
  return page.getByRole("complementary", { name: "Unsaved changes" });
}

async function open(page: Page, path: string, title: string): Promise<void> {
  await page.goto(`${SETTINGS}/${path}`);
  await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
}

test.describe("Settings for admins", () => {
  test.describe.configure({ mode: "serial" });

  let ownerContext: BrowserContext;
  let owner: Page;
  let adminContext: BrowserContext;
  let admin: Page;

  test.beforeAll(async ({ browser }) => {
    ({ context: ownerContext, page: owner } = await createOwner(browser, "settings-admin"));
    const saved = await owner.request.put(`${API}/settings`, {
      headers: { "x-csrf-token": await getCsrfTokenFromContext(ownerContext) },
      data: {
        timezone: "Asia/Tokyo",
        maxFileSizeMb: 120,
        telemetryEnabled: false,
        emailProvider: "smtp",
        emailFrom: "studio@example.com",
      },
    });
    expect(saved.ok()).toBe(true);
    ({ context: adminContext, page: admin } = await createAdmin(browser, owner, "settings-admin"));
  });

  test.afterAll(async () => {
    await adminContext.close();
    await ownerContext.close();
  });

  test("the API lets only the owner change workspace settings", async () => {
    const res = await admin.request.put(`${API}/settings`, {
      headers: { "x-csrf-token": await getCsrfTokenFromContext(adminContext) },
      data: { maxFileSizeMb: 10 },
    });
    expect(res.status()).toBe(403);
  });

  test("Advanced shows its values, read-only", async () => {
    await open(admin, "advanced", "Advanced");
    await expect(admin.getByText("Only the owner can change these settings.")).toHaveCount(1);
    const size: Locator = admin.getByLabel("Maximum file size: 120 MB");
    await expect(size).toBeDisabled();
    await expect(size).toHaveValue("120");
    await expect(admin.getByRole("checkbox", { name: "Enable anonymous error reporting" })).toBeDisabled();
    await expect(saveBar(admin)).toHaveCount(0);
  });

  test("Email shows its values, read-only", async () => {
    await open(admin, "email", "Email");
    await expect(admin.getByText("Only the owner can change these settings.")).toHaveCount(1);
    await expect(admin.getByLabel("Email provider")).toHaveValue("smtp");
    await expect(admin.getByLabel("From email")).toHaveValue("studio@example.com");
    for (const label of ["Email provider", "From email", "SMTP host", "Security", "Port", "Username", "Password"]) {
      await expect(admin.getByLabel(label, { exact: true })).toBeDisabled();
    }
    await expect(admin.getByRole("button", { name: "Send test email" })).toBeDisabled();
    await expect(saveBar(admin)).toHaveCount(0);
  });

  test("Company and branding: the timezone and domain are the owner's, the rest an admin can save", async () => {
    await open(admin, "branding", "Company and branding");
    await expect(admin.getByLabel("Timezone")).toBeDisabled();
    await expect(admin.getByLabel("Timezone")).toHaveValue("Asia/Tokyo");
    await expect(admin.getByText("Only the owner can change the timezone.")).toBeVisible();
    await expect(admin.getByText("Only the owner can see and change the custom domain.")).toBeVisible();
    await expect(admin.getByRole("button", { name: "Connect domain" })).toHaveCount(0);
    await expect(saveBar(admin)).toHaveCount(0);

    await admin.getByLabel("Company name").fill("Renamed by admin");
    await admin.getByRole("button", { name: "Plum" }).click();
    await admin.getByLabel("Hide logo in the sidebar and portal header").check();
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText("Changes saved")).toBeVisible();
    await expect(saveBar(admin)).toHaveCount(0);

    const branding = await (await owner.request.get(`${API}/branding`)).json();
    expect(branding.primaryColor.toUpperCase()).toBe("#7A2E8E");
    expect(branding.hideLogo).toBe(true);
    expect((await (await owner.request.get(`${API}/organization/current`)).json()).name).toBe("Renamed by admin");
  });

  test("Client payments: an admin can change the currency, not the Stripe connection", async () => {
    const failures: string[] = [];
    admin.on("response", (res) => res.status() === 403 && failures.push(res.url()));
    await open(admin, "payments", "Client payments");
    await expect(admin.getByText("Online payments are off.")).toBeVisible();
    await expect(admin.getByText("Only the owner can connect Stripe or change how clients pay.")).toBeVisible();
    await expect(admin.getByLabel("Stripe secret key")).toHaveCount(0);

    await admin.getByLabel("Currency").selectOption("eur");
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect(admin.getByText("Changes saved")).toBeVisible();
    expect((await (await owner.request.get(`${API}/payments/currency`)).json()).currency).toBe("eur");
    expect(failures).toEqual([]);
  });

  test("Team shows the staff two-factor rule, read-only", async () => {
    await open(admin, "team", "Team");
    const rule: Locator = admin.getByRole("checkbox", { name: "Require two-factor for owners and admins" });
    await expect(rule).toBeDisabled();
    await expect(rule).not.toBeChecked();
    await expect(admin.getByText("Only the owner can change this.")).toBeVisible();
  });

  test("lists stay editable", async () => {
    await open(admin, "lists/labels", "Labels");
    await admin.getByPlaceholder("New label name").fill("Added by admin");
    await admin.getByRole("button", { name: "Add label" }).click();
    await expect(admin.getByText("Added by admin", { exact: true })).toBeVisible();
  });

  test("nothing changes for the owner", async () => {
    await open(owner, "advanced", "Advanced");
    await expect(owner.getByLabel("Maximum file size: 120 MB")).toBeEnabled();
    await expect(owner.getByText(/Only the owner/)).toHaveCount(0);

    await open(owner, "email", "Email");
    await expect(owner.getByLabel("Email provider")).toBeEnabled();
    await expect(owner.getByText(/Only the owner/)).toHaveCount(0);

    await open(owner, "payments", "Client payments");
    await expect(owner.getByLabel("Stripe secret key")).toBeEnabled();
    await expect(owner.getByText(/Only the owner/)).toHaveCount(0);

    await open(owner, "branding", "Company and branding");
    await expect(owner.getByLabel("Custom domain")).toBeEnabled();
    await expect(owner.getByText(/Only the owner/)).toHaveCount(0);
    await owner.getByLabel("Timezone").selectOption("Europe/Paris");
    await owner.getByRole("button", { name: "Save changes" }).click();
    await expect(owner.getByText("Changes saved")).toBeVisible();
    expect((await (await owner.request.get(`${API}/settings`)).json()).timezone).toBe("Europe/Paris");
  });
});
