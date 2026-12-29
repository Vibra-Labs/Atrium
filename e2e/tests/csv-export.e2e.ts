import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createAdmin, createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

test.describe("CSV Export", () => {
  test("projects export button exists", async ({ page }) => {
    await page.goto("/dashboard/projects");
    await expect(page.getByRole("heading", { name: /projects/i })).toBeVisible();
    await expect(page.getByTitle("Export CSV")).toBeVisible();
  });

  // Contacts export replaces the old People export: clients are contacts with portal access.
  test("contacts export button exists", async ({ page }) => {
    await page.goto("/dashboard/contacts");
    await expect(page.getByRole("heading", { name: /contacts/i })).toBeVisible();
    await expect(page.getByTitle("Export CSV")).toBeVisible();
  });

  test("projects CSV download returns valid CSV", async ({ page }) => {
    await page.goto("/dashboard/projects");
    await expect(page.getByRole("heading", { name: /projects/i })).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page.getByTitle("Export CSV").click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toContain(".csv");

    const path = await download.path();
    if (path) {
      const fs = await import("fs");
      const content = fs.readFileSync(path, "utf-8");
      expect(content).toContain("Name,Status,Description");
    }
  });

  test("contacts CSV download includes portal access", async ({ page }) => {
    await page.goto("/dashboard/contacts");
    await expect(page.getByRole("heading", { name: /contacts/i })).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page.getByTitle("Export CSV").click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toContain(".csv");

    const path = await download.path();
    if (path) {
      const fs = await import("fs");
      const content = fs.readFileSync(path, "utf-8");
      expect(content).toContain("Name,First name,Last name,Email");
      expect(content.split("\n")[0]).toContain("Portal access");
    }
  });
});

test("the old People export endpoint is gone", async ({ request }) => {
  const res = await request.get("http://localhost:3001/api/clients/export");
  expect(res.ok()).toBe(false);
});

test.describe("Exports are for owners only", () => {
  test.describe.configure({ mode: "serial" });

  let ownerContext: BrowserContext;
  let owner: Page;
  let adminContext: BrowserContext;
  let admin: Page;
  let projectId: string;

  test.beforeAll(async ({ browser }) => {
    ({ context: ownerContext, page: owner } = await createOwner(browser, "export-owner"));
    const headers = { "x-csrf-token": await getCsrfTokenFromContext(ownerContext) };
    const project = await owner.request.post(`${API}/projects`, { headers, data: { name: "Export project" } });
    expect(project.ok()).toBe(true);
    projectId = (await project.json()).id;
    const task = await owner.request.post(`${API}/tasks?projectId=${projectId}`, { headers, data: { title: "Export task" } });
    expect(task.ok()).toBe(true);
    const invoice = await owner.request.post(`${API}/invoices`, {
      headers,
      data: { projectId, lineItems: [{ description: "Work", quantity: 1, unitPrice: 10000 }] },
    });
    expect(invoice.ok()).toBe(true);
    ({ context: adminContext, page: admin } = await createAdmin(browser, owner, "export-admin"));
  });

  test.afterAll(async () => {
    await adminContext.close();
    await ownerContext.close();
  });

  test("the API gives every export to the owner and refuses an admin", async () => {
    for (const path of [
      "contacts/export",
      "invoices/export",
      "projects/export",
      "reports/invoices/export",
      `tasks/project/${projectId}/export`,
      "time-entries/report/export",
    ]) {
      expect((await owner.request.get(`${API}/${path}`)).status(), `owner ${path}`).toBe(200);
      expect((await admin.request.get(`${API}/${path}`)).status(), `admin ${path}`).toBe(403);
    }
  });

  test("only the owner sees the Export buttons", async () => {
    const views: { path: string; ready: (page: Page) => Locator; button: (page: Page) => Locator }[] = [
      ...[
        { path: "projects", heading: "Projects" },
        { path: "contacts", heading: "Contacts" },
        { path: "reports/time", heading: "Time report" },
        { path: "reports/invoices", heading: "Unpaid invoices" },
      ].map(({ path, heading }) => ({
        path,
        ready: (page: Page): Locator => page.getByRole("heading", { level: 1, name: heading, exact: true }),
        button: (page: Page): Locator => page.getByRole("button", { name: /^export( csv)?$/i }),
      })),
      {
        path: `projects/${projectId}?tab=updates`,
        ready: (page) => page.getByText("Export task").first(),
        button: (page) => page.getByTitle("Export tasks as CSV"),
      },
      {
        path: `projects/${projectId}?tab=invoices`,
        ready: (page) => page.getByText(/INV-/).first(),
        button: (page) => page.getByTitle("Export invoices as CSV"),
      },
    ];
    for (const { path, ready, button } of views) {
      await owner.goto(`${WEB}/dashboard/${path}`);
      await expect(button(owner), `owner ${path}`).toBeVisible();
      await admin.goto(`${WEB}/dashboard/${path}`);
      await expect(ready(admin), `admin ${path}`).toBeVisible();
      await expect(button(admin), `admin ${path}`).toHaveCount(0);
    }
  });
});
