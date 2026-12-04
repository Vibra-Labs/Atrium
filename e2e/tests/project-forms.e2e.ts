import { test, expect } from "@playwright/test";
import { createPortalClientProject, getCsrfTokenFromContext } from "./helpers";
import type { PortalClientProject } from "./helpers";
import type { APIResponse, BrowserContext, Page } from "@playwright/test";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

function formPage(projectId: string, formId: string, edit: boolean = false): string {
  return `${WEB}/portal/projects/${projectId}/forms/${formId}${edit ? "?edit=1" : ""}`;
}

test.describe.serial("Project forms", () => {
  let portal: PortalClientProject;

  /** The id of the project's form with this title, looked up as the team. */
  async function formId(title: string): Promise<string> {
    const res: APIResponse = await portal.owner.request.get(`${API}/forms/project/${portal.projectId}`, {
      headers: portal.ownerHeaders,
    });
    const forms: { id: string; title: string }[] = await res.json();
    const form: { id: string } | undefined = forms.find((f: { title: string }) => f.title === title);
    if (!form) throw new Error(`No form called ${title}`);
    return form.id;
  }

  async function createForm(title: string, fields: Record<string, unknown>[]): Promise<string> {
    const created: APIResponse = await portal.owner.request.post(`${API}/forms`, {
      headers: portal.ownerHeaders,
      data: { projectId: portal.projectId, title, fields },
    });
    expect(created.status()).toBe(201);
    return ((await created.json()) as { id: string }).id;
  }

  test.beforeAll(async ({ browser }) => {
    portal = await createPortalClientProject(browser, "forms", "Forms E2E");
  });

  test.afterAll(async () => {
    await portal?.close();
  });

  test("the team builds a questionnaire on a project", async () => {
    const { owner, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await expect(owner.getByTestId("project-tab-forms")).toHaveAttribute("aria-selected", "true", { timeout: 15000 });

    await owner.getByRole("button", { name: "New form" }).click();
    await owner.getByLabel("Form title").fill("Kickoff questionnaire");
    await owner.getByLabel("Question 1", { exact: true }).fill("Company name");
    await owner.getByLabel("Required", { exact: true }).first().check();
    await owner.getByRole("button", { name: "Add question" }).click();
    await owner.getByLabel("Question 2", { exact: true }).fill("Budget");
    await owner.getByLabel("Answer type for question 2").selectOption("select");
    await owner.getByLabel("Options for question 2").fill("Small\nLarge");
    await owner.getByRole("button", { name: "Create form" }).click();

    await expect(owner.getByText("Form sent to the client")).toBeVisible();
    await expect(owner.getByText("Kickoff questionnaire")).toBeVisible();
    await expect(owner.getByText("Waiting for the client")).toBeVisible();
  });

  test("the client is told a form is waiting", async () => {
    await expect
      .poll(async () => {
        const res: APIResponse = await portal.client.request.get(`${API}/notifications?limit=20`);
        const body: { data: { title: string; link: string | null }[] } = await res.json();
        return body.data.find((n) => n.title === "Please fill in: Kickoff questionnaire")?.link;
      }, { timeout: 10000 })
      .toBe(`/portal/projects/${portal.projectId}/forms/${await formId("Kickoff questionnaire")}`);
  });

  test("the waiting card on the project page opens the form", async () => {
    const { client, projectId } = portal;
    await client.goto(`${WEB}/portal/projects/${projectId}`);
    const card = client.getByRole("region", { name: "Kickoff questionnaire" });
    await expect(card.getByText("Waiting on you")).toBeVisible({ timeout: 15000 });
    await expect(card.getByText("2 questions · about 2 min")).toBeVisible();
    await card.getByRole("link", { name: "Start" }).click();
    await expect(client.getByRole("dialog", { name: "Kickoff questionnaire" }).getByRole("button", { name: "Start" })).toBeVisible();
  });

  test("the client answers it one question at a time, from the keyboard", async () => {
    const { client, projectId } = portal;
    await client.goto(formPage(projectId, await formId("Kickoff questionnaire")));
    const page = client.getByRole("dialog", { name: "Kickoff questionnaire" });
    await expect(page.getByRole("heading", { name: "Kickoff questionnaire" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText("2 questions · about 2 min")).toBeVisible();

    await client.keyboard.press("Enter");
    await expect(page.getByText("Question 1 of 2")).toBeVisible();
    await client.keyboard.press("Enter");
    await expect(page.getByText("This one's required")).toBeVisible();
    await client.keyboard.type("Mojo");
    await client.keyboard.press("Enter");
    await expect(page.getByText("Question 2 of 2")).toBeVisible();
    await client.keyboard.press("b");

    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Mojo", { exact: true })).toBeVisible();
    await expect(review.getByText("Large", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Change Company name" }).click();
    await page.getByLabel("Company name").fill("Mojoh");
    await client.keyboard.press("Enter");
    await expect(review.getByText("Mojoh", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Send answers" }).click();
    await expect(page.getByText(/^Thanks, .+\. .+ has your answers\.$/)).toBeVisible();
  });

  test("the team sees the answers", async () => {
    const { owner, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await expect(owner.getByText(/^Answered/)).toBeVisible({ timeout: 15000 });
    await owner.getByText("Kickoff questionnaire").click();
    await expect(owner.getByText("Mojoh")).toBeVisible();
    await expect(owner.getByText("Large", { exact: true })).toBeVisible();
  });

  test("the client changes an answer later, and the team is told", async () => {
    const { owner, client, projectId } = portal;
    await client.goto(`${WEB}/portal/projects/${projectId}`);
    await client.getByRole("button", { name: /Kickoff questionnaire/ }).click();
    await client.getByRole("link", { name: "Edit answers" }).click();
    const review = client.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Mojoh", { exact: true })).toBeVisible({ timeout: 15000 });
    await review.getByRole("button", { name: "Change Company name" }).click();
    await client.getByLabel("Company name").fill("Mojoh Coffee Co");
    await client.keyboard.press("Enter");
    await review.getByRole("button", { name: "Send changes" }).click();
    await expect(client.getByText("Your changes were sent")).toBeVisible();
    await client.getByRole("link", { name: "Back to the project" }).click();
    await client.getByRole("button", { name: /Kickoff questionnaire/ }).click();
    await expect(client.getByText("Mojoh Coffee Co")).toBeVisible();

    await expect
      .poll(async () => {
        const res: APIResponse = await owner.request.get(`${API}/notifications?limit=20`);
        const body: { data: { title: string }[] } = await res.json();
        return body.data.some((n) => n.title.endsWith('updated their answers to "Kickoff questionnaire"'));
      }, { timeout: 10000 })
      .toBe(true);

    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await expect(owner.getByText(/^Answered .* · updated /)).toBeVisible({ timeout: 15000 });
    await owner.getByText("Kickoff questionnaire").click();
    await expect(owner.getByText("Mojoh Coffee Co")).toBeVisible();

    await owner.getByRole("button", { name: "Show earlier answers" }).click();
    const change = owner.locator("div").filter({ has: owner.getByText("Before", { exact: true }) }).last();
    await expect(change.getByText("Mojoh", { exact: true })).toBeVisible();
    await expect(change.getByText("Mojoh Coffee Co")).toBeVisible();
  });

  test("answering and changing answers both show on the project timeline", async () => {
    const { owner, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=updates`);
    const entries = owner.getByTestId("activity-entry");
    await expect(entries.filter({ hasText: "answered Kickoff questionnaire" })).toBeVisible({ timeout: 15000 });
    await expect(
      entries.filter({ hasText: "changed their answers to Kickoff questionnaire" }).filter({ hasText: "Company name" }),
    ).toBeVisible();
  });

  test("only the team can see earlier answers", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const list: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const forms: { id: string; title: string }[] = await list.json();
    const kickoff: { id: string } | undefined = forms.find((f) => f.title === "Kickoff questionnaire");
    const asClient: APIResponse = await client.request.get(`${API}/forms/${kickoff?.id}/revisions`);
    expect(asClient.status()).toBe(403);
    const asOwner: APIResponse = await owner.request.get(`${API}/forms/${kickoff?.id}/revisions`, { headers: ownerHeaders });
    const body: { revisions: { answers: Record<string, string> }[] } = await asOwner.json();
    expect(body.revisions.map((r) => r.answers.f1)).toEqual(["Mojoh", "Mojoh Coffee Co"]);
  });

  test("long answers fit: 15 paragraphs of 10,000 characters", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const created: APIResponse = await owner.request.post(`${API}/forms`, {
      headers: ownerHeaders,
      data: {
        projectId,
        title: "Long brief",
        fields: Array.from({ length: 15 }, (_: unknown, i: number) => ({
          label: `Section ${i + 1}`,
          type: "textarea",
          required: true,
        })),
      },
    });
    expect(created.status()).toBe(201);
    const form: { id: string } = await created.json();

    const answers: Record<string, string> = Object.fromEntries(
      Array.from({ length: 15 }, (_: unknown, i: number) => [`f${i + 1}`, "é".repeat(10000)]),
    );
    const sent: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
      data: { answers },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(client.context()) },
    });
    expect(sent.status()).toBe(200);
  });

  test("the client answers a file question by uploading, and the team downloads it", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const created: APIResponse = await owner.request.post(`${API}/forms`, {
      headers: ownerHeaders,
      data: { projectId, title: "Logo handover", fields: [{ label: "Current logo", type: "file", required: true }] },
    });
    expect(created.status()).toBe(201);
    const handover: { id: string } = await created.json();

    await client.goto(formPage(projectId, handover.id));
    const page = client.getByRole("dialog", { name: "Logo handover" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    // Picking a second file replaces the first, which shouldn't linger in the project's files.
    await page.getByLabel("Current logo").setInputFiles({
      name: "logo-draft.png",
      mimeType: "image/png",
      buffer: Buffer.from("first try"),
    });
    await expect(page.getByText("logo-draft.png")).toBeVisible();
    await page.getByLabel("Current logo").setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: Buffer.from("not really a png"),
    });
    await expect(page.getByText("logo.png")).toBeVisible();
    await expect(page.getByText("logo-draft.png")).toHaveCount(0);
    await page.getByRole("button", { name: "OK" }).click();
    await page.getByRole("region", { name: "Review your answers" }).getByRole("button", { name: "Send answers" }).click();
    await expect(page.getByText(/has your answers\.$/)).toBeVisible();

    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await owner.getByText("Logo handover").click();
    const download = owner.waitForEvent("download");
    await owner.getByRole("button", { name: "logo.png" }).click();
    expect((await download).suggestedFilename()).toBe("logo.png");

    await expect
      .poll(async () => {
        const res: APIResponse = await owner.request.get(`${API}/files/project/${projectId}?limit=100`, {
          headers: ownerHeaders,
        });
        const body: { data: { filename: string }[] } = await res.json();
        return body.data.map((f) => f.filename).filter((n) => n.startsWith("logo"));
      }, { timeout: 10000 })
      .toEqual(["logo.png"]);
  });

  test("when the team deletes a file the answers use, the client has to upload a new one", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const list: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const forms: { id: string; title: string; answers: Record<string, string> }[] = await list.json();
    const handover = forms.find((f) => f.title === "Logo handover");
    const fileId: string = handover?.answers.f1 ?? "";
    const removed: APIResponse = await owner.request.delete(`${API}/files/${fileId}`, { headers: ownerHeaders });
    expect(removed.ok()).toBe(true);

    const resent: APIResponse = await client.request.post(`${API}/forms/${handover?.id}/submit`, {
      data: { answers: { f1: fileId } },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(client.context()) },
    });
    expect(resent.status()).toBe(400);
    expect((await resent.json()).message).toBe('The file for "Current logo" was removed. Upload it again');

    await client.goto(`${WEB}/portal/projects/${projectId}`);
    await client.getByRole("button", { name: /Logo handover/ }).click();
    await expect(client.getByText("File removed")).toBeVisible({ timeout: 15000 });
    await client.getByRole("link", { name: "Edit answers" }).click();
    const review = client.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Skipped")).toBeVisible({ timeout: 15000 });
    await review.getByRole("button", { name: "Send changes" }).click();
    await expect(client.getByText("This one's required")).toBeVisible();
    await expect(client.getByLabel("Current logo")).toBeAttached();
  });

  test("a file answer must be one the client uploaded to the project", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const created: APIResponse = await owner.request.post(`${API}/forms`, {
      headers: ownerHeaders,
      data: { projectId, title: "Contract scan", fields: [{ label: "Signed contract", type: "file", required: true }] },
    });
    const form: { id: string } = await created.json();
    const sent: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
      data: { answers: { f1: "made-up-file-id" } },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(client.context()) },
    });
    expect(sent.status()).toBe(400);
  });

  test("a client can discard a form upload, but not a file they shared from the Files tab", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(client.context()) };
    const upload = async (name: string, forForm: boolean): Promise<string> => {
      const res: APIResponse = await client.request.post(
        `${API}/files/upload/mine?projectId=${projectId}${forForm ? "&forForm=true" : ""}`,
        { headers, multipart: { file: { name, mimeType: "text/plain", buffer: Buffer.from(name) } } },
      );
      expect(res.ok()).toBe(true);
      return ((await res.json()) as { id: string }).id;
    };

    const shared: string = await upload("shared-notes.txt", false);
    const refused: APIResponse = await client.request.delete(`${API}/forms/uploads/${shared}`, { headers });
    expect(refused.status()).toBe(404);
    const files: APIResponse = await owner.request.get(`${API}/files/project/${projectId}?limit=100`, {
      headers: ownerHeaders,
    });
    const body: { data: { id: string }[] } = await files.json();
    expect(body.data.some((f: { id: string }) => f.id === shared)).toBe(true);

    const draft: string = await upload("form-draft.txt", true);
    const discarded: APIResponse = await client.request.delete(`${API}/forms/uploads/${draft}`, { headers });
    expect(discarded.status()).toBe(204);
  });

  test("answers sent from a version of the form someone else has since answered are refused", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(client.context()) };
    const created: APIResponse = await owner.request.post(`${API}/forms`, {
      headers: ownerHeaders,
      data: { projectId, title: "Budget check", fields: [{ label: "Budget", type: "text", required: false }] },
    });
    const form: { id: string; updatedAt: string } = await created.json();

    const first: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
      data: { answers: { f1: "Large" }, basedOn: form.updatedAt },
      headers,
    });
    expect(first.status()).toBe(200);
    // A second tab, opened before the first answers were sent.
    const stale: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
      data: { answers: { f1: "" }, basedOn: form.updatedAt },
      headers,
    });
    expect(stale.status()).toBe(409);
  });

  test("an optional question can be skipped, and shows as skipped", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const id: string = await createForm("Nice to know", [
      { label: "Favourite colour", type: "text", required: false },
      { label: "Anything else?", type: "textarea", required: false },
    ]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Nice to know" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByText("Question 2 of 2")).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Skipped")).toHaveCount(2);
    await review.getByRole("button", { name: "Send answers" }).click();
    await expect(page.getByText(/has your answers\.$/)).toBeVisible();

    const list: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const forms: { id: string; submittedAt: string | null }[] = await list.json();
    expect(forms.find((f: { id: string }) => f.id === id)?.submittedAt).toBeTruthy();
  });

  test("a refresh picks up where the client was", async () => {
    const { client, projectId } = portal;
    const id: string = await createForm("Refresh check", [
      { label: "First thing", type: "text", required: true },
      { label: "Second thing", type: "text", required: true },
    ]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Refresh check" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("First thing").fill("Kept");
    await page.getByRole("button", { name: "OK" }).click();
    await expect(page.getByText("Question 2 of 2")).toBeVisible();

    await client.reload();
    await expect(page.getByText("Question 2 of 2")).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByLabel("First thing")).toHaveValue("Kept");
  });

  test("Close leaves without keeping anything", async () => {
    const { client, projectId } = portal;
    const id: string = await createForm("Close check", [{ label: "Only thing", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Close check" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Only thing").fill("Dropped");
    await page.getByRole("link", { name: "Close" }).click();
    await client.waitForURL(`${WEB}/portal/projects/${projectId}`);

    await client.goto(formPage(projectId, id));
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await expect(page.getByLabel("Only thing")).toHaveValue("");
  });

  test("a choice question with more options than letters", async () => {
    const { client, projectId } = portal;
    const options: string[] = Array.from({ length: 30 }, (_: unknown, i: number) => `Option ${i + 1}`);
    const id: string = await createForm("Long list", [{ label: "Pick one", type: "select", required: true, options }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Long list" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByRole("radio", { name: "Option 30" }).click();
    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Option 30", { exact: true })).toBeVisible();
  });

  test("the team previewing as a client can step through but not send", async () => {
    const { owner, client, projectId } = portal;
    const id: string = await createForm("Preview check", [{ label: "Anything", type: "text", required: false }]);
    const me: APIResponse = await client.request.get(`${API}/auth/get-session`);
    const clientId: string = ((await me.json()) as { user: { id: string } }).user.id;
    await owner.goto(`${formPage(projectId, id)}?previewAs=${clientId}`);
    const page = owner.getByRole("dialog", { name: "Preview check" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await expect(page.getByLabel("Anything")).toBeDisabled();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByRole("region", { name: "Review your answers" }).getByRole("button", { name: "Send answers" })).toBeDisabled();
    await owner.evaluate(() => window.sessionStorage.removeItem("atrium:previewAs"));
  });

  test("someone else's answers arrive while the client is on review", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(client.context()) };
    const id: string = await createForm("Size check", [{ label: "Team size", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Size check" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Team size").fill("Large");
    await page.getByRole("button", { name: "OK" }).click();
    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Large", { exact: true })).toBeVisible();

    // Another client on the project answers first.
    const list: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const opened: { updatedAt: string } | undefined = ((await list.json()) as { id: string; updatedAt: string }[]).find(
      (f: { id: string }) => f.id === id,
    );
    const first: APIResponse = await client.request.post(`${API}/forms/${id}/submit`, {
      data: { answers: { f1: "Small" }, basedOn: opened?.updatedAt },
      headers,
    });
    expect(first.status()).toBe(200);

    await review.getByRole("button", { name: "Send answers" }).click();
    await expect(
      review.getByText("Someone else on your project sent answers to this just now. Sending yours will replace them."),
    ).toBeVisible();
    await expect(review.getByText("Large", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: "See their answers" }).click();
    await expect(review.getByText("Small", { exact: true })).toBeVisible();
    await review.getByRole("button", { name: /^Send/ }).click();
    await expect(page.getByText(/has your answers\.$|Your changes were sent/)).toBeVisible();

    const after: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const saved: { answers: Record<string, string> } | undefined = (
      (await after.json()) as { id: string; answers: Record<string, string> }[]
    ).find((f: { id: string }) => f.id === id);
    expect(saved?.answers.f1).toBe("Large");
  });

  test("a draft resumed after someone else answered still gets the warning", async () => {
    const { client, projectId } = portal;
    const headers: Record<string, string> = { "x-csrf-token": await getCsrfTokenFromContext(client.context()) };
    const id: string = await createForm("Resume check", [{ label: "Colour", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Resume check" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Colour").fill("Teal");
    await page.getByRole("button", { name: "OK" }).click();
    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByText("Teal", { exact: true })).toBeVisible();

    await client.reload();
    await expect(review.getByText("Teal", { exact: true })).toBeVisible({ timeout: 15000 });
    const sent: APIResponse = await client.request.post(`${API}/forms/${id}/submit`, {
      data: { answers: { f1: "Red" } },
      headers,
    });
    expect(sent.status()).toBe(200);
    await review.getByRole("button", { name: "Send answers" }).click();
    await expect(review.getByText(/Sending yours will replace them/)).toBeVisible();
  });

  test("Close discards an upload that wasn't sent", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const id: string = await createForm("Close upload", [{ label: "Brief", type: "file", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Close upload" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Brief").setInputFiles({ name: "abandoned-brief.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await expect(page.getByText("abandoned-brief.txt")).toBeVisible();
    await page.getByRole("link", { name: "Close" }).click();
    await client.waitForURL(`${WEB}/portal/projects/${projectId}`);

    await expect
      .poll(async () => {
        const res: APIResponse = await owner.request.get(`${API}/files/project/${projectId}?limit=100`, { headers: ownerHeaders });
        const body: { data: { filename: string }[] } = await res.json();
        return body.data.some((f: { filename: string }) => f.filename === "abandoned-brief.txt");
      }, { timeout: 10000 })
      .toBe(false);
  });

  test("an upload still running blocks Skip and Back, and Close discards it once it lands", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const id: string = await createForm("Slow upload", [{ label: "Moodboard", type: "file", required: false }]);
    let release: () => void = () => {};
    const gate: Promise<void> = new Promise<void>((resolve: () => void) => {
      release = resolve;
    });
    await client.route("**/api/files/upload/mine**", async (route) => {
      await gate;
      await route.continue();
    });
    try {
      await client.goto(formPage(projectId, id));
      const page = client.getByRole("dialog", { name: "Slow upload" });
      await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
      await page.getByLabel("Moodboard").setInputFiles({ name: "late-moodboard.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
      await expect(page.getByText("Uploading…")).toBeVisible();
      await expect(page.getByRole("button", { name: "Skip" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Back" })).toBeDisabled();
      await page.getByRole("link", { name: "Close" }).click();
      await client.waitForURL(`${WEB}/portal/projects/${projectId}`);
      release();
      await expect
        .poll(async () => {
          const res: APIResponse = await owner.request.get(`${API}/files/project/${projectId}?limit=100`, { headers: ownerHeaders });
          const body: { data: { filename: string }[] } = await res.json();
          return body.data.some((f: { filename: string }) => f.filename === "late-moodboard.txt");
        }, { timeout: 10000, intervals: [1000] })
        .toBe(false);
    } finally {
      release();
      await client.unroute("**/api/files/upload/mine**");
    }
  });

  test("a form deleted while the client is on review says it was removed", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const id: string = await createForm("Gone soon", [{ label: "Anything", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Gone soon" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Anything").fill("Hello");
    await page.getByRole("button", { name: "OK" }).click();
    const removed: APIResponse = await owner.request.delete(`${API}/forms/${id}`, { headers: ownerHeaders });
    expect(removed.status()).toBe(204);
    await page.getByRole("region", { name: "Review your answers" }).getByRole("button", { name: "Send answers" }).click();
    await expect(client.getByRole("heading", { name: /^This form was removed by / })).toBeVisible();
  });

  test("Enter on the focused choice picks it", async () => {
    const { client, projectId } = portal;
    const id: string = await createForm("Enter pick", [
      { label: "Size", type: "select", required: true, options: ["Small", "Large"] },
    ]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Enter pick" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await expect(page.getByRole("radio", { name: "Small" })).toBeFocused();
    await client.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Review your answers" }).getByText("Small", { exact: true })).toBeVisible();
  });

  test("a double Enter on the last question stops at the review", async () => {
    const { client, projectId } = portal;
    const id: string = await createForm("Double enter", [{ label: "Name", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const page = client.getByRole("dialog", { name: "Double enter" });
    await page.getByRole("button", { name: "Start" }).click({ timeout: 15000 });
    await page.getByLabel("Name").fill("Greg");
    await client.keyboard.press("Enter");
    await client.keyboard.press("Enter");
    const review = page.getByRole("region", { name: "Review your answers" });
    await expect(review.getByRole("button", { name: "Send answers" })).toBeVisible();
    await client.waitForTimeout(500);
    await expect(page.getByText(/has your answers\.$/)).toHaveCount(0);
  });

  test("keyboard hints show with a keyboard, not on a touch phone", async ({ browser }) => {
    const { client, projectId } = portal;
    const id: string = await createForm("Hint check", [{ label: "Name", type: "text", required: true }]);
    await client.goto(formPage(projectId, id));
    const desk = client.getByRole("dialog", { name: "Hint check" });
    await expect(desk.getByText("press Enter ↵")).toBeVisible({ timeout: 15000 });

    const phone: BrowserContext = await browser.newContext({
      storageState: await client.context().storageState(),
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      const page: Page = await phone.newPage();
      await page.goto(formPage(projectId, id));
      const dialog = page.getByRole("dialog", { name: "Hint check" });
      await expect(dialog.getByRole("button", { name: "Start" })).toBeVisible({ timeout: 15000 });
      await expect(dialog.getByText("press Enter ↵")).toBeHidden();
      await dialog.getByRole("button", { name: "Start" }).click();
      await expect(dialog.getByText("Question 1 of 1")).toBeVisible();
      await expect(dialog.getByText("press Enter ↵")).toBeHidden();
    } finally {
      await phone.close();
    }
  });

  test("forms sit on the client's project page, with no Forms tab", async () => {
    const { client, projectId } = portal;
    await client.goto(`${WEB}/portal/projects/${projectId}`);
    await expect(client.getByRole("button", { name: "Updates", exact: true })).toBeVisible({ timeout: 15000 });
    await expect(client.getByRole("button", { name: "Forms", exact: true })).toHaveCount(0);
    await expect(client.getByRole("button", { name: /Kickoff questionnaire/ })).toBeVisible();
  });

  test("an archived project's forms can't be answered", async () => {
    const { owner, ownerHeaders, client, projectId } = portal;
    const created: APIResponse = await owner.request.post(`${API}/forms`, {
      headers: ownerHeaders,
      data: { projectId, title: "Wrap-up survey", fields: [{ label: "How did it go?", type: "text", required: true }] },
    });
    const form: { id: string } = await created.json();
    const archived: APIResponse = await owner.request.post(`${API}/projects/${projectId}/archive`, { headers: ownerHeaders });
    expect(archived.ok()).toBe(true);
    try {
      await client.goto(formPage(projectId, form.id));
      await expect(client.getByText("This project is closed")).toBeVisible({ timeout: 15000 });
      const sent: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
        data: { answers: { f1: "Great" } },
        headers: { "x-csrf-token": await getCsrfTokenFromContext(client.context()) },
      });
      expect(sent.status()).toBe(400);
      expect((await sent.json()).message).toBe("This project is archived");
    } finally {
      await owner.request.post(`${API}/projects/${projectId}/unarchive`, { headers: ownerHeaders });
    }
  });
});
