/**
 * The public demo: one click into a working workspace, no signup.
 *
 * These run without the suite's stored session on purpose — the whole point is
 * that a stranger with no account gets in.
 */
import { test, expect } from "@playwright/test";

const API = "http://localhost:3001";

test.use({ storageState: { cookies: [], origins: [] } });

test.describe("public demo", () => {
  test("enters the demo as the agency and renders seeded data", async ({ page }) => {
    await page.goto("/demo");

    await page.waitForURL("**/dashboard", { timeout: 20000 });
    await expect(page.getByTestId("demo-banner")).toBeVisible();
    await expect(page.getByText(/resets in (\d+ minutes?|under a minute)/i)).toBeVisible();
    // By role, not by text: the seeded project's name is on the dashboard
    // several times over — a card, a link, a task-due line, and a responsive
    // duplicate that is hidden at this viewport, which is what a plain text
    // match lands on first.
    await expect(
      page.getByRole("link", { name: "Lumen Coffee — Brand refresh" }).first(),
    ).toBeVisible();
  });

  test("reports no reset until one is announced", async ({ request }) => {
    const response = await request.get(`${API}/api/demo/status`);
    expect(response.ok()).toBe(true);
    const body: { resetAt: string | null; lastResetAt: string } = await response.json();
    expect(body.resetAt).toBeNull();
    expect(Date.parse(body.lastResetAt)).not.toBeNaN();
  });

  test("warns before a reset, then reloads onto the fresh workspace", async ({ page }) => {
    // The reset itself runs on a cron; the banner only needs the API to say one
    // is coming. Stubbed so the test controls when it is announced and done.
    let announced: boolean = true;
    const before: string = new Date(Date.now() - 60_000).toISOString();
    await page.route("**/api/demo/status", (route) =>
      route.fulfill({
        json: announced
          ? { resetAt: new Date(Date.now() + 20_000).toISOString(), lastResetAt: before }
          : { resetAt: null, lastResetAt: new Date().toISOString() },
      }),
    );

    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });
    await expect(page.getByTestId("demo-reset-warning")).toHaveText(
      /The demo resets in \d+ seconds?\./,
    );

    const reloaded = page.waitForEvent("load");
    announced = false;
    await reloaded;
  });

  test("drops the warning without reloading when the reset did not happen", async ({ page }) => {
    // A failed reseed withdraws the announcement but leaves lastResetAt where it
    // was. Reloading then would throw away every tab's unsaved input for nothing.
    let announced: boolean = true;
    const lastResetAt: string = new Date(Date.now() - 60_000).toISOString();
    await page.route("**/api/demo/status", (route) =>
      route.fulfill({
        json: {
          resetAt: announced ? new Date(Date.now() + 20_000).toISOString() : null,
          lastResetAt,
        },
      }),
    );

    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });
    await expect(page.getByTestId("demo-reset-warning")).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { stillHere: boolean }).stillHere = true;
    });

    announced = false;
    await expect(page.getByTestId("demo-reset-warning")).toBeHidden({ timeout: 10_000 });
    expect(
      await page.evaluate(() => (window as unknown as { stillHere?: boolean }).stillHere),
    ).toBe(true);
  });

  test("creates a project inside the demo, because a read-only demo is worse than none", async ({
    page,
  }) => {
    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });

    const name = `Demo visitor project ${Date.now()}`;
    const response = await page.request.post(`${API}/api/projects`, {
      data: { name, description: "Made by a demo visitor" },
      headers: { "x-csrf-token": await csrfToken(page) },
    });

    expect(response.ok()).toBe(true);
  });

  test("posts a text-only update, which the upload fence used to refuse", async ({ page }) => {
    // The composer built a FormData whether or not a file was attached, so the
    // demo's multipart fence answered the product's headline action with
    // "Uploads are turned off in the demo." Asserted against the real endpoint
    // because the bug lived in the seam between the client and the guard,
    // which is exactly what no unit test on either side could see.
    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });

    const projects = await page.request.get(`${API}/api/projects`);
    const projectId: string = (await projects.json()).data[0].id;

    const response = await page.request.post(`${API}/api/updates?projectId=${projectId}`, {
      data: { content: "Posted by a demo visitor" },
      headers: { "x-csrf-token": await csrfToken(page) },
      failOnStatusCode: false,
    });

    expect(response.status()).toBe(201);
  });

  test("refuses a file upload with the demo's own wording", async ({ page }) => {
    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });

    const response = await page.request.post(`${API}/api/files/upload`, {
      multipart: {
        file: { name: "x.txt", mimeType: "text/plain", buffer: Buffer.from("x") },
        projectId: "whatever",
      },
      headers: { "x-csrf-token": await csrfToken(page) },
      failOnStatusCode: false,
    });

    expect(response.status()).toBe(403);
    expect(await response.text()).toContain("Uploads are turned off in the demo.");
  });

  test("enters as a client and lands on the portal", async ({ page }) => {
    await page.goto("/demo/client");

    // /portal is not a page: the portal's landing is its project list, and
    // every client arrives via that redirect. The entry's callbackURL is
    // /portal, so the hop is part of the flow being asserted.
    await page.waitForURL("**/portal/projects", { timeout: 20000 });
    await expect(page.getByTestId("demo-banner")).toBeVisible();
    // The client entry exists so the portal is writable; preview mode is not.
    await expect(page.getByText(/Lumen Coffee/).first()).toBeVisible();
  });

  test("a demo visitor can sign up for a workspace of their own", async ({ page }) => {
    await page.goto("/demo");
    await page.waitForURL("**/dashboard", { timeout: 20000 });

    await page.goto("/signup");
    await page.getByLabel("Your Name").fill("Demo Convert");
    await page.getByLabel("Agency / Company Name").fill(`Demo Convert ${Date.now()}`);
    await page.getByLabel("Email").fill(`demo-convert-${Date.now()}@test.local`);
    await page.getByLabel("Password", { exact: true }).fill("TestPass123!");
    await page.getByRole("button", { name: "Create Account" }).click();

    await page.waitForURL("**/setup", { timeout: 20000 });
    const session = await (await page.request.get(`${API}/api/auth/get-session`)).json();
    expect(session.user.email).toMatch(/^demo-convert-/);
  });

  test("the entry endpoint is not a GET, so link previews cannot spend sessions", async ({
    request,
  }) => {
    const response = await request.get(`${API}/api/demo/enter`, { failOnStatusCode: false });
    expect(response.status()).toBe(404);
  });
});

async function csrfToken(page: import("@playwright/test").Page): Promise<string> {
  const cookies = await page.context().cookies();
  return cookies.find((cookie) => cookie.name === "csrf-token")?.value ?? "";
}
