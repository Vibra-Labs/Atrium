import { test, expect } from "@playwright/test";
import type { APIResponse, Locator, Response, Route } from "@playwright/test";
import { createPortalClientProject } from "./helpers";
import type { PortalClientProject } from "./helpers";

const API: string = "http://localhost:3001/api";
const WEB_URL: string = "http://localhost:3000";

interface UpdateItem {
  content: string;
}

test.describe("Portal quick reply", () => {
  test("client replies to an update from the inline box", async ({ browser }) => {
    test.setTimeout(120000);
    const ctx: PortalClientProject = await createPortalClientProject(browser, "quick-reply", `Quick Reply ${Date.now()}`);
    try {
      const agencyRes: APIResponse = await ctx.owner.request.post(`${API}/updates?projectId=${ctx.projectId}`, {
        data: { content: "Homepage draft is ready" },
        headers: ctx.ownerHeaders,
      });
      expect(agencyRes.ok()).toBe(true);

      await ctx.client.goto(`${WEB_URL}/portal/projects/${ctx.projectId}`);
      await expect(ctx.client.locator("p", { hasText: "Homepage draft is ready" }).first()).toBeVisible({
        timeout: 15000,
      });

      const reply: string = `Looks great, thanks ${Date.now()}`;
      const box: Locator = ctx.client.locator("#portal-quick-reply");
      await box.fill(reply);
      const posted: Promise<Response> = ctx.client.waitForResponse(
        (res: Response): boolean => res.url().includes("/api/updates") && res.request().method() === "POST",
      );
      await box.press("Enter");
      expect((await posted).status()).toBe(201);

      await expect(ctx.client.getByText("Reply sent")).toBeVisible();
      await expect(ctx.client.locator("p", { hasText: reply }).first()).toBeVisible({ timeout: 10000 });
      await expect(box).toHaveValue("");

      // Safari's IME-confirming Enter: isComposing is false but keyCode is 229.
      await box.fill("half-typed");
      await box.evaluate((el: HTMLElement): void => {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true }));
      });
      await ctx.client.waitForTimeout(500);
      await expect(box).toHaveValue("half-typed");
      const listRes: APIResponse = await ctx.owner.request.get(`${API}/updates/project/${ctx.projectId}?limit=50`);
      const list: { data: UpdateItem[] } = await listRes.json();
      expect(list.data.some((u: UpdateItem): boolean => u.content === "half-typed")).toBe(false);

      // Text typed while a reply is in flight survives the reply finishing.
      let release: () => void = (): void => {};
      const held: Promise<void> = new Promise<void>((resolve: () => void): void => {
        release = resolve;
      });
      await ctx.client.route(`**/api/updates?projectId=${ctx.projectId}`, async (route: Route): Promise<void> => {
        await held;
        await route.continue();
      });
      await box.fill("First message");
      await box.press("Enter");
      await box.fill("Second message, still typing");
      release();
      await expect(ctx.client.locator("p", { hasText: "First message" }).first()).toBeVisible({ timeout: 10000 });
      await expect(box).toHaveValue("Second message, still typing");
    } finally {
      await ctx.close();
    }
  });

  test("a reply sent from page 2 shows on page 1, and a double Enter posts once", async ({ browser }) => {
    test.setTimeout(120000);
    const ctx: PortalClientProject = await createPortalClientProject(browser, "quick-reply-page", `Quick Reply Paging ${Date.now()}`);
    try {
      // 11 updates at 10 per page puts the timeline on two pages.
      for (let i: number = 1; i <= 11; i++) {
        const res: APIResponse = await ctx.owner.request.post(`${API}/updates?projectId=${ctx.projectId}`, {
          data: { content: `Agency update ${i}` },
          headers: ctx.ownerHeaders,
        });
        expect(res.ok()).toBe(true);
      }

      await ctx.client.goto(`${WEB_URL}/portal/projects/${ctx.projectId}`);
      const pageOne: Locator = ctx.client.getByText("Page 1 of 2");
      await expect(pageOne).toBeVisible({ timeout: 15000 });
      await pageOne.locator("xpath=following-sibling::button").click();
      await expect(ctx.client.getByText("Page 2 of 2")).toBeVisible();

      const reply: string = `Reply from page two ${Date.now()}`;
      const box: Locator = ctx.client.locator("#portal-quick-reply");
      await box.fill(reply);
      // Two Enters in the same tick, before React can re-render between them.
      await box.evaluate((el: HTMLElement): void => {
        for (let i: number = 0; i < 2; i++) {
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        }
      });

      await expect(ctx.client.getByText(/Page 1 of \d+/)).toBeVisible({ timeout: 10000 });
      await expect(ctx.client.locator("p", { hasText: reply }).first()).toBeVisible({ timeout: 10000 });

      const listRes: APIResponse = await ctx.owner.request.get(`${API}/updates/project/${ctx.projectId}?limit=50`);
      expect(listRes.ok()).toBe(true);
      const list: { data: UpdateItem[] } = await listRes.json();
      expect(list.data.filter((u: UpdateItem): boolean => u.content === reply)).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });
});
