import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { createOwner, getCsrfTokenFromContext } from "./helpers";

/**
 * Analytics instrumentation.
 *
 * The real tracker is only loaded when ATRIUM_TRACKERS is set. These tests
 * install a stub before any page script runs and assert on what the app tried
 * to send, so they verify the call sites without needing a live Umami
 * instance or a GTM container.
 *
 * `track()` feeds Umami and GTM's `dataLayer` independently, so both paths
 * are asserted -- the dataLayer one especially, since Google Ads conversion
 * tracking hangs off it and must survive Umami being absent or blocked.
 *
 * The two are not fed the same thing. Umami is self-hosted and gets every
 * event in full; the dataLayer leaves the browser, so it gets the conversion
 * events and only their allowlisted fields. Both halves are asserted here.
 */

const API_URL: string = "http://localhost:3001";

type TrackedData = Record<string, string | number | boolean>;

interface TrackedEvent {
  name: string;
  data?: TrackedData;
}

declare global {
  interface Window {
    __trackedEvents?: TrackedEvent[];
    umami?: { track: (event: string, data?: TrackedData) => void };
    dataLayer?: Record<string, unknown>[];
    google_tag_manager?: Record<string, unknown>;
  }
}

async function stubTracker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__trackedEvents = [];
    window.umami = {
      track: (name: string, data?: TrackedData) => {
        window.__trackedEvents?.push({ name, data });
      },
    };
  });
}

/**
 * Stands in for a loaded GTM container, with no Umami at all, so only the
 * dataLayer path can record anything.
 *
 * Pushes are recorded in sessionStorage because a conversion push is followed
 * immediately by a redirect, which would wipe anything held on `window`. The
 * stub also invokes `eventCallback` the way a real container does, so the
 * redirect is driven by the callback rather than by the fallback timer.
 */
async function stubGtmContainer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    delete window.umami;
    window.google_tag_manager = {};
    window.dataLayer = {
      push: (entry: Record<string, unknown>) => {
        const seen: Record<string, unknown>[] = JSON.parse(
          sessionStorage.getItem("__dataLayer") ?? "[]",
        );
        const { eventCallback, eventTimeout, ...rest } = entry as {
          eventCallback?: () => void;
          eventTimeout?: number;
        };
        seen.push(rest);
        sessionStorage.setItem("__dataLayer", JSON.stringify(seen));
        if (typeof eventCallback === "function") eventCallback();
        return seen.length;
      },
    } as unknown as Record<string, unknown>[];
  });
}

/** A GTM container that is loaded and records what it is told, alongside Umami. */
async function stubDataLayer(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.google_tag_manager = {};
    window.dataLayer = [];
  });
}

/**
 * Fills in the signup form on an already-loaded /signup and submits it. The
 * agency name is derived from `name`; only the email and password vary between
 * the cases below.
 */
async function submitSignup(
  page: Page,
  name: string,
  email: string,
  password: string,
): Promise<void> {
  // Billing-enabled instances show plan selection first.
  const planHeading = page.getByRole("heading", { name: /choose your plan/i });
  if (await planHeading.isVisible().catch(() => false)) {
    await page.getByRole("button", { name: /continue/i }).click();
  }

  await page.getByLabel(/your name/i).fill(name);
  await page.getByLabel(/agency/i).fill(`${name} Co`);
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill(password);
  await page.getByRole("button", { name: /create account|sign up/i }).click();
}

async function trackedEvents(page: Page): Promise<TrackedEvent[]> {
  return page.evaluate(() => window.__trackedEvents ?? []);
}

async function dataLayerPushes(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(
    () => JSON.parse(sessionStorage.getItem("__dataLayer") ?? "[]") as Record<string, unknown>[],
  );
}

test.describe("Analytics instrumentation", () => {
  // These run signed out — the stored auth state would redirect away from
  // /login and /signup before anything is tracked.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("failed login reports a reason", async ({ page }) => {
    await stubTracker(page);
    await page.goto("/login");

    await page.getByLabel(/email/i).fill("nobody@example.com");
    await page.getByLabel(/password/i).fill("WrongPassword1!");
    await page.getByRole("button", { name: /sign in/i }).click();

    await expect
      .poll(async () => (await trackedEvents(page)).map((e) => e.name))
      .toContain("login_failed");

    const failure = (await trackedEvents(page)).find(
      (e) => e.name === "login_failed",
    );
    expect(typeof failure?.data?.reason).toBe("string");
    expect(failure?.data?.branded).toBe(false);
  });

  test("submitting signup reports an attempt before validation", async ({
    page,
  }) => {
    await stubTracker(page);
    await page.goto("/signup");

    // The password is long enough to clear the input's native minLength=8 --
    // otherwise the browser blocks submission and handleSubmit never runs --
    // but missing the uppercase/number/symbol the app requires. signup_started
    // must still fire, or attempts rejected by our own rules stay invisible.
    await submitSignup(
      page,
      "Analytics Test",
      `analytics-${Date.now()}@example.com`,
      "weakpassword",
    );

    await expect
      .poll(async () => (await trackedEvents(page)).map((e) => e.name))
      .toContain("signup_started");
  });

  // Regression guard: the GTM container used to reach these events only by
  // wrapping window.umami.track, so no Umami meant no Google Ads conversions.
  // track() must push the conversion to dataLayer on its own.
  test("a completed signup reaches dataLayer with no Umami loaded", async ({ page }) => {
    await stubGtmContainer(page);
    await page.goto("/signup");

    await submitSignup(
      page,
      "DataLayer Test",
      `datalayer-${Date.now()}@example.com`,
      "DataLayer123!",
    );

    // A free plan lands on /setup. Staying first-party matters: the pushes are
    // read back out of sessionStorage, which a Stripe Checkout origin wouldn't
    // share, so a cross-origin landing would read empty and fail for no reason.
    await page.waitForURL(/\/setup/, { timeout: 20000 });

    const pushes = await dataLayerPushes(page);
    // The attempt, then the conversion.
    expect(pushes.map((p) => p.event)).toEqual(["signup_started", "signup_completed"]);
    // The allowlist, asserted as a whole -- any extra key (the attempt's
    // source and ref, say) is a field that started reaching Google without
    // anyone deciding it should.
    const [started, completed] = pushes;
    expect(Object.keys(started).sort()).toEqual(["event", "plan"]);
    // The conversion also carries a random per-signup id the server shares, so
    // a signup reported twice is counted once. Only ever a UUID.
    expect(Object.keys(completed).sort()).toEqual(["conversion_id", "event", "plan"]);
    expect(String(completed.conversion_id)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  // Umami is self-hosted and gets everything. The dataLayer leaves the
  // browser, so a failed signup -- whose `reason` is the API's own error
  // message -- must not reach it.
  //
  // The rejection has to come from the server: the app's own password rules
  // return before the request is ever made, so signup_failed never fires on a
  // weak password. Taking an address that already exists is what reaches the
  // API and comes back with a message to leak.
  test("a failed signup reaches Umami but never dataLayer", async ({ page }) => {
    const taken: string = `privacy-${Date.now()}@example.com`;
    const created = await page.request.post(`${API_URL}/api/onboarding/signup`, {
      data: { name: "Privacy Test", email: taken, password: "Privacy123!", orgName: "Privacy Co" },
    });
    expect(created.ok(), "the first signup must succeed for the second to clash").toBe(true);

    await stubDataLayer(page);
    await stubTracker(page);
    await page.goto("/signup");

    await submitSignup(page, "Privacy Test", taken, "Privacy123!");

    await expect
      .poll(async () => (await trackedEvents(page)).map((e) => e.name))
      .toContain("signup_failed");

    // Umami has the message, so there is something here worth not leaking.
    const failure = (await trackedEvents(page)).find((e) => e.name === "signup_failed");
    expect(typeof failure?.data?.reason).toBe("string");
    expect((failure?.data?.reason as string).length).toBeGreaterThan(0);

    // Google gets none of it: not the reason, not the fact that it happened.
    // Only the attempt that preceded it, which carries nothing but the plan.
    const entries = await page.evaluate(() => window.dataLayer ?? []);
    expect(entries).toEqual([{ event: "signup_started", plan: "free" }]);
  });
});

/** Creates a lead with an email through the API and returns its id. */
async function createLead(page: Page, email: string): Promise<string> {
  const csrf: string = await getCsrfTokenFromContext(page.context());
  const res = await page.request.post(`${API_URL}/api/contacts`, {
    data: { name: "Invite Event Lead", email },
    headers: { "x-csrf-token": csrf },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Creates a deal linked to the contact and returns its id. */
async function createDeal(page: Page, contactId: string): Promise<string> {
  const csrf: string = await getCsrfTokenFromContext(page.context());
  const created = await page.request.post(`${API_URL}/api/projects`, {
    data: { name: "Won event deal", potential: true },
    headers: { "x-csrf-token": csrf },
  });
  expect(created.ok()).toBe(true);
  const projectId: string = ((await created.json()) as { id: string }).id;
  const linked = await page.request.post(`${API_URL}/api/contacts/${contactId}/projects/${projectId}`, {
    headers: { "x-csrf-token": csrf },
  });
  expect(linked.ok(), await linked.text()).toBe(true);
  return projectId;
}

/** Marks the deal won with portal access, which sends the client an invite. */
async function winWithInvite(page: Page, projectId: string, email: string): Promise<void> {
  await page.goto(`/dashboard/projects/${projectId}`);
  await page.getByRole("button", { name: "Won", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Invite to the portal now/).check();
  await dialog.getByRole("button", { name: "Mark won" }).click();
  await expect(page.getByText(`Portal invite sent to ${email}`)).toBeVisible({ timeout: 15000 });
}

function invitedEvents(events: TrackedEvent[]): TrackedEvent[] {
  return events.filter((e) => e.name === "client_invited");
}

test.describe("Client invite events", () => {
  test("a new invite from a contact's page is counted, a renewal is not", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "invite-event");
    const email: string = `invite-event-${Date.now()}@test.local`;
    const id: string = await createLead(page, email);
    await stubTracker(page);
    await stubDataLayer(page);

    await page.goto(`/dashboard/contacts/${id}`);
    await page.getByRole("button", { name: "Invite to portal" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Send invite" }).click();
    await expect(page.getByText("Invitation created")).toBeVisible();
    expect(invitedEvents(await trackedEvents(page))).toEqual([
      { name: "client_invited", data: { source: "contact" } },
    ]);

    await page.getByRole("button", { name: "Resend invite" }).click();
    await expect(page.getByText("Invitation renewed")).toBeVisible();
    expect(invitedEvents(await trackedEvents(page))).toHaveLength(1);
    expect(await page.evaluate(() => window.dataLayer)).toEqual([]);
    await context.close();
  });

  test("an invite sent by marking a deal won is counted", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "won-event");
    const email: string = `won-event-${Date.now()}@test.local`;
    const contactId: string = await createLead(page, email);
    const projectId: string = await createDeal(page, contactId);
    await stubTracker(page);
    await stubDataLayer(page);

    await winWithInvite(page, projectId, email);

    expect(invitedEvents(await trackedEvents(page))).toEqual([
      { name: "client_invited", data: { source: "won" } },
    ]);
    // Only setup's first invite is an ad conversion.
    expect(await page.evaluate(() => window.dataLayer)).toEqual([]);
    await context.close();
  });

  test("winning a deal for a client with an open invite isn't counted again", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "won-renewal");
    const email: string = `won-renewal-${Date.now()}@test.local`;
    const contactId: string = await createLead(page, email);
    const projectId: string = await createDeal(page, contactId);
    const invited = await page.request.post(`${API_URL}/api/auth/organization/invite-member`, {
      data: { email, role: "member" },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(context), origin: "http://localhost:3000" },
    });
    expect(invited.ok(), await invited.text()).toBe(true);
    await stubTracker(page);

    await winWithInvite(page, projectId, email);

    expect(invitedEvents(await trackedEvents(page))).toEqual([]);
    await context.close();
  });
});

function checkoutEvents(events: TrackedEvent[]): TrackedEvent[] {
  return events.filter((e) => e.name === "plan_checkout_completed");
}

test.describe("Plan checkout events", () => {
  test("returning to billing from a checkout is counted once", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "checkout-billing");
    await stubTracker(page);

    await page.goto("/dashboard/settings/billing?success=true&purchased=pro&source=offer");
    await expect
      .poll(async () => checkoutEvents(await trackedEvents(page)))
      .toEqual([{ name: "plan_checkout_completed", data: { plan: "pro", source: "offer" } }]);
    // The query is cleared, so a refresh can't count it again. Without billing, the page moves on to Client payments.
    await expect(page).toHaveURL(/\/dashboard\/settings\/(billing|payments)$/);

    await page.reload({ waitUntil: "networkidle" });
    expect(checkoutEvents(await trackedEvents(page))).toEqual([]);
    await context.close();
  });

  test("a checkout is still counted when the tracker script is slow to load", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "checkout-slow");
    await page.route("**/__e2e-tracker.js", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.fulfill({
        contentType: "application/javascript",
        body: "window.__trackedEvents = []; window.umami = { track: (name, data) => window.__trackedEvents.push({ name, data }) };",
      });
    });

    await page.goto("/dashboard/settings/billing?success=true&purchased=pro&source=billing");
    await expect
      .poll(async () => checkoutEvents(await trackedEvents(page)))
      .toEqual([{ name: "plan_checkout_completed", data: { plan: "pro", source: "billing" } }]);
    await context.close();
  });

  test("an unknown plan in the URL is left out", async ({ browser }) => {
    const { context, page } = await createOwner(browser, "checkout-unknown");
    await stubTracker(page);

    await page.goto("/dashboard/settings/billing?success=true&purchased=not-a-plan");
    await expect
      .poll(async () => checkoutEvents(await trackedEvents(page)))
      .toEqual([{ name: "plan_checkout_completed", data: { source: "billing" } }]);
    await context.close();
  });

  test("returning to setup from a signup checkout is counted once, a cancelled one is not", async ({ browser }) => {
    const context = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();
    const res = await page.request.post(`${API_URL}/api/onboarding/signup`, {
      data: {
        name: "Checkout Setup",
        email: `checkout-setup-${Date.now()}@test.local`,
        password: "CheckoutSetup123!",
        orgName: `Checkout Setup ${Date.now().toString(36)}`,
      },
    });
    expect(res.ok()).toBe(true);
    await stubTracker(page);

    await page.goto("/setup?checkout=cancelled");
    await expect(page).toHaveURL(/\/setup$/);
    expect(checkoutEvents(await trackedEvents(page))).toEqual([]);

    await page.goto("/setup?checkout=success&purchased=pro");
    await expect
      .poll(async () => checkoutEvents(await trackedEvents(page)))
      .toEqual([{ name: "plan_checkout_completed", data: { plan: "pro", source: "signup" } }]);
    await expect(page).toHaveURL(/\/setup$/);

    await page.reload({ waitUntil: "networkidle" });
    expect(checkoutEvents(await trackedEvents(page))).toEqual([]);
    await context.close();
  });
});

test.describe("Tracker injection", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  // Regression guard: trackers are read from the server's runtime environment.
  // Static prerendering, or Next inlining a NEXT_PUBLIC_ value at build time,
  // has twice left pages untracked in production. Assert on the raw HTML
  // response, NOT the DOM -- a client-injected tag shows up in the DOM even
  // when the served HTML has no tag at all.
  const PAGES: string[] = [
    "/",
    "/changelog",
    "/login",
    "/signup",
    "/accept-invite",
    "/forgot-password",
  ];

  for (const path of PAGES) {
    test(`${path} is served with the tracker tag in its HTML`, async ({ request }) => {
      const trackers: Array<{ src: string }> = JSON.parse(
        process.env.ATRIUM_TRACKERS ?? "[]",
      );
      expect(
        trackers.length,
        "ATRIUM_TRACKERS must be set for the server under test",
      ).toBeGreaterThan(0);

      const html: string = await (await request.get(path)).text();
      for (const { src } of trackers) {
        expect(html).toContain(src);
      }
    });
  }
});
