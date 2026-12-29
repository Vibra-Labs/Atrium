import { test, expect } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

test.describe("Getting started checklist", () => {
  test.setTimeout(90000);

  test("a new workspace sees the checklist, items tick off as they're done, and it can be dismissed", async ({
    browser,
  }) => {
    const { context, page } = await createOwner(browser, "getting-started");
    await page.goto(`${WEB}/dashboard`);
    const card = page.getByTestId("getting-started");
    await expect(card).toBeVisible({ timeout: 15000 });
    await expect(card).toContainText("0 of 4 done");
    await expect(page.getByTestId("checklist-project")).toHaveAttribute("data-done", "false");
    await expect(page.getByTestId("checklist-client")).toHaveAttribute("data-done", "false");

    const headers = { "x-csrf-token": await getCsrfTokenFromContext(context) };
    const project = await page.request.post(`${API}/projects`, { data: { name: "First real project" }, headers });
    expect(project.ok(), await project.text()).toBe(true);
    const invite = await page.request.post(`${API}/auth/organization/invite-member`, {
      data: { email: `gs-client-${Date.now()}@test.local`, role: "member" },
      headers: { ...headers, Origin: WEB },
    });
    expect(invite.ok(), await invite.text()).toBe(true);

    await page.reload();
    await expect(card).toContainText("2 of 4 done", { timeout: 15000 });
    await expect(page.getByTestId("checklist-project")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("checklist-client")).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("checklist-shared")).toHaveAttribute("data-done", "false");

    const saved = page.waitForResponse((r) => r.url().includes("/api/dashboard-layout") && r.request().method() === "PUT");
    await card.getByRole("button", { name: "Dismiss getting started" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(card).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("heading", { name: "Recent projects" })).toBeVisible({ timeout: 15000 });
    await expect(card).toHaveCount(0);

    // Customize brings it back.
    await page.getByRole("button", { name: "Customize" }).click();
    await page.getByRole("group", { name: "Dashboard cards" }).getByRole("checkbox", { name: "Getting started" }).check();
    await expect(card).toBeVisible();
    await context.close();
  });

  test("the crash-report question waits until the checklist is dismissed", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "getting-started-telemetry");
    await page.goto(`${WEB}/dashboard`);
    const card = page.getByTestId("getting-started");
    await expect(card).toBeVisible({ timeout: 15000 });
    const banner = page.getByText("Help improve Atrium");
    await expect(banner).toHaveCount(0);

    const saved = page.waitForResponse((r) => r.url().includes("/api/dashboard-layout") && r.request().method() === "PUT");
    await card.getByRole("button", { name: "Dismiss getting started" }).click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    // Hosted builds (SENTRY_ENABLED=true) never ask; everywhere else it now appears.
    if (process.env.SENTRY_ENABLED !== "true") await expect(banner).toBeVisible({ timeout: 15000 });
    await context.close();
  });

  test("a finished checklist hides itself, so hiding every other card shows the way back", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "getting-started-done");
    const headers = { "x-csrf-token": await getCsrfTokenFromContext(context) };
    const project = await page.request.post(`${API}/projects`, { data: { name: "Done project" }, headers });
    expect(project.ok(), await project.text()).toBe(true);
    const projectId: string = (await project.json()).id;
    const steps = [
      page.request.post(`${API}/auth/organization/invite-member`, {
        data: { email: `gs-done-${Date.now()}@test.local`, role: "member" },
        headers: { ...headers, Origin: WEB },
      }),
      page.request.post(`${API}/updates?projectId=${projectId}`, { data: { content: "Kickoff done" }, headers }),
      page.request.put(`${API}/branding`, { data: { primaryColor: "#ff5500" }, headers }),
      page.request.put(`${API}/dashboard-layout`, {
        data: { hidden: ["stats", "attention", "unpaidInvoices", "weeklyUpdates", "recentProjects", "activity", "pipeline", "thisWeek"] },
        headers,
      }),
    ];
    for (const res of await Promise.all(steps)) expect(res.ok(), await res.text()).toBe(true);

    await page.goto(`${WEB}/dashboard`);
    await expect(page.getByText("Every card is hidden. Use Customize to bring some back.")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("getting-started")).toHaveCount(0);
    await context.close();
  });

  test("the email's link lands on Contacts and drops its tracking tag", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "getting-started-email");
    await page.goto(`${WEB}/dashboard/contacts?from=invite_nudge_email`);
    await expect(page.getByRole("button", { name: "Add contact" })).toBeVisible({ timeout: 15000 });
    await expect(page).not.toHaveURL(/from=/);
    await context.close();
  });

  test("the create-project step opens the new project dialog", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "getting-started-cta");
    await page.goto(`${WEB}/dashboard`);
    await page.getByTestId("checklist-project").getByRole("button", { name: "New project" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await context.close();
  });
});
