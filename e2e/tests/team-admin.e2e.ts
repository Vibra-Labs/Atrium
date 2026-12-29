import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { createAdmin, createOwner, getCsrfTokenFromContext } from "./helpers";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";
const TEAM = `${WEB}/dashboard/settings/team`;

function pending(page: Page, email: string): Locator {
  return page.getByTestId("pending-invitation").filter({ hasText: email });
}

async function invite(page: Page, email: string, role: string, resend: boolean = false): Promise<number> {
  const res = await page.request.post(`${API}/auth/organization/invite-member`, {
    headers: { Origin: WEB },
    data: { email, role, resend },
  });
  return res.status();
}

test.describe("Team for admins", () => {
  test.describe.configure({ mode: "serial" });

  const stamp: number = Date.now();
  const invitedAdmin: string = `team-admin-invited-${stamp}@test.local`;
  const invitedOwner: string = `team-owner-invited-${stamp}@test.local`;
  let ownerContext: BrowserContext;
  let owner: Page;
  let adminContext: BrowserContext;
  let admin: Page;

  test.beforeAll(async ({ browser }) => {
    ({ context: ownerContext, page: owner } = await createOwner(browser, "team-admin"));
    ({ context: adminContext, page: admin } = await createAdmin(browser, owner, "team-admin"));
    expect(await invite(owner, invitedOwner, "owner")).toBe(200);
  });

  test.afterAll(async () => {
    await adminContext?.close();
    await ownerContext?.close();
  });

  test("an admin invites another admin", async () => {
    await admin.goto(TEAM);
    await expect(admin.getByLabel("Role", { exact: true }).locator("option")).toHaveText(["Admin"]);
    await admin.getByLabel("Team member email").fill(invitedAdmin);
    await admin.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(admin.getByText("Invitation sent")).toBeVisible();
    await expect(admin.getByLabel("Invitation link")).toHaveValue(/\/accept-invite\?id=/);
    await expect(pending(admin, invitedAdmin)).toBeVisible();

    const invitations: { email: string; role: string }[] = await (
      await owner.request.get(`${API}/clients/invitations`)
    ).json();
    expect(invitations.find((inv) => inv.email === invitedAdmin)?.role).toBe("admin");
  });

  test("an admin can resend that invitation and copy its link", async () => {
    await adminContext.grantPermissions(["clipboard-read", "clipboard-write"]);
    await admin.goto(TEAM);
    const row: Locator = pending(admin, invitedAdmin);
    await row.getByRole("button", { name: "Resend" }).click();
    await expect(admin.getByText(`Invitation resent to ${invitedAdmin}`)).toBeVisible();
    await row.getByRole("button", { name: "Copy link" }).click();
    await expect(row.getByRole("button", { name: "Copied!" })).toBeVisible();
  });

  test("an owner's invitation is the owner's to resend", async () => {
    await admin.goto(TEAM);
    const row: Locator = pending(admin, invitedOwner);
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "Copy link" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Resend" })).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    expect(await invite(admin, invitedOwner, "owner", true)).toBe(403);
    expect(await invite(admin, `another-owner-${stamp}@test.local`, "owner")).toBe(403);
  });

  test("an admin can't change roles, rates or the two-factor rule", async () => {
    await admin.goto(TEAM);
    await expect(admin.getByText("Only the owner can invite another owner, change roles or set hourly rates.")).toBeVisible();
    await expect(admin.getByTestId("team-member-row")).toHaveCount(2);
    await expect(admin.getByLabel(/^Role of /)).toHaveCount(0);
    await expect(admin.getByLabel(/^Hourly rate for /)).toHaveCount(0);
    await expect(admin.getByRole("checkbox", { name: "Require two-factor for owners and admins" })).toBeDisabled();

    const members: { data: { id: string }[] } = await (await admin.request.get(`${API}/clients?role=staff`)).json();
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(adminContext) };
    const id: string = members.data[0].id;
    expect((await admin.request.put(`${API}/clients/${id}/role`, { headers, data: { role: "admin" } })).status()).toBe(403);
    expect((await admin.request.put(`${API}/clients/${id}/rate`, { headers, data: { hourlyRateCents: 100 } })).status()).toBe(403);
    expect((await admin.request.put(`${API}/two-factor/requirement`, { headers, data: { required: true } })).status()).toBe(403);
  });

  test("nothing changes for the owner", async () => {
    await owner.goto(TEAM);
    await expect(owner.getByLabel("Role", { exact: true }).locator("option")).toHaveText(["Admin", "Owner"]);
    await expect(owner.getByText(/Only the owner can invite/)).toHaveCount(0);
    for (const email of [invitedAdmin, invitedOwner]) {
      await expect(pending(owner, email).getByRole("button", { name: "Resend" })).toBeVisible();
      await expect(pending(owner, email).getByRole("button", { name: "Copy link" })).toBeVisible();
    }
    await expect(owner.getByLabel(/^Role of /)).toHaveCount(1);
    await expect(owner.getByRole("button", { name: /^Remove / })).toHaveCount(1);
  });

  test("canceling an invitation removes it and stops its link working", async ({ browser }) => {
    const invitations: { email: string; inviteLink: string }[] = await (
      await owner.request.get(`${API}/clients/invitations`)
    ).json();
    const link: string = invitations.find((inv) => inv.email === invitedAdmin)!.inviteLink;

    await owner.goto(TEAM);
    await pending(owner, invitedAdmin).getByRole("button", { name: "Cancel" }).click();
    await owner.getByRole("button", { name: "Keep it" }).click();
    await expect(pending(owner, invitedAdmin)).toBeVisible();

    await pending(owner, invitedAdmin).getByRole("button", { name: "Cancel" }).click();
    await owner.getByRole("button", { name: "Cancel invitation" }).click();
    await expect(owner.getByText(`Invitation for ${invitedAdmin} canceled`)).toBeVisible();
    await expect(pending(owner, invitedAdmin)).toHaveCount(0);
    await expect(pending(owner, invitedOwner)).toBeVisible();

    const visitor: BrowserContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page: Page = await visitor.newPage();
    await page.goto(link);
    await expect(page.getByText(/expired|no longer|already used/i).first()).toBeVisible();
    await visitor.close();
  });
});
