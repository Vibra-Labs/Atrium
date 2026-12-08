import { test, expect, type Page } from "@playwright/test";

/**
 * Runs against the published Docker image with its port remapped
 * (9000:8080, WEB_URL=http://localhost:9000), the setup that broke for users.
 * Inside the container nothing listens on 9000, so any server-side call that
 * goes to the public URL instead of the API directly fails here.
 *
 * Everything goes through the app's own origin, as it does in production:
 * the image is built with an empty NEXT_PUBLIC_API_URL.
 */

async function csrfToken(page: Page): Promise<string> {
  // Any GET sets the csrf-token cookie that mutating requests have to echo.
  await page.request.get("/api/setup/status");
  const cookies = await page.context().cookies();
  return cookies.find((c) => c.name === "csrf-token")?.value ?? "";
}

async function completeSetupIfNeeded(page: Page): Promise<void> {
  if (!page.url().includes("/setup")) return;
  const res = await page.request.post("/api/setup/complete", {
    headers: { "x-csrf-token": await csrfToken(page) },
  });
  expect(res.ok(), `setup/complete returned ${res.status()}`).toBe(true);
  await page.goto("/dashboard", { waitUntil: "networkidle" });
}

test("signs up, creates an org and stays signed in on a remapped port", async ({ page }) => {
  const email = `smoke-${Date.now()}@test.local`;
  const signup = await page.request.post("/api/onboarding/signup", {
    data: { name: "Smoke Test", email, password: "TestPass123!", orgName: "Smoke Org" },
  });
  expect(signup.ok(), `signup returned ${signup.status()}: ${await signup.text()}`).toBe(true);

  // Server-rendered: the layout loads the session from the API. A failed
  // lookup redirects to /login.
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  expect(page.url()).not.toContain("/login");
  await completeSetupIfNeeded(page);
  expect(page.url()).toMatch(/\/dashboard$/);

  // The internal API address must never reach the browser (logo, favicon).
  expect(await page.content()).not.toContain("127.0.0.1");

  // Issue #82: creating an org from the browser.
  await page.goto("/dashboard/settings/organizations");
  await page.getByPlaceholder("Company name").fill("Second Org");
  await page.getByRole("button", { name: /^create$/i }).click();
  // A new org starts in its setup wizard. Not networkidle: the wizard keeps a
  // request open in the production build.
  await page.waitForURL(/\/(dashboard|setup)$/, { timeout: 20000 });
  await completeSetupIfNeeded(page);
  expect(page.url()).toMatch(/\/dashboard$/);

  const orgs = await page.request.get("/api/auth/organization/list").then((r) => r.json());
  expect(orgs.map((o: { name: string }) => o.name).sort()).toEqual(["Second Org", "Smoke Org"]);
});

/**
 * Issue #133: uploads must land in the /app/uploads volume, not the
 * container's own filesystem, or a recreate (any image update) loses them.
 * CI runs the first test, recreates the container on the same volumes, then
 * runs the second with SMOKE_PHASE=after-recreate.
 */
const UPLOAD_EMAIL: string = "smoke-upload@test.local";
const UPLOAD_PASSWORD: string = "TestPass123!";
const UPLOAD_PROJECT: string = "Upload Smoke";
const UPLOAD_FILENAME: string = "survivor.txt";
const UPLOAD_CONTENT: string = "uploaded before the container was recreated";
const afterRecreate: boolean = process.env.SMOKE_PHASE === "after-recreate";

interface Listed {
  id: string;
  name: string;
}

interface StoredFile {
  id: string;
  filename: string;
}

test("uploads a file and downloads it back", async ({ page }) => {
  test.skip(afterRecreate, "runs before the container is recreated");
  const signup = await page.request.post("/api/onboarding/signup", {
    data: { name: "Upload Smoke", email: UPLOAD_EMAIL, password: UPLOAD_PASSWORD, orgName: "Upload Org" },
  });
  expect(signup.ok(), `signup returned ${signup.status()}: ${await signup.text()}`).toBe(true);
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await completeSetupIfNeeded(page);
  const csrf: string = await csrfToken(page);

  const projectRes = await page.request.post("/api/projects", {
    data: { name: UPLOAD_PROJECT },
    headers: { "x-csrf-token": csrf },
  });
  expect(projectRes.ok(), `project create returned ${projectRes.status()}`).toBe(true);
  const project: Listed = await projectRes.json();

  const upload = await page.request.post(`/api/files/upload?projectId=${project.id}`, {
    multipart: { file: { name: UPLOAD_FILENAME, mimeType: "text/plain", buffer: Buffer.from(UPLOAD_CONTENT) } },
    headers: { "x-csrf-token": csrf },
  });
  expect(upload.status(), await upload.text()).toBe(201);
  const file: StoredFile = await upload.json();

  const download = await page.request.get(`/api/files/${file.id}/download`);
  expect(download.ok()).toBe(true);
  expect((await download.body()).toString()).toBe(UPLOAD_CONTENT);
});

test("an uploaded file survives recreating the container", async ({ page }) => {
  test.skip(!afterRecreate, "runs after CI recreates the container");
  await page.goto("/login");
  await page.getByLabel(/email/i).fill(UPLOAD_EMAIL);
  await page.getByLabel(/password/i).fill(UPLOAD_PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/dashboard/, { timeout: 20000 });

  const projects: { data: Listed[] } = await page.request.get("/api/projects?limit=50").then((r) => r.json());
  const project: Listed | undefined = projects.data.find((p: Listed): boolean => p.name === UPLOAD_PROJECT);
  expect(project, "project from before the recreate").toBeTruthy();

  const files: { data: StoredFile[] } = await page.request
    .get(`/api/files/project/${project?.id}`)
    .then((r) => r.json());
  const file: StoredFile | undefined = files.data.find((f: StoredFile): boolean => f.filename === UPLOAD_FILENAME);
  expect(file, "file record from before the recreate").toBeTruthy();

  const download = await page.request.get(`/api/files/${file?.id}/download`);
  expect(download.status(), "the file's bytes must still be on the volume").toBe(200);
  expect((await download.body()).toString()).toBe(UPLOAD_CONTENT);
});
