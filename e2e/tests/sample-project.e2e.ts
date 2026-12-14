import { test, expect } from "@playwright/test";
import { createOwner } from "./helpers";

const API_URL = "http://localhost:3001";
const WEB_URL = "http://localhost:3000";

// A workspace created at signup starts with one example project, so an owner can see
// what a client sees before setting anything up.

test.describe("sample project", () => {
  test("a new workspace has a labelled sample that is free and can be deleted", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "sample-owner");
    const invoiceNumbers = async (): Promise<string[]> => {
      const res = await page.request.get(`${API_URL}/api/invoices`);
      expect(res.ok()).toBe(true);
      const body: { invoiceNumber: string }[] | { data: { invoiceNumber: string }[] } = await res.json();
      const list: { invoiceNumber: string }[] = Array.isArray(body) ? body : body.data;
      return list.map((i) => i.invoiceNumber);
    };

    await page.goto(`${WEB_URL}/dashboard/projects`);
    const row = page.getByRole("link", { name: /Website Redesign \(Sample\)/ });
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByTestId("sample-tag")).toBeVisible();

    // The sample does not use one of the plan's project slots.
    const sub = await page.request.get(`${API_URL}/api/billing/subscription`);
    expect(sub.ok()).toBe(true);
    expect((await sub.json()).usage.projects).toBe(0);

    await row.click();
    await expect(page.getByTestId("sample-banner")).toBeVisible();
    await expect(page.getByRole("button", { name: "View as client" })).toBeVisible();

    // Realistic content is there: tasks and a draft invoice.
    const projectId: string = page.url().split("/").pop() ?? "";
    const tasks = await page.request.get(`${API_URL}/api/tasks/project/${projectId}`);
    expect(tasks.ok()).toBe(true);
    const taskBody: unknown[] | { data: unknown[] } = await tasks.json();
    expect((Array.isArray(taskBody) ? taskBody : taskBody.data).length).toBeGreaterThan(0);
    expect(await invoiceNumbers()).toContain("INV-0000");

    // Its draft invoice and dates stay out of the workspace stats and calendar.
    const stats = await page.request.get(`${API_URL}/api/invoices/stats`);
    expect(stats.ok()).toBe(true);
    expect((await stats.json()).totalInvoices).toBe(0);
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const calendar = await page.request.get(`${API_URL}/api/calendar?from=${day(-10)}&to=${day(30)}`);
    expect(calendar.ok()).toBe(true);
    const events: { projectId: string | null }[] = await calendar.json();
    expect(events.filter((e) => e.projectId === projectId)).toHaveLength(0);

    // The sample can't be shared with real clients: no picker, and the API refuses.
    await expect(page.getByTestId("sample-clients-note")).toBeAttached();
    const share = await page.request.put(`${API_URL}/api/projects/${projectId}`, {
      data: { clientUserIds: [projectId] },
      headers: { "x-csrf-token": (await context.cookies()).find((c) => c.name === "csrf-token")?.value ?? "" },
    });
    expect(share.status()).toBe(400);
    expect(await share.text()).toContain("sample project");

    await page.getByRole("button", { name: "Delete sample" }).click();
    await page.getByRole("button", { name: "Delete sample" }).last().click();
    await expect(page).toHaveURL(/\/dashboard\/projects$/, { timeout: 15000 });
    await expect(page.getByRole("link", { name: /Website Redesign \(Sample\)/ })).toHaveCount(0);

    // Its draft invoice went with it.
    expect(await invoiceNumbers()).not.toContain("INV-0000");

    await context.close();
  });
});
