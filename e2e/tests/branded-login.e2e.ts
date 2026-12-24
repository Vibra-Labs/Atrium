import { test, expect } from "@playwright/test";
import { getCsrfToken, getPlanFeatures } from "./helpers";

const API = "http://localhost:3001/api";

// ---------------------------------------------------------------------------
// Branded Login
// Tests for the /login/[slug] route and the public branding API endpoints
// that back it. All browser-facing tests use a fresh unauthenticated context
// so the results reflect what a real (not-yet-logged-in) client sees.
// ---------------------------------------------------------------------------
test.describe("Branded Login", () => {
  let orgSlug: string;

  test.beforeAll(async ({ request }) => {
    // The test org's slug, so the tests can build valid /login/:slug URLs.
    const res = await request.get(`${API}/auth/organization/get-full-organization`);
    expect(res.ok()).toBeTruthy();
    const org: { slug: string } = await res.json();
    orgSlug = org.slug;
    expect(orgSlug).toBeTruthy();
  });

  // -------------------------------------------------------------------------
  // Public API — /api/branding/public/:slug
  // -------------------------------------------------------------------------
  test.describe("Public branding API", () => {
    test("returns 404 for an unknown slug", async ({ request }) => {
      const res = await request.get(
        `${API}/branding/public/nonexistent-slug-xyz-404`,
      );
      expect(res.status()).toBe(404);
    });

    test("returns 200 with required fields for a known slug", async ({
      request,
    }) => {
      const res = await request.get(`${API}/branding/public/${orgSlug}`);
      expect(res.status()).toBe(200);

      const data = await res.json();
      expect(data).toHaveProperty("orgName");
      expect(data).toHaveProperty("orgId");
      expect(data).toHaveProperty("logoSrc");
      expect(data).toHaveProperty("hideLogo");
    });

    test("orgName is a non-empty string for a known slug", async ({
      request,
    }) => {
      const res = await request.get(`${API}/branding/public/${orgSlug}`);
      expect(res.status()).toBe(200);

      const data = await res.json();
      expect(typeof data.orgName).toBe("string");
      expect(data.orgName.length).toBeGreaterThan(0);
    });
  });

  // -------------------------------------------------------------------------
  // Browser UI — /login/[slug]
  // -------------------------------------------------------------------------
  test.describe("Branded login page UI", () => {
    test("renders the login form for a valid slug", async ({ browser }) => {
      const ctx = await browser.newContext({ storageState: undefined });
      const page = await ctx.newPage();

      await page.goto(`/login/${orgSlug}`);

      await expect(page.getByLabel(/email/i)).toBeVisible();
      await expect(
        page.getByRole("button", { name: /sign in/i }),
      ).toBeVisible();

      await ctx.close();
    });

    test("returns 404 for a nonexistent slug", async ({ browser }) => {
      const ctx = await browser.newContext({ storageState: undefined });
      const page = await ctx.newPage();

      const res = await page.goto("/login/nonexistent-slug-xyz-404");
      expect(res?.status()).toBe(404);

      await ctx.close();
    });
  });
});

// ---------------------------------------------------------------------------
// Instance Branding
// /api/branding/instance — returns a single-workspace install's branding once it has a
// logo (?for=app: name and color regardless), or 204 when there are several workspaces
// (as in this test database).
// ---------------------------------------------------------------------------
test.describe("Instance Branding API", () => {
  test("returns 204 when no instance branding is configured", async ({
    request,
  }) => {
    const res = await request.get(`${API}/branding/instance`);
    // Fresh test orgs have no instance branding — the endpoint returns 204.
    // If branding has been configured the response will be 200; accept both.
    expect([200, 204]).toContain(res.status());
  });

  test("returns 200 with JSON body when instance branding exists", async ({
    request,
  }) => {
    const res = await request.get(`${API}/branding/instance`);
    if (res.status() === 200) {
      const data = await res.json();
      // The response shape mirrors the org branding object
      expect(data).toBeDefined();
    } else {
      // 204 is equally valid — no body to check
      expect(res.status()).toBe(204);
    }
  });
});

// ---------------------------------------------------------------------------
// Domain Check Endpoint (security)
// /api/health/domain-check is restricted to loopback callers only (Caddy).
// When the test runner and API are on the same host, requests arrive from
// loopback so the guard passes — the response is then 404 (domain not found)
// or 400 (missing param). When running from an external host, the guard
// returns 403 before any DB lookup.
// ---------------------------------------------------------------------------
test.describe("Health domain-check endpoint (security)", () => {
  test("returns 403 (external) or 404 (same-host, domain not found)", async ({
    request,
  }) => {
    const res = await request.get(
      `${API}/health/domain-check?domain=portal.example.com`,
    );
    expect([403, 404]).toContain(res.status());
  });

  test("returns 403 (external) or 400 (same-host, missing param)", async ({
    request,
  }) => {
    // External callers: loopback guard fires first → 403.
    // Same-host callers: loopback guard passes, missing param → 400.
    const res = await request.get(`${API}/health/domain-check`);
    expect([400, 403]).toContain(res.status());
  });
});

// ---------------------------------------------------------------------------
// Branding Domain Lookup (public)
// /api/branding/domain — resolves a Host header to an org for custom domains.
// ---------------------------------------------------------------------------
test.describe("Branding domain lookup API", () => {
  test("returns 204 for an unregistered domain", async ({ request }) => {
    const res = await request.get(
      `${API}/branding/domain?host=unknown.example.com`,
    );
    expect(res.status()).toBe(204);
  });

  test("returns 400 when host param is missing", async ({ request }) => {
    const res = await request.get(`${API}/branding/domain`);
    expect(res.status()).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Custom Domain API — /api/settings/custom-domain
// Requires authentication (owner role) and a CSRF token on mutating requests.
//
// Note on billing: if BILLING_ENABLED=true and the test org is on the free
// plan, PUT will return 403. Tests that save a domain assert either 200 or
// 403 so they pass in both billing and non-billing configurations. The GET
// and DELETE paths are not gated on plan, so they assert 200 and 204
// respectively.
// ---------------------------------------------------------------------------
test.describe("Custom Domain API", () => {
  test("GET returns the current custom domain (null by default)", async ({
    request,
  }) => {
    const res = await request.get(`${API}/settings/custom-domain`);
    expect(res.status()).toBe(200);

    const data = await res.json();
    expect(data).toHaveProperty("customDomain");
    // A freshly created test org has no custom domain set
    expect(data.customDomain).toBeNull();
  });

  test("PUT with a valid domain saves it (or 403 on free plan with billing)", async ({
    request,
  }) => {
    const csrf = getCsrfToken();
    const res = await request.put(`${API}/settings/custom-domain`, {
      data: { domain: "portal.e2e-test.example.com" },
      headers: { "x-csrf-token": csrf },
    });
    // 200 = saved; 403 = billing gate (free plan). Both are acceptable.
    expect([200, 403]).toContain(res.status());

    if (res.status() === 200) {
      const data = await res.json();
      expect(data).toHaveProperty("customDomain", "portal.e2e-test.example.com");
    }
  });

  test("PUT with an invalid domain format returns 400", async ({ request }) => {
    const csrf = getCsrfToken();
    const res = await request.put(`${API}/settings/custom-domain`, {
      data: { domain: "not-a-valid-domain" },
      headers: { "x-csrf-token": csrf },
    });
    // ValidationPipe rejects malformed hostnames with 400.
    // The plan gate runs before validation, so a Free workspace gets 403.
    const { custom_domain } = await getPlanFeatures(request);
    expect(res.status()).toBe(custom_domain ? 400 : 403);
  });

  test("PUT with a domain exceeding 253 chars returns 400", async ({
    request,
  }) => {
    const csrf = getCsrfToken();
    // Build a hostname that is valid in shape but over the 253-char limit
    const longLabel = "a".repeat(63);
    const longDomain = `${longLabel}.${longLabel}.${longLabel}.${longLabel}.com`;
    const res = await request.put(`${API}/settings/custom-domain`, {
      data: { domain: longDomain },
      headers: { "x-csrf-token": csrf },
    });
    // The plan gate runs before validation, so a Free workspace gets 403.
    const { custom_domain } = await getPlanFeatures(request);
    expect(res.status()).toBe(custom_domain ? 400 : 403);
  });

  test("PUT with missing domain field returns 400", async ({ request }) => {
    const csrf = getCsrfToken();
    const res = await request.put(`${API}/settings/custom-domain`, {
      data: {},
      headers: { "x-csrf-token": csrf },
    });
    // The plan gate runs before validation, so a Free workspace gets 403.
    const { custom_domain } = await getPlanFeatures(request);
    expect(res.status()).toBe(custom_domain ? 400 : 403);
  });

  test("DELETE clears the custom domain and returns 200 or 204", async ({
    request,
  }) => {
    const csrf = getCsrfToken();
    const res = await request.delete(`${API}/settings/custom-domain`, {
      headers: { "x-csrf-token": csrf },
    });
    // The service removes the record — NestJS returns 200 with a body or 204
    expect([200, 204]).toContain(res.status());
  });

  test("GET after DELETE returns null custom domain", async ({ request }) => {
    // First delete (idempotent — safe even if already null)
    const csrf = getCsrfToken();
    await request.delete(`${API}/settings/custom-domain`, {
      headers: { "x-csrf-token": csrf },
    });

    // Now verify the domain is cleared
    const res = await request.get(`${API}/settings/custom-domain`);
    expect(res.status()).toBe(200);

    const data = await res.json();
    expect(data.customDomain).toBeNull();
  });

  test("POST /verify returns verified:false when no domain is configured", async ({
    request,
  }) => {
    // Ensure no domain is set first
    const csrf = getCsrfToken();
    await request.delete(`${API}/settings/custom-domain`, {
      headers: { "x-csrf-token": csrf },
    });

    const res = await request.post(`${API}/settings/custom-domain/verify`, {
      headers: { "x-csrf-token": csrf },
    });
    expect([200, 201]).toContain(res.status());

    const data = await res.json();
    expect(data.verified).toBe(false);
    expect(typeof data.reason).toBe("string");
  });

  test("a saved domain is unverified, shows its TXT record, and is not served until verified", async ({
    request,
  }) => {
    const { custom_domain } = await getPlanFeatures(request);
    test.skip(!custom_domain, "Custom domains need the custom_domain feature");
    const csrf = getCsrfToken();
    const domain = `portal-${Date.now()}.e2e-verify.example.com`;
    try {
      const saveRes = await request.put(`${API}/settings/custom-domain`, {
        data: { domain },
        headers: { "x-csrf-token": csrf },
      });
      expect(saveRes.status()).toBe(200);
      const saved = await saveRes.json();
      expect(saved.verified).toBe(false);
      expect(saved.verification).toMatchObject({ type: "TXT", name: `_atrium-verify.${domain}` });
      expect(saved.verification.value).toMatch(/^atrium-verify=[0-9a-f]{32}$/);

      // Nobody has added the TXT record, so the domain is neither verified nor served.
      const verifyRes = await request.post(`${API}/settings/custom-domain/verify`, {
        headers: { "x-csrf-token": csrf },
      });
      expect((await verifyRes.json()).verified).toBe(false);
      expect((await request.get(`${API}/branding/domain?host=${domain}`)).status()).toBe(204);
    } finally {
      await request.delete(`${API}/settings/custom-domain`, { headers: { "x-csrf-token": csrf } });
    }
  });

  test("the settings page shows the TXT record to add for an unverified domain", async ({
    page,
    request,
  }) => {
    const { custom_domain } = await getPlanFeatures(request);
    test.skip(!custom_domain, "Custom domains need the custom_domain feature");
    const csrf = getCsrfToken();
    const domain = `portal-${Date.now()}.e2e-verify-ui.example.com`;
    const saveRes = await request.put(`${API}/settings/custom-domain`, {
      data: { domain },
      headers: { "x-csrf-token": csrf },
    });
    expect(saveRes.status()).toBe(200);
    try {
      await page.goto("/dashboard/settings/branding");
      const record = page.getByTestId("domain-verification-record");
      await expect(record).toBeVisible({ timeout: 15000 });
      await expect(record).toContainText(`_atrium-verify.${domain}`);
      await expect(page.getByRole("button", { name: "Verify ownership" })).toBeVisible();
      await expect(page.getByTestId("domain-verified")).toHaveCount(0);
    } finally {
      await request.delete(`${API}/settings/custom-domain`, { headers: { "x-csrf-token": csrf } });
    }
  });

  test("mutating endpoints require authentication (no session = 401 or 403)", async ({
    browser,
  }) => {
    // Create a fresh context with no stored session to simulate an
    // unauthenticated caller.
    const ctx = await browser.newContext({ storageState: undefined });
    const page = await ctx.newPage();

    // Ensure CSRF cookie is seeded even in the unauthenticated context
    await page.request.get(`${API}/health`);

    const res = await page.request.put(`${API}/settings/custom-domain`, {
      data: { domain: "portal.e2e-unauth.example.com" },
      headers: { "x-csrf-token": "" },
    });
    expect([401, 403]).toContain(res.status());

    await ctx.close();
  });
});
