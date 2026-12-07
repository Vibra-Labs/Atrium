import { test, expect } from "@playwright/test";
import { createPortalClientProject } from "./helpers";

const API = "http://localhost:3001/api";
const WEB_URL = "http://localhost:3000";

test.describe("Portal quick reply", () => {
  test("client replies to an update from the inline box", async ({ browser }) => {
    test.setTimeout(120000);
    const ctx = await createPortalClientProject(browser, "quick-reply", `Quick Reply ${Date.now()}`);
    try {
      const agencyRes = await ctx.owner.request.post(`${API}/updates?projectId=${ctx.projectId}`, {
        data: { content: "Homepage draft is ready" },
        headers: ctx.ownerHeaders,
      });
      expect(agencyRes.ok()).toBe(true);

      await ctx.client.goto(`${WEB_URL}/portal/projects/${ctx.projectId}`);
      await expect(ctx.client.locator("p", { hasText: "Homepage draft is ready" }).first()).toBeVisible({
        timeout: 15000,
      });

      const reply = `Looks great, thanks ${Date.now()}`;
      const box = ctx.client.locator("#portal-quick-reply");
      await box.fill(reply);
      const posted = ctx.client.waitForResponse(
        (res) => res.url().includes("/api/updates") && res.request().method() === "POST",
      );
      await box.press("Enter");
      expect((await posted).status()).toBe(201);

      await expect(ctx.client.getByText("Reply sent")).toBeVisible();
      await expect(ctx.client.locator("p", { hasText: reply }).first()).toBeVisible({ timeout: 10000 });
      await expect(box).toHaveValue("");
    } finally {
      await ctx.close();
    }
  });

  test("a reply sent from page 2 shows on page 1, and a double Enter posts once", async ({ browser }) => {
    test.setTimeout(120000);
    const ctx = await createPortalClientProject(browser, "quick-reply-page", `Quick Reply Paging ${Date.now()}`);
    try {
      // 11 updates at 10 per page puts the timeline on two pages.
      for (let i = 1; i <= 11; i++) {
        const res = await ctx.owner.request.post(`${API}/updates?projectId=${ctx.projectId}`, {
          data: { content: `Agency update ${i}` },
          headers: ctx.ownerHeaders,
        });
        expect(res.ok()).toBe(true);
      }

      await ctx.client.goto(`${WEB_URL}/portal/projects/${ctx.projectId}`);
      const pageOne = ctx.client.getByText("Page 1 of 2");
      await expect(pageOne).toBeVisible({ timeout: 15000 });
      await pageOne.locator("xpath=following-sibling::button").click();
      await expect(ctx.client.getByText("Page 2 of 2")).toBeVisible();

      const reply = `Reply from page two ${Date.now()}`;
      const box = ctx.client.locator("#portal-quick-reply");
      await box.fill(reply);
      // Two Enters in the same tick, before React can re-render between them.
      await box.evaluate((el) => {
        for (let i = 0; i < 2; i++) {
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        }
      });

      await expect(ctx.client.getByText(/Page 1 of \d+/)).toBeVisible({ timeout: 10000 });
      await expect(ctx.client.locator("p", { hasText: reply }).first()).toBeVisible({ timeout: 10000 });

      const listRes = await ctx.owner.request.get(`${API}/updates/project/${ctx.projectId}?limit=50`);
      expect(listRes.ok()).toBe(true);
      const list: { data: { content: string }[] } = await listRes.json();
      expect(list.data.filter((u) => u.content === reply)).toHaveLength(1);
    } finally {
      await ctx.close();
    }
  });
});
