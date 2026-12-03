import { test, expect } from "@playwright/test";
import { createPortalClientProject, getCsrfTokenFromContext } from "./helpers";
import type { PortalClientProject } from "./helpers";
import type { APIResponse } from "@playwright/test";

const API = "http://localhost:3001/api";
const WEB = "http://localhost:3000";

test.describe.serial("Project forms", () => {
  let portal: PortalClientProject;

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
      .toBe(`/portal/projects/${portal.projectId}?tab=forms`);
  });

  test("the client answers it in the portal, once", async () => {
    const { client, projectId } = portal;
    await client.goto(`${WEB}/portal/projects/${projectId}?tab=forms`);
    await expect(client.getByRole("heading", { name: "Kickoff questionnaire" })).toBeVisible({ timeout: 15000 });

    await client.getByRole("button", { name: "Send answers" }).click();
    await expect(client.getByText('"Company name" is required')).toBeVisible();

    await client.getByLabel("Company name").fill("Mojoh");
    await client.getByLabel("Budget").selectOption("Large");
    await client.getByRole("button", { name: "Send answers" }).click();
    await expect(client.getByText("Thanks, your answers were sent")).toBeVisible();
    await expect(client.getByRole("button", { name: "Send answers" })).toHaveCount(0);

    const forms: APIResponse = await client.request.get(`${API}/forms/mine/${projectId}`);
    const [form]: { id: string }[] = await forms.json();
    const again: APIResponse = await client.request.post(`${API}/forms/${form.id}/submit`, {
      data: { answers: { f1: "Someone else" } },
      headers: { "x-csrf-token": await getCsrfTokenFromContext(client.context()) },
    });
    expect(again.status()).toBe(409);
  });

  test("the team sees the answers", async () => {
    const { owner, projectId } = portal;
    await owner.goto(`${WEB}/dashboard/projects/${projectId}?tab=forms`);
    await expect(owner.getByText(/^Answered/)).toBeVisible({ timeout: 15000 });
    await owner.getByText("Kickoff questionnaire").click();
    await expect(owner.getByText("Mojoh")).toBeVisible();
    await expect(owner.getByText("Large", { exact: true })).toBeVisible();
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
});
