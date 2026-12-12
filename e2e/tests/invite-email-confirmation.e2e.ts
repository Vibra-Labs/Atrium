import { randomBytes, randomUUID } from "crypto";
import { test, expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import {
  createOwner,
  emailVerificationLink,
  enableWorkspaceEmail,
  getCsrfTokenFromContext,
  withDb,
} from "./helpers";

const API_URL = "http://localhost:3001";
const WEB_URL = "http://localhost:3000";

/**
 * Holding an invite link is not proof of owning the invited inbox. When the
 * inviting workspace can send email, an account must confirm its address
 * before it joins, and a magic-link sign-in strips a password someone else set.
 * A confirmation link opened in a browser without that account's session
 * strips every earlier sign-in method, invite or not, and the landing page
 * says so once; opened in the browser that signed up, everything is kept.
 */

const CREDENTIALS_RESET_NOTICE = /sign-in methods set up before confirmation were removed/i;

interface EmailWorkspace {
  ownerContext: BrowserContext;
  owner: Page;
}

/** A fresh workspace with an email provider (an SMTP port nothing listens on: sends fail, but count as set up). */
async function workspaceWithEmail(browser: Browser, prefix: string): Promise<EmailWorkspace> {
  const { context, page } = await createOwner(browser, prefix);
  await enableWorkspaceEmail(page.request, await getCsrfTokenFromContext(context));
  return { ownerContext: context, owner: page };
}

async function inviteClient(owner: Page, email: string): Promise<string> {
  const res = await owner.request.post(`${API_URL}/api/auth/organization/invite-member`, {
    data: { email, role: "member" },
    headers: { Origin: WEB_URL },
  });
  if (!res.ok()) throw new Error(`Invite failed (${res.status()}): ${await res.text()}`);
  const body: { id?: string } = await res.json();
  if (!body.id) throw new Error(`No invitation id in ${JSON.stringify(body)}`);
  return body.id;
}

/** Signs up on the invite page with a password, as anyone holding the link could. */
async function signUpWithPassword(page: Page, invitationId: string, email: string, password: string): Promise<void> {
  await page.goto(`${WEB_URL}/accept-invite?id=${invitationId}`);
  await page.getByRole("button", { name: /use a password instead/i }).click();
  await page.locator("#name").fill("Invitee");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /create account & join/i }).click();
}

async function userIdFor(email: string): Promise<string> {
  const user = await withDb((prisma) => prisma.user.findUnique({ where: { email }, select: { id: true } }));
  if (!user) throw new Error(`No user ${email}`);
  return user.id;
}

async function memberCount(invitationId: string, email: string): Promise<number> {
  return withDb(async (prisma) => {
    const invitation = await prisma.invitation.findUnique({ where: { id: invitationId }, select: { organizationId: true } });
    if (!invitation) throw new Error(`No invitation ${invitationId}`);
    return prisma.member.count({ where: { organizationId: invitation.organizationId, user: { email } } });
  });
}

/** A magic-link token stored the way Better Auth 1.7 stores one ("magic-link:<token>", plain). */
async function issueMagicLinkToken(email: string): Promise<string> {
  const token: string = `e2e${randomBytes(16).toString("hex")}`;
  await withDb((prisma) =>
    prisma.verification.create({
      data: {
        id: randomUUID(),
        identifier: `magic-link:${token}`,
        value: JSON.stringify({ type: "magic-link", email: email.toLowerCase() }),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    }),
  );
  return token;
}

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`;
}

test.describe("Invites need a confirmed email when the workspace can send one", () => {
  test("a password sign-up from the invite link must confirm its email before joining", async ({ browser }) => {
    const { ownerContext, owner } = await workspaceWithEmail(browser, "iec-refuse");
    const clientEmail: string = uniqueEmail("iec-refuse-client");
    const invitationId: string = await inviteClient(owner, clientEmail);
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();

    try {
      await signUpWithPassword(page, invitationId, clientEmail, "Invitee123!");
      await expect(page.getByRole("heading", { name: /check your inbox/i })).toBeVisible({ timeout: 20000 });
      await expect(page.getByText(clientEmail)).toBeVisible();
      await expect(page).toHaveURL(/\/accept-invite/);

      // The API refuses the accept outright, with a code the page can act on.
      const accept = await page.request.post(`${API_URL}/api/auth/organization/accept-invitation`, {
        data: { invitationId },
        headers: { Origin: WEB_URL },
      });
      expect(accept.status()).toBe(403);
      expect((await accept.json()).code).toBe("EMAIL_NOT_VERIFIED");
      expect(await memberCount(invitationId, clientEmail)).toBe(0);

      // Reopening the invite while still unconfirmed shows the same state rather than an error.
      await page.reload();
      await expect(page.getByRole("heading", { name: /check your inbox/i })).toBeVisible({ timeout: 20000 });

      const [resend] = await Promise.all([
        page.waitForRequest((r) => r.url().endsWith("/api/auth/send-verification-email")),
        page.getByRole("button", { name: /resend confirmation email/i }).click(),
      ]);
      expect(resend.postDataJSON()).toEqual({
        email: clientEmail,
        callbackURL: `${WEB_URL}/accept-invite?id=${invitationId}`,
      });
      await expect(page.getByText(/^sent\./i)).toBeVisible({ timeout: 15000 });
    } finally {
      await context.close();
      await ownerContext.close();
    }
  });

  test("following the confirmation link signs the invitee in and joins the workspace", async ({ browser }) => {
    const { ownerContext, owner } = await workspaceWithEmail(browser, "iec-confirm");
    const clientEmail: string = uniqueEmail("iec-confirm-client");
    const password = "Invitee123!";
    const invitationId: string = await inviteClient(owner, clientEmail);
    const signUpContext: BrowserContext = await browser.newContext({ storageState: undefined });
    const mailContext: BrowserContext = await browser.newContext({ storageState: undefined });

    try {
      const signUpPage: Page = await signUpContext.newPage();
      await signUpWithPassword(signUpPage, invitationId, clientEmail, password);
      await expect(signUpPage.getByRole("heading", { name: /check your inbox/i })).toBeVisible({ timeout: 20000 });

      // Opened from the inbox, in a browser with no session at all.
      const link: string = emailVerificationLink(
        clientEmail,
        await userIdFor(clientEmail),
        `${WEB_URL}/accept-invite?id=${invitationId}`,
      );
      const page: Page = await mailContext.newPage();
      await page.goto(link);
      await expect(page).toHaveURL(/\/portal/, { timeout: 20000 });
      expect(await memberCount(invitationId, clientEmail)).toBe(1);

      // The landing page explains once, links to setting a password, and drops the marker from the URL.
      const notice = page.getByRole("status").filter({ hasText: CREDENTIALS_RESET_NOTICE });
      await expect(notice).toBeVisible({ timeout: 15000 });
      await expect(notice.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("href", "/portal/settings");
      await expect(page).not.toHaveURL(/credentialsReset/);
      await page.reload();
      await expect(page.getByText(CREDENTIALS_RESET_NOTICE)).toHaveCount(0);

      // Opened away from the browser that signed up, for an invitation, so whoever set the password is unproven:
      // the password and that browser's session are gone, and only the inbox holder is in.
      const signIn = await page.request.post(`${API_URL}/api/auth/sign-in/email`, {
        data: { email: clientEmail, password },
        headers: { Origin: WEB_URL },
      });
      expect(signIn.ok()).toBe(false);
      const oldSession = await signUpPage.request.get(`${API_URL}/api/auth/get-session`);
      expect(await oldSession.json()).toBeNull();
    } finally {
      await signUpContext.close();
      await mailContext.close();
      await ownerContext.close();
    }
  });

  test("confirming in the same browser that signed up keeps the password", async ({ browser }) => {
    const { ownerContext, owner } = await workspaceWithEmail(browser, "iec-same");
    const clientEmail: string = uniqueEmail("iec-same-client");
    const password = "Invitee123!";
    const invitationId: string = await inviteClient(owner, clientEmail);
    const context: BrowserContext = await browser.newContext({ storageState: undefined });

    try {
      const page: Page = await context.newPage();
      await signUpWithPassword(page, invitationId, clientEmail, password);
      await expect(page.getByRole("heading", { name: /check your inbox/i })).toBeVisible({ timeout: 20000 });

      await page.goto(
        emailVerificationLink(clientEmail, await userIdFor(clientEmail), `${WEB_URL}/accept-invite?id=${invitationId}`),
      );
      await expect(page).toHaveURL(/\/portal/, { timeout: 20000 });
      expect(await memberCount(invitationId, clientEmail)).toBe(1);
      await expect(page.getByText(CREDENTIALS_RESET_NOTICE)).toHaveCount(0);

      const signIn = await page.request.post(`${API_URL}/api/auth/sign-in/email`, {
        data: { email: clientEmail, password },
        headers: { Origin: WEB_URL },
      });
      expect(signIn.ok()).toBe(true);
    } finally {
      await context.close();
      await ownerContext.close();
    }
  });

  test("an owner who confirms on another device loses earlier sign-in methods and is told how to set a password", async ({
    browser,
  }) => {
    const { context: laptop, page: laptopPage, email, password } = await createOwner(browser, "iec-owner");
    const phone: BrowserContext = await browser.newContext({ storageState: undefined });

    try {
      await withDb((prisma) => prisma.user.update({ where: { email }, data: { emailVerified: false } }));

      // Opened on another device: no session there, so whoever set the password is unproven, invite or not.
      const page: Page = await phone.newPage();
      await page.goto(emailVerificationLink(email, await userIdFor(email), `${WEB_URL}/dashboard`));
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 });
      await expect
        .poll(async () =>
          withDb(async (prisma) => (await prisma.user.findUnique({ where: { email }, select: { emailVerified: true } }))?.emailVerified),
        )
        .toBe(true);

      const notice = page.getByRole("status").filter({ hasText: CREDENTIALS_RESET_NOTICE });
      await expect(notice).toBeVisible({ timeout: 15000 });
      await expect(page).not.toHaveURL(/credentialsReset/);

      // The old password and the laptop's session are gone; the phone is signed in.
      const signIn = await page.request.post(`${API_URL}/api/auth/sign-in/email`, {
        data: { email, password },
        headers: { Origin: WEB_URL },
      });
      expect(signIn.ok()).toBe(false);
      const laptopSession = await laptopPage.request.get(`${API_URL}/api/auth/get-session`);
      expect(await laptopSession.json()).toBeNull();

      // The notice's link leads to setting a first password, with no current one asked for.
      await notice.getByRole("link", { name: "Settings → Account" }).click();
      await expect(page).toHaveURL(/\/dashboard\/settings\/account/, { timeout: 15000 });
      await expect(page.getByRole("heading", { name: "Set a Password" })).toBeVisible({ timeout: 15000 });
      await expect(page.getByLabel("Current Password")).toHaveCount(0);
      await page.getByLabel("New Password", { exact: true }).fill("PhonePassword123!");
      await page.getByLabel("Confirm New Password").fill("PhonePassword123!");
      await page.getByRole("button", { name: "Set Password" }).click();
      await expect(page.getByText("Password set")).toBeVisible({ timeout: 10000 });

      const newSignIn = await page.request.post(`${API_URL}/api/auth/sign-in/email`, {
        data: { email, password: "PhonePassword123!" },
        headers: { Origin: WEB_URL },
      });
      expect(newSignIn.ok()).toBe(true);
    } finally {
      await phone.close();
      await laptop.close();
    }
  });

  test("a magic-link sign-in by the real invitee removes a password set by whoever had the link", async ({
    browser,
  }) => {
    const { ownerContext, owner } = await workspaceWithEmail(browser, "iec-squat");
    const clientEmail: string = uniqueEmail("iec-squat-client");
    const squatterPassword = "Squatter123!";
    const invitationId: string = await inviteClient(owner, clientEmail);
    const squatterContext: BrowserContext = await browser.newContext({ storageState: undefined });
    const ownerOfInbox: BrowserContext = await browser.newContext({ storageState: undefined });

    try {
      const squatter: Page = await squatterContext.newPage();
      await signUpWithPassword(squatter, invitationId, clientEmail, squatterPassword);
      await expect(squatter.getByRole("heading", { name: /check your inbox/i })).toBeVisible({ timeout: 20000 });

      // The real person signs in with a link emailed to them. Issued straight
      // into the database: the request endpoints are rate limited per IP, and
      // the suites before this one spend that allowance.
      const page: Page = await ownerOfInbox.newPage();
      const token: string = await issueMagicLinkToken(clientEmail);
      const callbackURL = `${WEB_URL}/accept-invite?id=${invitationId}`;
      await page.goto(`${WEB_URL}/magic-link?token=${token}&callbackURL=${encodeURIComponent(callbackURL)}`);
      await page.getByRole("button", { name: /continue/i }).click();
      await expect(page).toHaveURL(/\/portal/, { timeout: 20000 });
      expect(await memberCount(invitationId, clientEmail)).toBe(1);

      // The squatter's password no longer signs in, and their session is gone.
      const signIn = await squatter.request.post(`${API_URL}/api/auth/sign-in/email`, {
        data: { email: clientEmail, password: squatterPassword },
        headers: { Origin: WEB_URL },
      });
      expect(signIn.ok()).toBe(false);
      const session = await squatter.request.get(`${API_URL}/api/auth/get-session`);
      expect(await session.json()).toBeNull();

      // The real person still has their session.
      const own = await page.request.get(`${API_URL}/api/auth/get-session`);
      expect((await own.json())?.user?.email).toBe(clientEmail);
    } finally {
      await squatterContext.close();
      await ownerOfInbox.close();
      await ownerContext.close();
    }
  });
});
