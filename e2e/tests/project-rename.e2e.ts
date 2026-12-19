import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createOwner, createPortalClientProject, getCsrfTokenFromContext, markEmailVerified } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

// Each test runs in a fresh workspace, so renaming and archiving never touch
// the shared account's projects or its plan's project cap.
async function ownerWithProject(browser: Browser, prefix: string): Promise<{
  context: BrowserContext;
  page: Page;
  headers: Record<string, string>;
  url: string;
  projectId: string;
}> {
  const { context, page } = await createOwner(browser, prefix);
  const headers = { "x-csrf-token": await getCsrfTokenFromContext(context) };
  const created = await page.request.post(`${API}/projects`, {
    headers,
    data: { name: "Original", description: "Keep this" },
  });
  expect(created.ok()).toBe(true);
  const project: { id: string } = await created.json();
  await page.goto(`${WEB}/dashboard/projects/${project.id}`);
  await expect(page.getByRole("heading", { level: 1, name: "Original", exact: true })).toBeVisible();
  return { context, page, headers, url: `${API}/projects/${project.id}`, projectId: project.id };
}

test.describe("Project rename", () => {
  test("owner renames a project; only the trimmed name is sent and it survives reload", async ({ browser }) => {
    const { context, page, url, projectId } = await ownerWithProject(browser, "rename-owner");
    await page.getByRole("button", { name: "Rename project", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Project name", exact: true });
    await input.fill("  New name  ");
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === url && r.request().method() === "PUT"),
      input.press("Enter"),
    ]);
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ name: "New name" });
    await expect(page.getByRole("heading", { level: 1, name: "New name" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("New name");
    const saved = await (await page.request.get(url)).json();
    expect(saved).toMatchObject({ id: projectId, name: "New name", description: "Keep this" });
    await context.close();
  });

  test("blank, unchanged and cancelled edits never send a PUT", async ({ browser }) => {
    const { context, page, url } = await ownerWithProject(browser, "rename-noop");
    await page.setViewportSize({ width: 390, height: 844 });
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url() === url) writes.push(r.url());
    });
    const rename = page.getByRole("button", { name: "Rename project", exact: true });
    const input = page.getByRole("textbox", { name: "Project name", exact: true });
    const form = page.getByRole("form", { name: "Rename project" });

    await rename.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Original");
    await expect(input).toHaveAttribute("maxlength", "255");
    await input.fill("   ");
    await expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(form.getByRole("alert")).toBeVisible();
    await input.press("Escape");
    await expect(rename).toBeFocused();

    await rename.click();
    await input.fill("Discard me");
    await form.getByRole("button", { name: "Cancel" }).click();

    await rename.click();
    await input.fill(" Original ");
    await input.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Original", exact: true })).toBeVisible();
    expect(writes).toEqual([]);
    await context.close();
  });

  test("archiving mid-edit keeps the draft and shows the error; archived projects have no rename", async ({ browser }) => {
    const { context, page, headers, url } = await ownerWithProject(browser, "rename-archive");
    const input = page.getByRole("textbox", { name: "Project name", exact: true });
    const form = page.getByRole("form", { name: "Rename project" });
    await page.getByRole("button", { name: "Rename project", exact: true }).click();
    await input.fill("Stale edit");

    const archived = await page.request.post(`${url}/archive`, { headers });
    expect(archived.ok()).toBe(true);
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form.getByRole("alert")).toContainText(/archived/i);
    await expect(input).toHaveValue("Stale edit");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Original", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Rename project", exact: true })).toHaveCount(0);
    await context.close();
  });

  test("an admin can rename", async ({ browser }) => {
    const { context, page, url, projectId } = await ownerWithProject(browser, "rename-admin");
    const email = `rename-admin-${randomUUID()}@test.local`;
    const origin = { Origin: WEB };
    const invite = await page.request.post(`${API}/auth/organization/invite-member`, {
      headers: origin,
      data: { email, role: "admin" },
    });
    expect(invite.ok()).toBe(true);
    const invitationId: string = (await invite.json()).id;

    const adminContext = await browser.newContext({ storageState: undefined });
    const admin = await adminContext.newPage();
    const signup = await admin.request.post(`${API}/auth/sign-up/email`, {
      headers: origin,
      data: { name: "Rename Admin", email, password: "Admin123!" },
    });
    expect(signup.ok()).toBe(true);
    // Joining a workspace needs a confirmed address.
    await markEmailVerified(email);
    const accept = await admin.request.post(`${API}/auth/organization/accept-invitation`, {
      headers: origin,
      data: { invitationId },
    });
    expect(accept.ok()).toBe(true);

    await admin.goto(`${WEB}/dashboard/projects/${projectId}`);
    await admin.getByRole("button", { name: "Rename project", exact: true }).click();
    await admin.getByRole("textbox", { name: "Project name", exact: true }).fill("Admin edit");
    await admin.getByRole("form", { name: "Rename project" }).getByRole("button", { name: "Save" }).click();
    await expect(admin.getByRole("heading", { level: 1, name: "Admin edit" })).toBeVisible();
    expect((await (await page.request.get(url)).json()).name).toBe("Admin edit");

    await adminContext.close();
    await context.close();
  });

  test("a portal client gets no rename control and the API refuses the PUT", async ({ browser }) => {
    const setup = await createPortalClientProject(browser, "rename-client", "Client Project");
    try {
      await setup.client.goto(`${WEB}/dashboard/projects/${setup.projectId}`);
      await expect(setup.client).toHaveURL(/\/portal/);
      await expect(setup.client.getByRole("button", { name: "Rename project", exact: true })).toHaveCount(0);

      const clientHeaders = { "x-csrf-token": await getCsrfTokenFromContext(setup.client.context()) };
      const denied = await setup.client.request.put(`${API}/projects/${setup.projectId}`, {
        headers: clientHeaders,
        data: { name: "Client edit" },
      });
      expect(denied.status()).toBe(403);

      const project = await (await setup.owner.request.get(`${API}/projects/${setup.projectId}`)).json();
      expect(project.name).toBe("Client Project");
    } finally {
      await setup.close();
    }
  });
});
