import { test, expect } from "@playwright/test";
import { createPortalClientProject } from "./helpers";
import type { PortalClientProject } from "./helpers";
import type { APIResponse } from "@playwright/test";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

interface FormSummary {
  id: string;
  title: string;
  fields: { label: string }[];
}

test.describe.serial("Form templates", () => {
  let portal: PortalClientProject;

  test.beforeAll(async ({ browser }) => {
    portal = await createPortalClientProject(browser, "form-templates", "Form Templates E2E");
  });

  test.afterAll(async () => {
    await portal?.close();
  });

  test("templates live in Settings, not the sidebar", async () => {
    const { owner } = portal;
    await owner.goto(`${WEB}/dashboard/settings`);
    await expect(owner.getByRole("link", { name: "Forms", exact: true })).toHaveCount(0);
    await owner.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Projects and contacts" }).click();
    await owner.getByRole("main").getByRole("link", { name: /^Form templates/ }).click();
    await expect(owner.getByRole("heading", { name: "Form templates" })).toBeVisible({ timeout: 15000 });
  });

  test("the team builds a template for the workspace", async () => {
    const { owner } = portal;
    await owner.goto(`${WEB}/dashboard/settings/forms`);
    await expect(owner.getByRole("heading", { name: "Form templates" })).toBeVisible({ timeout: 15000 });

    await owner.getByRole("button", { name: "New template" }).click();
    await owner.getByLabel("Form title").fill("Brand intake");
    await owner.getByLabel("Question 1", { exact: true }).fill("Company name");
    await owner.getByRole("button", { name: "Add question" }).click();
    await owner.getByLabel("Question 2", { exact: true }).fill("Old logo files");
    await owner.getByRole("button", { name: "Create template" }).click();

    await expect(owner.getByText("Template created")).toBeVisible();
    await expect(owner.getByText("Brand intake")).toBeVisible();
    await expect(owner.getByText(/^2 questions/)).toBeVisible();
  });

  test("a template is tailored for a project before it's sent", async () => {
    const { owner, client, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await expect(owner.getByTestId("project-tab-forms")).toHaveAttribute("aria-selected", "true", { timeout: 15000 });

    await owner.getByRole("button", { name: "Use a template" }).click();
    await owner.getByLabel("Template").selectOption({ label: "Brand intake" });
    await expect(owner.getByLabel("Form title")).toHaveValue("Brand intake");
    await expect(owner.getByLabel("Question 1", { exact: true })).toHaveValue("Company name");

    await owner.getByLabel("Remove question 2").click();
    await owner.getByRole("button", { name: "Add question" }).click();
    await owner.getByLabel("Question 2", { exact: true }).fill("Launch date");
    await owner.getByLabel("Answer type for question 2").selectOption("date");
    await owner.getByRole("button", { name: "Create form" }).click();
    await expect(owner.getByText("Form sent to the client")).toBeVisible();

    // The client opens it from the project page and gets the tailored questions, one at a time.
    await client.goto(`${WEB}/portal/projects/${projectId}`);
    const card = client.getByRole("region", { name: "Brand intake" });
    await expect(card.getByText("2 questions · about 2 min")).toBeVisible({ timeout: 15000 });
    await card.getByRole("link", { name: "Start" }).click();
    const form = client.getByRole("dialog", { name: "Brand intake" });
    await form.getByRole("button", { name: "Start" }).click();
    await form.getByLabel("Company name").fill("Mojoh");
    await form.getByRole("button", { name: "OK" }).click();
    await expect(form.getByLabel("Launch date")).toBeVisible();
    await expect(client.getByText("Old logo files")).toHaveCount(0);
  });

  test("editing the template doesn't change a form already sent", async () => {
    const { owner, ownerHeaders, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/settings/forms`);
    await owner.getByLabel("Edit Brand intake").click();
    await owner.getByLabel("Form title").fill("Brand intake v2");
    await owner.getByRole("button", { name: "Save template" }).click();
    await expect(owner.getByText("Template saved")).toBeVisible();
    await expect(owner.getByText("Brand intake v2")).toBeVisible();

    const res: APIResponse = await owner.request.get(`${API}/forms/project/${projectId}`, { headers: ownerHeaders });
    const forms: FormSummary[] = await res.json();
    expect(forms.map((f: FormSummary) => f.title)).toEqual(["Brand intake"]);
    expect(forms[0].fields.map((f) => f.label)).toEqual(["Company name", "Launch date"]);
  });

  test("a project's form can be saved as a template", async () => {
    const { owner, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await owner.getByRole("button", { name: "Save as template" }).click();
    await expect(owner.getByText("Saved as a template")).toBeVisible();

    await owner.goto(`${WEB}/dashboard/settings/forms`);
    await expect(owner.getByText("Brand intake", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(owner.getByText("Brand intake v2")).toBeVisible();
  });

  test("clients can't see templates, and an unknown template can't be changed", async () => {
    const { client, owner, ownerHeaders } = portal;
    const asClient: APIResponse = await client.request.get(`${API}/form-templates`);
    expect(asClient.status()).toBe(403);

    const unknown: APIResponse = await owner.request.put(`${API}/form-templates/not-a-template`, {
      headers: ownerHeaders,
      data: { title: "X", fields: [{ label: "Q", type: "text", required: false }] },
    });
    expect(unknown.status()).toBe(404);
  });
});
