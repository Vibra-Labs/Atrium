import { test, expect } from "@playwright/test";
import type { APIRequestContext, APIResponse, BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "fs";
import { getCsrfToken, getPlanFeatures, withDb } from "./helpers";

const WEB = "http://localhost:3000";
const API = "http://localhost:3001/api";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

interface ManifestIcon {
  src: string;
  sizes: string;
  type?: string;
  purpose?: string;
}

interface WebAppManifest {
  name: string;
  short_name: string;
  start_url: string;
  display: string;
  icons: ManifestIcon[];
}

test.describe("Installable web app", () => {
  test("serves an installable manifest without signing in", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    try {
      const res: APIResponse = await context.request.get(`${WEB}/manifest.webmanifest`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("application/manifest+json");

      const manifest = (await res.json()) as WebAppManifest;
      expect(manifest.name).toBe("Atrium");
      expect(manifest.short_name).toBe("Atrium");
      expect(manifest.start_url).toBe("/dashboard");
      expect(manifest.display).toBe("standalone");
      expect(manifest.icons).toContainEqual({ src: "/icon.png", sizes: "512x512", type: "image/png" });
      expect(manifest.icons).toContainEqual({
        src: "/icon-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      });

      for (const path of ["/icon.png", "/icon-maskable.png", "/apple-touch-icon.png", "/offline.html"]) {
        expect((await context.request.get(`${WEB}${path}`)).status(), path).toBe(200);
      }
    } finally {
      await context.close();
    }
  });

  test("pages link the manifest, the Apple icon and light/dark theme colors", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();
    try {
      await page.goto(`${WEB}/login`);
      await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
      await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/apple-touch-icon.png");
      await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute("content", "Atrium");
      await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')).toHaveAttribute(
        "content",
        "#006b68",
      );
      await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')).toHaveAttribute(
        "content",
        "#0a0a0a",
      );
    } finally {
      await context.close();
    }
  });

  test("hides the version label on phones, where it covers content", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({
      storageState: undefined,
      viewport: { width: 390, height: 844 },
    });
    const page: Page = await context.newPage();
    try {
      await page.goto(`${WEB}/login`);
      await expect(page.getByRole("link", { name: /^v(\d+\.\d+\.\d+|Unreleased)$/ })).toBeHidden();
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByRole("link", { name: /^v(\d+\.\d+\.\d+|Unreleased)$/ })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("shows the offline page when a page load fails", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({ storageState: undefined });
    const page: Page = await context.newPage();
    try {
      await page.goto(`${WEB}/login`);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      // The worker only controls pages loaded after it activates.
      await page.reload();
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

      await context.setOffline(true);
      // Offline, the reload itself may report a failed load; the page shown is what counts.
      await page.reload().catch((err: unknown) => console.log("Offline reload reported", err));
      await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("tells iPhone users in Safari to add the app for push notifications", async ({ browser }) => {
    const context: BrowserContext = await browser.newContext({ userAgent: IPHONE_UA });
    // Safari has no PushManager until the app is on the Home Screen.
    await context.addInitScript(() => {
      delete (window as { PushManager?: unknown }).PushManager;
    });
    const page: Page = await context.newPage();
    try {
      await page.goto(`${WEB}/dashboard`);
      await page.getByRole("button", { name: "Notifications" }).first().click();
      await expect(page.getByText("To get push notifications, tap Share, then Add to Home Screen.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Enable push notifications" })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // The sign-in link button shows only with a trusted auth-email channel: in e2e,
  // the server's RESEND_API_KEY (see playwright.config.ts).
  test.describe("sign-in links from the installed iPhone app", () => {
    test("explains that the link opens in Safari", async ({ browser }) => {
      const context: BrowserContext = await browser.newContext({ storageState: undefined, userAgent: IPHONE_UA });
      // Pretend to be launched from the Home Screen.
      await context.addInitScript(() => {
        const real: (query: string) => MediaQueryList = window.matchMedia.bind(window);
        window.matchMedia = (query: string): MediaQueryList =>
          query === "(display-mode: standalone)" ? ({ ...real(query), matches: true } as MediaQueryList) : real(query);
      });
      const page: Page = await context.newPage();
      try {
        await page.goto(`${WEB}/login`);
        await page.getByLabel(/email/i).fill(`pwa-${Date.now()}@example.com`);
        await page.getByRole("button", { name: /email me a sign-in link/i }).click();
        await expect(page.getByRole("heading", { name: /check your email/i })).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("link-opens-in-safari")).toContainText("opens in Safari, not this app");
      } finally {
        await context.close();
      }
    });

    test("says nothing about Safari in a normal browser", async ({ browser }) => {
      const context: BrowserContext = await browser.newContext({ storageState: undefined });
      const page: Page = await context.newPage();
      try {
        await page.goto(`${WEB}/login`);
        await page.getByLabel(/email/i).fill(`pwa-${Date.now()}@example.com`);
        await page.getByRole("button", { name: /email me a sign-in link/i }).click();
        await expect(page.getByRole("heading", { name: /check your email/i })).toBeVisible({ timeout: 15000 });
        await expect(page.getByTestId("link-opens-in-safari")).toHaveCount(0);
      } finally {
        await context.close();
      }
    });
  });

  test.describe("on a workspace's own domain", () => {
    const DOMAIN: string = "portal.pwa-e2e.example.com";
    // Requests arrive as if for the workspace's domain; the middleware derives the custom host from Host.
    const ON_DOMAIN: Record<string, string> = { host: DOMAIN };
    let originalColor: string | null = null;

    /** The RGBA of one pixel of a PNG, read by the browser. */
    async function pixel(page: Page, png: Buffer, x: number, y: number): Promise<number[]> {
      return page.evaluate(
        async ({ data, x, y }: { data: string; x: number; y: number }): Promise<number[]> => {
          const blob: Blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
          const bitmap: ImageBitmap = await createImageBitmap(blob);
          const canvas: OffscreenCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
          ctx.drawImage(bitmap, 0, 0);
          return Array.from(ctx.getImageData(x, y, 1, 1).data);
        },
        { data: png.toString("base64"), x, y },
      );
    }

    /** Whether any pixel of a PNG is the Atrium logo's teal. */
    async function hasTeal(page: Page, png: Buffer): Promise<boolean> {
      return page.evaluate(async (data: string): Promise<boolean> => {
        const blob: Blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
        const bitmap: ImageBitmap = await createImageBitmap(blob);
        const canvas: OffscreenCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        ctx.drawImage(bitmap, 0, 0);
        const px: Uint8ClampedArray = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        for (let i: number = 0; i < px.length; i += 4) {
          if (px[i] < 80 && px[i + 1] > 80 && px[i + 2] > 80) return true;
        }
        return false;
      }, png.toString("base64"));
    }

    /** Where an icon URL with no or an old version is sent: the current version, never Atrium's icon. */
    async function currentIconUrl(request: APIRequestContext, query: string): Promise<string> {
      const res: APIResponse = await request.get(`${WEB}/app-icon?${query}&v=old`, { headers: ON_DOMAIN, maxRedirects: 0 });
      expect(res.status(), query).toBe(307);
      const location: string = res.headers()["location"];
      expect(location).toMatch(/^\/app-icon\?.*&v=[a-z0-9]+$/);
      return location;
    }

    async function icon(request: APIRequestContext, query: string): Promise<Buffer> {
      const res: APIResponse = await request.get(`${WEB}${await currentIconUrl(request, query)}`, {
        headers: ON_DOMAIN,
        maxRedirects: 0,
      });
      expect(res.status(), query).toBe(200);
      expect(res.headers()["content-type"]).toBe("image/png");
      expect(res.headers()["cache-control"]).toContain("immutable");
      return res.body();
    }

    async function uploadLogo(request: APIRequestContext, file: string): Promise<void> {
      const res: APIResponse = await request.post(`${API}/branding/logo`, {
        multipart: { logo: { name: "logo.png", mimeType: "image/png", buffer: readFileSync(file) } },
        headers: { "x-csrf-token": getCsrfToken() },
      });
      expect(res.ok()).toBe(true);
    }

    async function manifestIconSrcs(request: APIRequestContext): Promise<string[]> {
      const res: APIResponse = await request.get(`${WEB}/manifest.webmanifest`, { headers: ON_DOMAIN });
      return ((await res.json()) as WebAppManifest).icons.map((i: ManifestIcon) => i.src);
    }

    test.beforeEach(async ({ request }) => {
      test.skip(!(await getPlanFeatures(request)).custom_domain, "custom domains need the custom_domain feature");
      originalColor = ((await (await request.get(`${API}/branding`)).json()) as { primaryColor: string | null }).primaryColor;
      const res: APIResponse = await request.put(`${API}/settings/custom-domain`, {
        data: { domain: DOMAIN },
        headers: { "x-csrf-token": getCsrfToken() },
      });
      expect(res.ok()).toBe(true);
      // Not served until ownership is proven by the TXT record; stand in for that DNS check here.
      await withDb((prisma) =>
        prisma.organization.update({ where: { customDomain: DOMAIN }, data: { customDomainVerifiedAt: new Date() } }),
      );
    });

    test.afterEach(async ({ request }) => {
      const headers: Record<string, string> = { "x-csrf-token": getCsrfToken() };
      await request.delete(`${API}/branding/logo`, { headers });
      await request.put(`${API}/branding`, { data: { primaryColor: originalColor }, headers });
      await request.delete(`${API}/settings/custom-domain`, { headers });
    });

    test("the manifest carries the workspace's name and drawn icons, never Atrium's", async ({ request }) => {
      const org: { name: string } = await (await request.get(`${API}/organization/current`)).json();
      const res: APIResponse = await request.get(`${WEB}/manifest.webmanifest`, { headers: ON_DOMAIN });
      const manifest = (await res.json()) as WebAppManifest;
      expect(manifest.name).toBe(org.name);
      const srcs: string[] = manifest.icons.map((i: ManifestIcon) => i.src);
      expect(srcs.map((src: string) => src.replace(/&v=[a-z0-9]+$/, ""))).toEqual([
        "/app-icon?size=192",
        "/app-icon?size=512",
        "/app-icon?size=512&maskable=1",
      ]);
      // Versioned, so a changed logo or color is a new URL rather than an hour-old cached icon.
      expect(srcs.every((src: string) => /&v=[a-z0-9]+$/.test(src))).toBe(true);
    });

    test("pages carry the workspace's name and icon in the tab, never Atrium's", async ({ request }) => {
      const org: { name: string } = await (await request.get(`${API}/organization/current`)).json();
      const html: string = await (await request.get(`${WEB}/login`, { headers: ON_DOMAIN })).text();
      expect(html).toContain(`<title>Sign in to ${org.name}</title>`);
      expect(html).toMatch(/<link rel="icon" href="\/app-icon\?size=192&amp;v=[a-z0-9]+"/);
      expect(html).not.toContain('href="/icon-64.png"');
      // No Atrium signup on a workspace's own domain.
      expect(html).not.toContain('href="/signup"');
    });

    test("sends the home page and signup to sign-in", async ({ request }) => {
      for (const path of ["/", "/signup"]) {
        const res: APIResponse = await request.get(`${WEB}${path}`, { headers: ON_DOMAIN, maxRedirects: 0 });
        expect(res.status(), path).toBe(307);
        expect(new URL(res.headers()["location"], WEB).pathname, path).toBe("/login");
      }
    });

    test("the main domain keeps Atrium's home page, title and signup", async ({ request }) => {
      const home: APIResponse = await request.get(`${WEB}/`, { maxRedirects: 0 });
      expect(home.status()).toBe(200);
      const html: string = await home.text();
      expect(html).toContain("<title>Atrium</title>");
      expect(html).toContain('href="/signup"');
      expect((await request.get(`${WEB}/signup`, { maxRedirects: 0 })).status()).toBe(200);
      // Another hostname that isn't a workspace's (an alias, a LAN address) keeps signup too.
      const other: APIResponse = await request.get(`${WEB}/signup`, { headers: { host: "alias.e2e-test.example.com" }, maxRedirects: 0 });
      expect(other.status()).toBe(200);
    });

    test("a client-sent x-custom-host header can't pick a workspace on the main domain", async ({ request }) => {
      // The e2e server has many workspaces, so the main domain is plain Atrium.
      expect((await request.get(`${API}/branding/instance?for=app`)).status()).toBe(204);
      const res: APIResponse = await request.get(`${WEB}/manifest.webmanifest`, { headers: { "x-custom-host": DOMAIN } });
      const manifest = (await res.json()) as WebAppManifest;
      expect(manifest.name).toBe("Atrium");
      expect(manifest.icons.some((i: ManifestIcon) => i.src.startsWith("/app-icon"))).toBe(false);
    });

    test("draws the uploaded logo on white", async ({ page, request }) => {
      await uploadLogo(request, "apps/web/public/icon.png");

      for (const query of ["size=180", "size=192", "size=512", "size=512&maskable=1"]) {
        const png: Buffer = await icon(request, query);
        expect(await pixel(page, png, 1, 1), `${query} corner`).toEqual([255, 255, 255, 255]);
        expect(await hasTeal(page, png), `${query} shows the logo`).toBe(true);
      }
    });

    test("replacing the logo gives installs new icon URLs", async ({ request }) => {
      test.setTimeout(120_000);
      await uploadLogo(request, "apps/web/public/icon.png");
      const before: string[] = await manifestIconSrcs(request);
      await uploadLogo(request, "apps/web/public/icon-maskable.png");
      // The icon route checks for a newer logo straight away.
      const current: string = await currentIconUrl(request, "size=192");
      expect(current).not.toBe(before[0]);
      // The manifest caches branding for up to a minute, then carries the new URLs.
      await expect
        .poll(async (): Promise<string> => (await manifestIconSrcs(request))[0], { timeout: 90_000, intervals: [5_000] })
        .toBe(current);
      const after: string[] = await manifestIconSrcs(request);
      for (const [i, src] of after.entries()) expect(src).not.toBe(before[i]);
    });

    test("draws the workspace's initial on its color when it has no logo", async ({ page, request }) => {
      const res: APIResponse = await request.put(`${API}/branding`, {
        data: { primaryColor: "#ff5500" },
        headers: { "x-csrf-token": getCsrfToken() },
      });
      expect(res.ok()).toBe(true);
      expect(await pixel(page, await icon(request, "size=192"), 2, 2)).toEqual([255, 85, 0, 255]);
    });
  });
});
