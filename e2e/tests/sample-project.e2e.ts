import { test, expect } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext, inviteAndAcceptClient } from "./helpers";

const API_URL = "http://localhost:3001";
const WEB_URL = "http://localhost:3000";

// A workspace created at signup starts with one example project, so an owner can see
// what a client sees before setting anything up.

test.describe("sample project", () => {
  test.setTimeout(120000);

  test("a new workspace has a labelled sample that is free and can be deleted", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "sample-owner");
    type InvoiceRow = { id: string; invoiceNumber: string };
    const invoices = async (): Promise<InvoiceRow[]> => {
      const res = await page.request.get(`${API_URL}/api/invoices`);
      expect(res.ok()).toBe(true);
      const body: InvoiceRow[] | { data: InvoiceRow[] } = await res.json();
      return Array.isArray(body) ? body : body.data;
    };
    const invoiceNumbers = async (): Promise<string[]> => (await invoices()).map((i) => i.invoiceNumber);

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

    // View as client (the owner previewing as themselves) shows the sample's draft invoice.
    const session: { user: { id: string } } = await (await page.request.get(`${API_URL}/api/auth/get-session`)).json();
    const preview = await page.request.get(`${API_URL}/api/invoices/mine?projectId=${projectId}`, {
      headers: { "x-preview-as": session.user.id },
    });
    expect(preview.ok()).toBe(true);
    const previewBody: { data: { invoiceNumber: string }[] } = await preview.json();
    expect(previewBody.data.map((i) => i.invoiceNumber)).toContain("INV-0000");

    // Nobody can receive it, so it can't be sent (and never counts as revenue).
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(context) };
    const sampleInvoice: InvoiceRow | undefined = (await invoices()).find((i) => i.invoiceNumber === "INV-0000");
    expect(sampleInvoice).toBeTruthy();
    const send = await page.request.put(`${API_URL}/api/invoices/${sampleInvoice?.id}`, {
      data: { status: "sent" },
      headers,
    });
    expect(send.status()).toBe(400);
    expect(await send.text()).toContain("sample project");

    // The sample can't be shared with a real client: no picker, and the API refuses.
    await expect(page.getByTestId("sample-clients-note")).toBeAttached();
    const { clientEmail } = await inviteAndAcceptClient(browser, page, "sample-client");
    const clients: { data?: { userId: string; user: { email: string } }[] } = await (
      await page.request.get(`${API_URL}/api/clients?limit=100`)
    ).json();
    const clientUserId: string | undefined = clients.data?.find((m) => m.user.email === clientEmail)?.userId;
    expect(clientUserId).toBeTruthy();
    const share = await page.request.put(`${API_URL}/api/projects/${projectId}`, {
      data: { clientUserIds: [clientUserId] },
      headers,
    });
    expect(share.status()).toBe(400);
    expect(await share.text()).toContain("sample project");

    // A copy of the sample is a real project: it counts toward the plan.
    const copy = await page.request.post(`${API_URL}/api/projects/${projectId}/duplicate`, {
      data: { name: "My first project", includeTasks: false },
      headers,
    });
    expect(copy.ok()).toBe(true);
    const copyBody: { isSample: boolean; description: string | null } = await copy.json();
    expect(copyBody.isSample).toBe(false);
    expect(copyBody.description).toBeNull();
    expect((await (await page.request.get(`${API_URL}/api/billing/subscription`)).json()).usage.projects).toBe(1);

    await page.goto(`${WEB_URL}/dashboard/projects/${projectId}`);

    await page.getByRole("button", { name: "Delete sample" }).click();
    await page.getByRole("button", { name: "Delete sample" }).last().click();
    await expect(page).toHaveURL(/\/dashboard\/projects$/, { timeout: 15000 });
    await expect(page.getByRole("link", { name: /Website Redesign \(Sample\)/ })).toHaveCount(0);

    // Its draft invoice went with it.
    expect(await invoiceNumbers()).not.toContain("INV-0000");

    await context.close();
  });
});
