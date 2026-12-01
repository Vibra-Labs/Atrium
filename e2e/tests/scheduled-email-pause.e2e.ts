import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import type { Member } from "@prisma/client";
import { createOwner, withDb } from "./helpers";

test("a paused owner sees why, and turning an email on resumes it", async ({ browser }) => {
  const { context, page, email }: { context: BrowserContext; page: Page; email: string } = await createOwner(
    browser,
    "pause",
  );
  await withDb((prisma) =>
    prisma.member.updateMany({
      where: { user: { email }, role: "owner" },
      data: {
        mondayDigest: false,
        weeklyUpdateReminders: false,
        scheduledEmailsPausedAt: new Date("2026-11-01T00:00:00Z"),
      },
    }),
  );

  await page.goto("/dashboard/settings/account#notifications");
  await expect(page.getByText(/paused on .+ because you hadn't used Atrium in a month/i)).toBeVisible({ timeout: 15000 });

  await page.getByRole("checkbox", { name: /monday digest/i }).check();
  await expect(page.getByText("Monday digest turned on")).toBeVisible();
  await expect(page.getByText(/hadn't used Atrium in a month/i)).toHaveCount(0);

  const row: Member = await withDb((prisma) =>
    prisma.member.findFirstOrThrow({ where: { user: { email }, role: "owner" } }),
  );
  expect(row.scheduledEmailsPausedAt).toBeNull();
  await context.close();
});
