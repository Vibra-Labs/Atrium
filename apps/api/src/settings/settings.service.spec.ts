import { describe, test, expect, beforeEach, mock, spyOn } from "bun:test";
import { SettingsService } from "./settings.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { PinoLogger } from "nestjs-pino";

interface UpsertArgs {
  update?: Record<string, unknown>;
  create?: Record<string, unknown>;
}

// Minimal logger mock
const mockLogger = {
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
};

function makePrisma(overrides: Partial<typeof basePrisma> = {}) {
  return { ...basePrisma, ...overrides };
}

const basePrisma = {
  systemSettings: {
    upsert: mock((_args: unknown): Promise<unknown> => Promise.resolve(baseSettings())),
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
  },
};

function baseSettings(extra: Record<string, unknown> = {}) {
  return {
    id: "settings-1",
    organizationId: "org-1",
    emailProvider: null,
    emailFrom: null,
    resendApiKey: null,
    smtpHost: null,
    smtpPort: 587,
    smtpUser: null,
    smtpPass: null,
    smtpSecure: true,
    smtpSecurity: null,
    maxFileSizeMb: null,
    setupCompleted: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

function makeConfig(overrides: Record<string, string | undefined> = {}) {
  const defaults: Record<string, string | undefined> = {
    BETTER_AUTH_SECRET: "a-very-long-secret-for-testing-purposes-at-least-32",
    RESEND_API_KEY: undefined,
    EMAIL_FROM: undefined,
    MAX_FILE_SIZE_MB: undefined,
  };
  const merged = { ...defaults, ...overrides };
  return {
    getOrThrow: (key: string) => {
      const val = merged[key];
      if (val === undefined) throw new Error(`Missing: ${key}`);
      return val;
    },
    get: (key: string, fallback?: string) => merged[key] ?? fallback,
  };
}

describe("SettingsService", () => {
  let service: SettingsService;
  let prisma: typeof basePrisma;
  let config: ReturnType<typeof makeConfig>;

  beforeEach(() => {
    prisma = {
      systemSettings: {
        upsert: mock((_args: unknown): Promise<unknown> => Promise.resolve(baseSettings())),
        findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
      },
    };
    config = makeConfig();
    service = new SettingsService(prisma as unknown as PrismaService, config as unknown as ConfigService, mockLogger as unknown as PinoLogger);
  });

  // --- Encryption round-trip ---

  test("encrypt/decrypt round-trip via updateSettings + getEffectiveEmailConfig", async () => {
    let storedResendKey: string | null = null;

    // Capture what was stored in the DB
    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      if (data.resendApiKey !== undefined) storedResendKey = data.resendApiKey as string | null;
      return Promise.resolve(
        baseSettings({ resendApiKey: storedResendKey }),
      );
    });

    // findUnique returns whatever was "stored"
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ resendApiKey: storedResendKey })),
    );

    await service.updateSettings("org-1", { resendApiKey: "re_secret_key_123" });

    // The stored value must not be the plaintext
    expect(storedResendKey).not.toBeNull();
    expect(storedResendKey).not.toBe("re_secret_key_123");

    // getEffectiveEmailConfig must decrypt and return the original value
    const emailConfig = await service.getEffectiveEmailConfig("org-1");
    expect(emailConfig.apiKey).toBe("re_secret_key_123");
  });

  test("smtpPass is encrypted on save and decrypted in getEffectiveEmailConfig", async () => {
    let storedSmtpPass: string | null = null;

    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      if (data.smtpPass !== undefined) storedSmtpPass = data.smtpPass as string | null;
      return Promise.resolve(
        baseSettings({
          emailProvider: "smtp",
          smtpHost: "mail.example.com",
          smtpPass: storedSmtpPass,
        }),
      );
    });

    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(
        baseSettings({
          emailProvider: "smtp",
          smtpHost: "mail.example.com",
          smtpPass: storedSmtpPass,
        }),
      ),
    );

    await service.updateSettings("org-1", {
      emailProvider: "smtp",
      smtpPass: "super-secret-password",
    });

    expect(storedSmtpPass).not.toBe("super-secret-password");

    const emailConfig = await service.getEffectiveEmailConfig("org-1");
    expect(emailConfig.smtp?.pass).toBe("super-secret-password");
  });

  // --- getSettings insecureCookies flag (#94) ---

  test("getSettings flags insecure cookies on a plain-HTTP production install", async () => {
    const keys: string[] = ["SECURE_COOKIES", "NODE_ENV", "API_URL", "BETTER_AUTH_URL", "WEB_URL"];
    const saved: Record<string, string | undefined> = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    for (const k of keys) delete process.env[k];
    prisma.systemSettings.upsert.mockImplementation(() => Promise.resolve(baseSettings({})));
    try {
      process.env.NODE_ENV = "production";
      process.env.WEB_URL = "http://192.168.1.10:8192";
      expect((await service.getSettings("org-1")).insecureCookies).toBe(true);

      process.env.WEB_URL = "https://atrium.example.com";
      expect((await service.getSettings("org-1")).insecureCookies).toBe(false);
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  // --- getSettings masked values ---

  test("getSettings masks resendApiKey with bullet characters", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ resendApiKey: "encrypted-value-stored-here" })),
    );

    const result = await service.getSettings("org-1");

    expect(result.resendApiKey).toBe("••••••••");
  });

  test("getSettings masks smtpPass with bullet characters", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ smtpPass: "encrypted-smtp-pass" })),
    );

    const result = await service.getSettings("org-1");

    expect(result.smtpPass).toBe("••••••••");
  });

  test("getSettings returns null for resendApiKey when not set", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ resendApiKey: null })),
    );

    const result = await service.getSettings("org-1");

    expect(result.resendApiKey).toBeNull();
  });

  test("updateSettings masks resendApiKey in returned value", async () => {
    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      return Promise.resolve(
        baseSettings({ resendApiKey: data.resendApiKey ?? null }),
      );
    });

    const result = await service.updateSettings("org-1", {
      resendApiKey: "re_test_key",
    });

    expect(result.resendApiKey).toBe("••••••••");
  });

  test("updateSettings saves plainHttpNoticeDismissed", async () => {
    let saved: Record<string, unknown> = {};
    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      saved = args.update ?? {};
      return Promise.resolve(baseSettings({}));
    });

    await service.updateSettings("org-1", { plainHttpNoticeDismissed: true });

    expect(saved.plainHttpNoticeDismissed).toBe(true);
  });

  // --- getEffectiveEmailConfig cache ---

  test("getEffectiveEmailConfig reads the DB once per organization within the TTL", async () => {
    await Promise.all([service.getEffectiveEmailConfig("org-1"), service.getEffectiveEmailConfig("org-1")]);
    await service.getEffectiveEmailConfig("org-1");
    expect(prisma.systemSettings.findUnique).toHaveBeenCalledTimes(1);
    await service.getEffectiveEmailConfig("org-2");
    expect(prisma.systemSettings.findUnique).toHaveBeenCalledTimes(2);
  });

  test("saving settings invalidates the cached email config", async () => {
    let from: string | null = null;
    prisma.systemSettings.findUnique.mockImplementation(() => Promise.resolve(baseSettings({ emailFrom: from })));
    expect((await service.getEffectiveEmailConfig("org-1")).from).toBe("noreply@atrium.local");
    from = "new@example.com";
    await service.updateSettings("org-1", { emailFrom: from } as never);
    expect((await service.getEffectiveEmailConfig("org-1")).from).toBe("new@example.com");
  });

  test("expired cache entries are dropped, not kept with their decrypted secrets", async () => {
    const realNow = Date.now;
    const cache = (service as unknown as { emailConfigCache: Map<string, unknown> }).emailConfigCache;
    try {
      await service.getEffectiveEmailConfig("org-1");
      expect(cache.has("org-1")).toBe(true);
      Date.now = () => realNow() + 61_000;
      await service.getEffectiveEmailConfig("org-2");
      expect([...cache.keys()]).toEqual(["org-2"]);
    } finally {
      Date.now = realNow;
    }
  });

  test("a failed config load is not cached", async () => {
    prisma.systemSettings.findUnique.mockImplementationOnce(() => Promise.reject(new Error("db down")));
    await expect(service.getEffectiveEmailConfig("org-1")).rejects.toThrow("db down");
    expect((await service.getEffectiveEmailConfig("org-1")).provider).toBeNull();
  });

  // --- getEffectiveEmailConfig env fallback ---

  test("getEffectiveEmailConfig falls back to RESEND_API_KEY env var when no DB settings", async () => {
    config = makeConfig({ RESEND_API_KEY: "re_env_key_456" });
    service = new SettingsService(prisma as unknown as PrismaService, config as unknown as ConfigService, mockLogger as unknown as PinoLogger);

    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(null),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.provider).toBe("resend");
    expect(result.apiKey).toBe("re_env_key_456");
  });

  test("getEffectiveEmailConfig returns null provider when no env or DB config", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(null),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.provider).toBeNull();
  });

  test("getEffectiveEmailConfig uses DB emailFrom over env EMAIL_FROM", async () => {
    config = makeConfig({ EMAIL_FROM: "env@example.com" });
    service = new SettingsService(prisma as unknown as PrismaService, config as unknown as ConfigService, mockLogger as unknown as PinoLogger);

    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailFrom: "db@example.com" })),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.from).toBe("db@example.com");
  });

  test("getEffectiveEmailConfig falls back to EMAIL_FROM env var", async () => {
    config = makeConfig({ EMAIL_FROM: "fallback@example.com" });
    service = new SettingsService(prisma as unknown as PrismaService, config as unknown as ConfigService, mockLogger as unknown as PinoLogger);

    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailFrom: null })),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.from).toBe("fallback@example.com");
  });

  test("getEffectiveEmailConfig defaults from to noreply@atrium.local when no config", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(null),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.from).toBe("noreply@atrium.local");
  });

  // --- SMTP security mode ---

  test("updateSettings stores the chosen smtpSecurity", async () => {
    await service.updateSettings("org-1", { smtpSecurity: "tls" });

    const args = prisma.systemSettings.upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.update?.smtpSecurity).toBe("tls");
  });

  test("updateSettings with only the old smtpSecure checkbox clears the stored mode", async () => {
    await service.updateSettings("org-1", { smtpSecure: false });

    const args = prisma.systemSettings.upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.update?.smtpSecure).toBe(false);
    expect(args.update?.smtpSecurity).toBeNull();
  });

  test("updateSettings prefers smtpSecurity when both are sent", async () => {
    await service.updateSettings("org-1", { smtpSecurity: "starttls", smtpSecure: false });

    const args = prisma.systemSettings.upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.update?.smtpSecurity).toBe("starttls");
  });

  test("getSettings returns a resolved smtpSecurity for rows that only have the old checkbox", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ smtpPort: 587, smtpSecure: true, smtpSecurity: null })),
    );

    expect((await service.getSettings("org-1")).smtpSecurity).toBe("starttls");
  });

  test("getEffectiveEmailConfig fixes a saved 587 + ticked checkbox by using STARTTLS", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "mail.example.com", smtpPort: 587, smtpSecure: true })),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.smtp?.security).toBe("starttls");
    expect(result.smtp?.port).toBe(587);
  });

  test("getEffectiveEmailConfig uses the default port of the chosen mode when no port is saved", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "mail.example.com", smtpPort: null, smtpSecurity: "tls" })),
    );

    const result = await service.getEffectiveEmailConfig("org-1");

    expect(result.smtp?.security).toBe("tls");
    expect(result.smtp?.port).toBe(465);
  });

  // --- getEffectiveMaxFileSize ---

  test("getEffectiveMaxFileSize returns DB value when set", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ maxFileSizeMb: 100 })),
    );

    const result = await service.getEffectiveMaxFileSize("org-1");

    expect(result).toBe(100);
  });

  test("getEffectiveMaxFileSize returns MAX_FILE_SIZE_MB env var when DB not set", async () => {
    config = makeConfig({ MAX_FILE_SIZE_MB: "75" });
    service = new SettingsService(prisma as unknown as PrismaService, config as unknown as ConfigService, mockLogger as unknown as PinoLogger);

    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ maxFileSizeMb: null })),
    );

    const result = await service.getEffectiveMaxFileSize("org-1");

    expect(result).toBe(75);
  });

  test("getEffectiveMaxFileSize defaults to 50 when no DB or env config", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(null),
    );

    const result = await service.getEffectiveMaxFileSize("org-1");

    expect(result).toBe(50);
  });

  // --- Null sensitive fields ---

  test("updateSettings stores null when resendApiKey is cleared", async () => {
    let storedKey: string | null = "previous-value";

    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      if ("resendApiKey" in data) storedKey = data.resendApiKey as string | null;
      return Promise.resolve(baseSettings({ resendApiKey: storedKey }));
    });

    await service.updateSettings("org-1", { resendApiKey: "" });

    expect(storedKey).toBeNull();
  });

  // --- telemetryEnabled ---

  test("updateSettings stores telemetryEnabled: true", async () => {
    const captured: { stored: boolean | null } = { stored: null };

    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      if ("telemetryEnabled" in data) captured.stored = data.telemetryEnabled as boolean | null;
      return Promise.resolve(baseSettings({ telemetryEnabled: captured.stored }));
    });

    await service.updateSettings("org-1", { telemetryEnabled: true });

    expect(captured.stored).toBe(true);
  });

  test("updateSettings stores telemetryEnabled: false", async () => {
    const captured: { stored: boolean | null } = { stored: null };

    prisma.systemSettings.upsert.mockImplementation((raw: unknown) => {
      const args = raw as UpsertArgs;
      const data = args.update ?? args.create ?? {};
      if ("telemetryEnabled" in data) captured.stored = data.telemetryEnabled as boolean | null;
      return Promise.resolve(baseSettings({ telemetryEnabled: captured.stored }));
    });

    await service.updateSettings("org-1", { telemetryEnabled: false });

    expect(captured.stored).toBe(false);
  });

  test("getSettings returns telemetryEnabled value from DB", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ telemetryEnabled: true })),
    );

    const result = await service.getSettings("org-1");

    expect(result.telemetryEnabled).toBe(true);
  });

  test("getSettings returns null for telemetryEnabled when not yet set", async () => {
    prisma.systemSettings.upsert.mockImplementation(() =>
      Promise.resolve(baseSettings({ telemetryEnabled: null })),
    );

    const result = await service.getSettings("org-1");

    expect(result.telemetryEnabled).toBeNull();
  });
});

// --- Custom domain ownership verification ---

interface OrgRow {
  id: string;
  customDomain: string | null;
  customDomainVerifiedAt: Date | null;
}

function makeDomainPrisma(rows: OrgRow[]) {
  const organization = {
    findUnique: mock(async (args: { where: { id: string } }): Promise<OrgRow | null> =>
      rows.find((r) => r.id === args.where.id) ?? null),
    update: mock(async (args: { where: { id: string }; data: Partial<OrgRow> }): Promise<OrgRow> => {
      const row = rows.find((r) => r.id === args.where.id)!;
      if (args.data.customDomain && rows.some((r) => r.id !== row.id && r.customDomain === args.data.customDomain)) {
        throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
      }
      Object.assign(row, args.data);
      return row;
    }),
    updateMany: mock(async (args: {
      where: { id?: string | { not: string }; customDomain?: string; customDomainVerifiedAt?: null };
      data: Partial<OrgRow>;
    }): Promise<{ count: number }> => {
      const matches = rows.filter((r) => {
        if (typeof args.where.id === "string" && r.id !== args.where.id) return false;
        if (typeof args.where.id === "object" && r.id === args.where.id.not) return false;
        if (args.where.customDomain !== undefined && r.customDomain !== args.where.customDomain) return false;
        if (args.where.customDomainVerifiedAt === null && r.customDomainVerifiedAt !== null) return false;
        return true;
      });
      for (const r of matches) Object.assign(r, args.data);
      return { count: matches.length };
    }),
  };
  return {
    organization,
    systemSettings: basePrisma.systemSettings,
    $transaction: async <T>(fn: (tx: { organization: typeof organization }) => Promise<T>): Promise<T> => fn({ organization }),
  };
}

function domainService(rows: OrgRow[], txt: string[][] = [], cname: string[] = ["app.atrium.test"]) {
  const prisma = makeDomainPrisma(rows);
  const service = new SettingsService(
    prisma as unknown as PrismaService,
    makeConfig({ WEB_URL: "https://app.atrium.test" }) as unknown as ConfigService,
    mockLogger as unknown as PinoLogger,
  );
  service.resolver = {
    resolveTxt: async (): Promise<string[][]> => txt,
    resolveCname: async (): Promise<string[]> => cname,
    lookupAll: async (): Promise<string[]> => ["203.0.114.10"],
  };
  return { service, prisma };
}

describe("SettingsService custom domain verification", () => {
  test("a newly saved domain is unverified and comes with the TXT record to add", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: null, customDomainVerifiedAt: new Date() }];
    const { service } = domainService(rows);

    const state = await service.saveCustomDomain("org-1", "portal.acme.com");

    expect(state.verified).toBe(false);
    expect(state.verification?.name).toBe("_atrium-verify.portal.acme.com");
    expect(rows[0].customDomainVerifiedAt).toBeNull();
  });

  test("re-saving the same verified domain keeps it verified", async () => {
    const verifiedAt = new Date("2026-01-01");
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: verifiedAt }];
    const { service } = domainService(rows);

    const state = await service.saveCustomDomain("org-1", "portal.acme.com");

    expect(state.verified).toBe(true);
    expect(state.verification).toBeNull();
    expect(rows[0].customDomainVerifiedAt).toBe(verifiedAt);
  });

  test("an unverified claim by another workspace does not block the real owner", async () => {
    const rows: OrgRow[] = [
      { id: "squatter", customDomain: "portal.acme.com", customDomainVerifiedAt: null },
      { id: "org-1", customDomain: null, customDomainVerifiedAt: null },
    ];
    const { service } = domainService(rows);

    const state = await service.saveCustomDomain("org-1", "portal.acme.com");

    expect(state.customDomain).toBe("portal.acme.com");
    expect(rows[0].customDomain).toBeNull();
  });

  test("a verified claim by another workspace still conflicts", async () => {
    const rows: OrgRow[] = [
      { id: "owner", customDomain: "portal.acme.com", customDomainVerifiedAt: new Date() },
      { id: "org-1", customDomain: null, customDomainVerifiedAt: null },
    ];
    const { service } = domainService(rows);

    await expect(service.saveCustomDomain("org-1", "portal.acme.com")).rejects.toThrow("already in use");
    expect(rows[0].customDomain).toBe("portal.acme.com");
  });

  test("verify fails without the TXT record and leaves the domain unverified", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: null }];
    const { service } = domainService(rows, [["something-else"]]);

    const result = await service.verifyCustomDomain("org-1");

    expect(result.verified).toBe(false);
    expect(result.reason).toContain("_atrium-verify.portal.acme.com");
    expect(rows[0].customDomainVerifiedAt).toBeNull();
  });

  test("verify does not accept another workspace's record for the same domain", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: null }];
    const other = domainService([{ id: "org-2", customDomain: "portal.acme.com", customDomainVerifiedAt: null }]);
    const otherRecord = (await other.service.getCustomDomain("org-2")).verification!;
    const { service } = domainService(rows, [[otherRecord.value]]);

    expect((await service.verifyCustomDomain("org-1")).verified).toBe(false);
  });

  test("verify marks the domain verified once its TXT record is found", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: null }];
    const record = (await domainService([...rows.map((r) => ({ ...r }))]).service.getCustomDomain("org-1")).verification!;
    const { service } = domainService(rows, [[record.value]]);

    const result = await service.verifyCustomDomain("org-1");

    expect(result).toEqual({ verified: true, domain: "portal.acme.com" });
    expect(rows[0].customDomainVerifiedAt).toBeInstanceOf(Date);
    expect((await service.getCustomDomain("org-1")).verified).toBe(true);
  });

  test("verify reports a CNAME that does not point here yet without undoing ownership", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: new Date() }];
    const { service } = domainService(rows, [], ["elsewhere.example.net"]);

    const result = await service.verifyCustomDomain("org-1");

    expect(result.verified).toBe(true);
    expect(result.cnameWarning).toContain("elsewhere.example.net");
  });

  test("removing the domain clears its verification", async () => {
    const rows: OrgRow[] = [{ id: "org-1", customDomain: "portal.acme.com", customDomainVerifiedAt: new Date() }];
    const { service } = domainService(rows);

    const state = await service.removeCustomDomain("org-1");

    expect(state).toEqual({ customDomain: null, verified: false, verification: null });
    expect(rows[0].customDomainVerifiedAt).toBeNull();
  });
});

// --- SMTP host private-address guard ---

describe("SettingsService SMTP host guard", () => {
  function smtpService(env: Record<string, string>, addresses: string[], firstOrgId: string | null = "org-first") {
    const prisma = {
      systemSettings: {
        upsert: mock((_args: unknown): Promise<unknown> => Promise.resolve(baseSettings())),
        findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
      },
      organization: {
        findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(firstOrgId ? { id: firstOrgId } : null)),
      },
    };
    const service = new SettingsService(
      prisma as unknown as PrismaService,
      makeConfig(env) as unknown as ConfigService,
      mockLogger as unknown as PinoLogger,
    );
    const lookups: string[] = [];
    service.resolver = {
      resolveTxt: async (): Promise<string[][]> => [],
      resolveCname: async (): Promise<string[]> => [],
      lookupAll: async (host: string): Promise<string[]> => {
        lookups.push(host);
        return addresses;
      },
    };
    return { service, prisma, lookups };
  }

  test("a hosted install refuses an SMTP host that resolves to a private address", async () => {
    const { service, prisma } = smtpService({ BILLING_ENABLED: "true" }, ["169.254.169.254"]);

    await expect(service.updateSettings("org-1", { smtpHost: "metadata.attacker.example" }))
      .rejects.toThrow("SMTP host must resolve to a public address");
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });

  test("a hosted install refuses a loopback IP literal, even for the first workspace", async () => {
    const { service } = smtpService({ BILLING_ENABLED: "true" }, [], "org-1");
    await expect(service.updateSettings("org-1", { smtpHost: "127.0.0.1" })).rejects.toThrow("public address");
  });

  test("a hosted install saves a public SMTP host", async () => {
    const { service, prisma } = smtpService({ BILLING_ENABLED: "true" }, ["203.0.114.10"]);
    await service.updateSettings("org-1", { smtpHost: "smtp.example.com" });
    expect(prisma.systemSettings.upsert).toHaveBeenCalled();
  });

  test("a hosted install may opt in to private SMTP hosts", async () => {
    const { service, lookups } = smtpService({ BILLING_ENABLED: "true", SMTP_ALLOW_PRIVATE_HOSTS: "true" }, ["10.0.0.5"]);
    await service.updateSettings("org-1", { smtpHost: "relay.internal" });
    expect(lookups).toEqual([]);
  });

  test("the test email refuses a saved host that now resolves privately, without naming the address", async () => {
    const { service, prisma } = smtpService({ BILLING_ENABLED: "true" }, ["10.0.0.5"]);
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "rebind.example.com", emailFrom: "a@example.com" })),
    );

    const result = await service.testEmailConfig("org-1", "to@example.com");

    expect(result.success).toBe(false);
    expect(result.message).toContain("public address");
    expect(result.message).not.toContain("10.0.0.5");
  });

  test("a host that doesn't resolve is refused with the same message as a private one", async () => {
    // Different wording would let a workspace probe which internal hostnames exist.
    const { service } = smtpService({ BILLING_ENABLED: "true" }, []);
    service.resolver.lookupAll = async (): Promise<string[]> => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND db.internal"), { code: "ENOTFOUND" });
    };
    const err: unknown = await service.updateSettings("org-1", { smtpHost: "db.internal" }).catch((e: unknown) => e);
    expect((err as Error).message).toBe("SMTP host must resolve to a public address");
  });

  test("the test email gives the same message for a host that doesn't resolve", async () => {
    const { service, prisma } = smtpService({ BILLING_ENABLED: "true" }, []);
    service.resolver.lookupAll = async (): Promise<string[]> => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND db.internal"), { code: "ENOTFOUND" });
    };
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "db.internal", emailFrom: "a@example.com" })),
    );

    const result = await service.testEmailConfig("org-1", "to@example.com");

    expect(result.message).toBe("Failed to send test email: SMTP host must resolve to a public address");
  });

  test("the first workspace of a self-hosted install may save a local relay without a lookup", async () => {
    const { service, lookups, prisma } = smtpService({}, ["127.0.0.1"], "org-1");
    await service.updateSettings("org-1", { smtpHost: "localhost" });
    expect(lookups).toEqual([]);
    expect(prisma.systemSettings.upsert).toHaveBeenCalled();
    expect(prisma.organization.findFirst).toHaveBeenCalledWith({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
  });

  test("another workspace on a self-hosted install with open signups may not use a private host", async () => {
    const { service, prisma } = smtpService({}, ["127.0.0.1"], "org-first");
    await expect(service.updateSettings("org-2", { smtpHost: "localhost" })).rejects.toThrow("public address");
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });

  test("any workspace on a self-hosted install with signups closed may use a private host", async () => {
    const { service, prisma } = smtpService({ ALLOW_SIGNUPS: "false" }, ["127.0.0.1"], "org-first");
    await service.updateSettings("org-2", { smtpHost: "localhost" });
    expect(prisma.systemSettings.upsert).toHaveBeenCalled();
    expect(prisma.organization.findFirst).not.toHaveBeenCalled();
  });

  test.each([22, 80, 3306, 6379])("refuses to save SMTP port %d", async (port: number) => {
    const { service, prisma } = smtpService({ SMTP_ALLOW_PRIVATE_HOSTS: "true" }, []);
    await expect(service.updateSettings("org-1", { smtpPort: port })).rejects.toThrow(
      "SMTP port must be one of 25, 465, 587 or 2525",
    );
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });

  test("clearing the SMTP port still saves", async () => {
    const { service, prisma } = smtpService({}, []);
    await service.updateSettings("org-1", { smtpPort: null as unknown as number });
    const [args] = prisma.systemSettings.upsert.mock.calls[0] as unknown as [UpsertArgs];
    expect(args.update?.smtpPort).toBeNull();
  });

  test("the test email refuses a saved port outside the allowed list before connecting", async () => {
    const { service, prisma, lookups } = smtpService({ SMTP_ALLOW_PRIVATE_HOSTS: "true" }, []);
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "smtp.example.com", smtpPort: 22, emailFrom: "a@example.com" })),
    );

    const result = await service.testEmailConfig("org-1", "to@example.com");

    expect(result).toEqual({ success: false, message: "Failed to send test email: SMTP port must be one of 25, 465, 587 or 2525" });
    expect(lookups).toEqual([]);
  });

  test("the test email reports a category, never the mail server's reply", async () => {
    const { service, prisma } = smtpService({ SMTP_ALLOW_PRIVATE_HOSTS: "true" }, []);
    prisma.systemSettings.findUnique.mockImplementation(() =>
      Promise.resolve(baseSettings({ emailProvider: "smtp", smtpHost: "localhost", smtpPort: 25, emailFrom: "a@example.com" })),
    );
    const nodemailer = await import("nodemailer");
    const banner = Object.assign(new Error("Invalid greeting. response=SSH-2.0-OpenSSH_9.6p1"), { code: "EPROTOCOL" });
    const createTransport = spyOn(nodemailer, "createTransport").mockImplementation(
      (() => ({ sendMail: async (): Promise<never> => { throw banner; } })) as unknown as typeof nodemailer.createTransport,
    );
    try {
      const result = await service.testEmailConfig("org-1", "to@example.com");
      expect(result).toEqual({ success: false, message: "Failed to send test email: Couldn't connect to the mail server" });
    } finally {
      createTransport.mockRestore();
    }
  });
});
