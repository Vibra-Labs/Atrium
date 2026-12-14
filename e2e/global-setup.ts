import { chromium } from "@playwright/test";
import { PrismaClient } from "@atrium/database";
import { seedDemo } from "../apps/api/src/demo/demo-seed";
import { DEMO_EMAIL_DOMAIN } from "../apps/api/src/demo/demo-config";
import { DEMO_SLUG } from "./playwright.config";

/**
 * demo.e2e.ts drives the public demo, which needs its workspace to exist before
 * anyone enters it. Seeded under the slug the API is configured with, which is
 * what DEMO_SLUG resolves — a database holds at most one demo workspace, and
 * the server and this setup have to be looking at the same one. The seed
 * refuses outright if that workspace turns out not to be a demo's.
 */
/**
 * Clears a demo workspace left behind under a different slug.
 *
 * The demo addresses are the same whatever slug seeded them, while the row id
 * carries the slug (`demo-${slug}-user-${key}`), and `User.email` is unique --
 * so a database holds at most one demo workspace, and a leftover from another
 * slug makes the seed below fail on a duplicate email. In CI this whole job
 * shares one database (`test.yml`), so the integration suite's demo workspace
 * is exactly such a leftover if it ever stops cleaning up after itself.
 *
 * This belongs here rather than in that suite's `wipe()`: a spec should only
 * delete rows it created, whereas global setup owns the demo workspace for the
 * run and is the one blocked by a foreign copy.
 *
 * Two details matter. Rows under this slug are left alone -- `seedDemo` upserts
 * its own users by id, and deleting them would discard the live sessions those
 * rows exist to preserve. And a foreign workspace goes whole: deleting a user
 * cascades its `Member` row, and an organization left with no owners is one
 * `seedDemo` refuses outright, which would strand it for good.
 */
async function clearForeignDemoWorkspaces(prisma: PrismaClient): Promise<void> {
  const ownIdPrefix = `demo-${DEMO_SLUG}-user-`;
  const foreign = await prisma.user.findMany({
    where: {
      email: { endsWith: DEMO_EMAIL_DOMAIN },
      id: { not: { startsWith: ownIdPrefix } },
    },
    select: { id: true, members: { select: { organizationId: true } } },
  });
  if (foreign.length === 0) return;

  const ownOrgId = `demo-${DEMO_SLUG}-org`;
  const orgIds: string[] = [
    ...new Set(foreign.flatMap((user) => user.members.map((member) => member.organizationId))),
  ].filter((id: string) => id !== ownOrgId);

  if (orgIds.length > 0) {
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  }
  await prisma.user.deleteMany({ where: { id: { in: foreign.map((user) => user.id) } } });
  console.log(
    `Cleared ${foreign.length} demo user(s) and ${orgIds.length} demo workspace(s) ` +
      `left behind under another slug, which would collide with "${DEMO_SLUG}".`,
  );
}

async function seedDemoWorkspace(): Promise<void> {
  if (process.env.DEMO_MODE !== "true") return;
  const prisma = new PrismaClient();
  try {
    await clearForeignDemoWorkspaces(prisma);
    await seedDemo(prisma, DEMO_SLUG, {
      ownerEmail: "owner@demo.invalid",
      clientEmail: "client@demo.invalid",
    });
  } catch (error) {
    console.error("Failed to seed the demo workspace", error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * Global setup creates a unique test account for each test run using a
 * timestamped email (e2e-<timestamp>@test.local). These accounts are
 * intentionally not cleaned up after the run because:
 *
 *  1. Each run uses a unique email, so stale accounts don't cause conflicts.
 *  2. Cleanup would require direct database access or an admin API endpoint
 *     that doesn't exist yet.
 *
 * In CI environments the test database should be reset between runs
 * (e.g. drop/recreate the DB or use a fresh container) to prevent
 * accumulation of orphaned test data.
 */
async function globalSetup() {
  await seedDemoWorkspace();

  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();

  const email = `e2e-${Date.now()}@test.local`;
  const password = "TestPass123!";

  // Sign up via the API directly (more reliable than form interaction)
  const apiUrl = "http://localhost:3001";
  const res = await page.request.post(`${apiUrl}/api/onboarding/signup`, {
    data: { name: "E2E Test User", email, password, orgName: "E2E Test Org" },
  });

  if (!res.ok()) {
    const body = await res.text();
    throw new Error(`Signup failed (${res.status()}): ${body}`);
  }

  // As if the user had followed their confirmation email: the API runs with a
  // trusted auth-email channel (see playwright.config.ts), so creating API keys
  // or turning on 2FA needs a confirmed address.
  const prisma = new PrismaClient();
  try {
    await prisma.user.update({ where: { email }, data: { emailVerified: true } });
  } catch (error) {
    console.error("Failed to confirm the test user's email", error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }

  // The signup response sets session cookies on the API domain.
  // Navigate to a page that will establish the cookies in the browser context.
  // The API already set cookies via Set-Cookie headers on the response above.
  // Now navigate to the web app — the dashboard layout will check the session
  // via server-side fetch to the API, forwarding cookies.
  // New accounts redirect to /setup since setupCompleted=false.
  await page.goto("http://localhost:3000/dashboard", {
    waitUntil: "networkidle",
    timeout: 15000,
  });

  let url = page.url();
  if (url.includes("/login")) {
    // Cookies might not have propagated. Try logging in explicitly.
    await page.goto("http://localhost:3000/login");
    await page.getByLabel(/email/i).fill(email);
    await page.getByLabel(/password/i).fill(password);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/\/(setup|dashboard)/, { timeout: 15000 });
    url = page.url();
  }

  // If redirected to setup wizard, complete it so existing tests work
  if (url.includes("/setup")) {
    // Get a CSRF token first (any GET request sets the csrf-token cookie)
    await page.request.get(`${apiUrl}/api/setup/status`);
    const cookies = await context.cookies();
    const csrfToken = cookies.find((c) => c.name === "csrf-token")?.value || "";

    // Try completing setup via API first (fastest path)
    const completeRes = await page.request.post(
      `${apiUrl}/api/setup/complete`,
      { headers: { "x-csrf-token": csrfToken } },
    );
    if (completeRes.ok()) {
      await page.goto("http://localhost:3000/dashboard", {
        waitUntil: "networkidle",
        timeout: 15000,
      });
    } else {
      // Fallback: step through the wizard manually
      await page.waitForSelector("text=Organization Profile", {
        timeout: 10000,
      });
      await page.getByRole("button", { name: /continue/i }).click();
      await page.waitForSelector("text=Email Configuration", {
        timeout: 10000,
      });
      await page.getByRole("button", { name: /skip & continue/i }).click();
      await page.waitForSelector("text=Create Your First Project", {
        timeout: 10000,
      });
      await page.getByRole("button", { name: /skip/i }).first().click();
      await page.waitForSelector("text=Invite a Client", { timeout: 10000 });
      await page.getByRole("button", { name: /skip/i }).first().click();
      await page.waitForSelector("text=You are all set", { timeout: 10000 });
      await page.getByRole("button", { name: /go to dashboard/i }).click();
      await page.waitForURL("**/dashboard", { timeout: 15000 });
    }
  }

  await context.storageState({ path: "e2e/.auth/user.json" });
  await browser.close();
}

export default globalSetup;
