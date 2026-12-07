import { test, expect } from "@playwright/test";

const WEB_URL = "http://localhost:3000";

/**
 * Browser error reporting must be decided by the running server, not baked
 * into the build: the published image is built with the hosted Sentry values,
 * and a self-hosted install has to stay opt-in (issue #131). The e2e servers
 * run without SENTRY_ENABLED, like a self-hosted container.
 */
test.describe("Self-hosted error reporting", () => {
  for (const path of ["/login", "/dashboard"]) {
    test(`${path} is not marked as always reporting`, async ({ page }) => {
      await page.goto(`${WEB_URL}${path}`);
      await expect(page.locator("body")).toBeVisible();
      await expect(page.locator("html")).not.toHaveAttribute("data-sentry-enabled", /.*/);
    });
  }
});
