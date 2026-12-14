import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext, inviteAndAcceptClient } from "./helpers";

const API_URL = "http://localhost:3001";
const WEB_URL = "http://localhost:3000";

// A workspace created at signup starts with one example project, so an owner can see
// what a client sees before setting anything up. It is a normal project: it counts toward
// the plan, and using it for real (a client, a sent invoice) drops its sample label.

type InvoiceRow = { id: string; invoiceNumber: string };

interface SampleWorkspace {
  context: BrowserContext;
  page: Page;
  projectId: string;
  headers: Record<string, string>;
  invoices: () => Promise<InvoiceRow[]>;
  isSample: () => Promise<boolean>;
}

async function openSample(browser: Browser, name: string): Promise<SampleWorkspace> {
  const { context, page } = await createOwner(browser, name);
  await page.goto(`${WEB_URL}/dashboard/projects`);
  const row = page.getByRole("link", { name: /Website Redesign/ });
  await expect(row).toBeVisible({ timeout: 15000 });
  await expect(row.getByTestId("sample-tag")).toBeVisible();
  await row.click();
  await expect(page.getByTestId("sample-banner")).toBeVisible();
  const projectId: string = page.url().split("/").pop() ?? "";

  const invoices = async (): Promise<InvoiceRow[]> => {
    const res = await page.request.get(`${API_URL}/api/invoices`);
    expect(res.ok()).toBe(true);
    const body: InvoiceRow[] | { data: InvoiceRow[] } = await res.json();
    return Array.isArray(body) ? body : body.data;
  };
  const isSample = async (): Promise<boolean> => {
    const res = await page.request.get(`${API_URL}/api/projects/${projectId}`);
    expect(res.ok()).toBe(true);
    return ((await res.json()) as { isSample: boolean }).isSample;
  };
  const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(context) };
  return { context, page, projectId, headers, invoices, isSample };
}

test.describe("sample project", () => {
  test.setTimeout(120000);

  test("a new workspace has a labelled sample that counts toward the plan and can be deleted", async ({ browser }) => {
    const { context, page, projectId, headers, invoices } = await openSample(browser, "sample-owner");

    // It uses one of the plan's project slots, like any project.
    const usage = async (): Promise<number> =>
      (await (await page.request.get(`${API_URL}/api/billing/subscription`)).json()).usage.projects;
    expect(await usage()).toBe(1);
    await expect(page.getByRole("button", { name: "View as client" })).toBeVisible();

    // Realistic content is there: tasks and a draft invoice.
    const tasks = await page.request.get(`${API_URL}/api/tasks/project/${projectId}`);
    expect(tasks.ok()).toBe(true);
    const taskBody: unknown[] | { data: unknown[] } = await tasks.json();
    expect((Array.isArray(taskBody) ? taskBody : taskBody.data).length).toBeGreaterThan(0);
    expect((await invoices()).map((i) => i.invoiceNumber)).toContain("INV-0000");

    // A copy is a normal project, not another sample.
    const copy = await page.request.post(`${API_URL}/api/projects/${projectId}/duplicate`, {
      data: { name: "My first project", includeTasks: false },
      headers,
    });
    expect(copy.ok()).toBe(true);
    expect(((await copy.json()) as { isSample: boolean }).isSample).toBe(false);
    expect(await usage()).toBe(2);

    await page.getByRole("button", { name: "Delete sample" }).click();
    await page.getByRole("button", { name: "Delete sample" }).last().click();
    await expect(page).toHaveURL(/\/dashboard\/projects$/, { timeout: 15000 });
    await expect(page.getByTestId("sample-tag")).toHaveCount(0);
    expect(await usage()).toBe(1);

    // Its draft invoice went with it.
    expect((await invoices()).map((i) => i.invoiceNumber)).not.toContain("INV-0000");

    await context.close();
  });

  test("sending the sample's invoice makes it a real project", async ({ browser }) => {
    const { context, headers, invoices, isSample, page } = await openSample(browser, "sample-send");
    const invoice: InvoiceRow | undefined = (await invoices()).find((i) => i.invoiceNumber === "INV-0000");
    expect(invoice).toBeTruthy();

    const send = await page.request.put(`${API_URL}/api/invoices/${invoice?.id}`, {
      data: { status: "sent" },
      headers,
    });
    expect(send.ok()).toBe(true);
    expect(await isSample()).toBe(false);

    await context.close();
  });

  test("adding a client to the sample makes it a real project", async ({ browser }) => {
    const { context, page, projectId, headers, isSample } = await openSample(browser, "sample-share");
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
    expect(share.ok()).toBe(true);
    expect(await isSample()).toBe(false);

    await page.goto(`${WEB_URL}/dashboard/projects/${projectId}`);
    await expect(page.getByRole("heading", { name: "Website Redesign" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("sample-banner")).toHaveCount(0);

    await context.close();
  });
});
