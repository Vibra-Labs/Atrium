import { describe, test, expect, beforeEach, mock } from "bun:test";
import { MailService } from "./mail.service";
import type { ConfigService } from "@nestjs/config";
import type { SettingsService } from "../settings/settings.service";
import type { PinoLogger } from "nestjs-pino";
import type { PrismaService } from "../prisma/prisma.service";

// --- Module mocks ---

interface MockTransporter {
  _config: Record<string, unknown>;
  sendMail: ReturnType<typeof mock>;
}

// Track transporter instances created by nodemailer
const createdTransporters: MockTransporter[] = [];
const mockSendMail = mock((): Promise<unknown> => Promise.resolve({ messageId: "test-id" }));

mock.module("nodemailer", () => ({
  createTransport: mock((config: Record<string, unknown>) => {
    const transporter: MockTransporter = {
      _config: config,
      sendMail: mockSendMail,
    };
    createdTransporters.push(transporter);
    return transporter;
  }),
}));

const mockResendSend = mock((): Promise<unknown> => Promise.resolve({ data: { id: "resend-id" }, error: null }));

mock.module("resend", () => ({
  Resend: class {
    emails = { send: mockResendSend };
  },
}));

// --- Helpers ---

const mockLogger = {
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
};

function makeConfig(env: Record<string, string | undefined> = {}) {
  return {
    get: (key: string, fallback?: string) => env[key] ?? fallback,
  };
}

interface EmailConfig {
  provider: string | null;
  from?: string;
  apiKey?: string | null;
  smtp?: Record<string, unknown> | null;
  isOrgConfigured?: boolean;
}

function makeSettingsService(emailConfig: EmailConfig | null = null, allowPrivateSmtp: boolean = true) {
  return {
    getEffectiveEmailConfig: mock((): Promise<unknown> => Promise.resolve(emailConfig)),
    smtpAllowsPrivateHosts: mock((_organizationId?: string): Promise<boolean> => Promise.resolve(allowPrivateSmtp)),
  };
}

interface Ties {
  userId?: string | null;
  members?: string[];
  invitations?: string[];
}

/** The account with the address, its memberships and the open invitations to it. */
function makePrisma(ties: Ties = {}) {
  return {
    user: {
      findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(ties.userId ? { id: ties.userId } : null)),
    },
    member: {
      findMany: mock((_args: unknown): Promise<unknown> =>
        Promise.resolve((ties.members ?? []).map((organizationId: string) => ({ organizationId }))),
      ),
    },
    invitation: {
      findMany: mock((_args: unknown): Promise<unknown> =>
        Promise.resolve((ties.invitations ?? []).map((organizationId: string) => ({ organizationId }))),
      ),
    },
  };
}

describe("MailService", () => {
  beforeEach(() => {
    createdTransporters.length = 0;
    mockSendMail.mockClear();
    mockResendSend.mockClear();
    mockResendSend.mockImplementation(() => Promise.resolve({ data: { id: "resend-id" }, error: null }));
    mockLogger.error.mockClear();
  });

  // --- SMTP transporter caching ---

  test("SMTP transporter is cached and reused for the same config", async () => {
    const smtpConfig = {
      host: "smtp.example.com",
      port: 587,
      user: "user@example.com",
      pass: "secret",
      security: "starttls",
    };

    const settings = makeSettingsService({
      provider: "smtp",
      from: "noreply@example.com",
      smtp: smtpConfig,
      isOrgConfigured: true,
    });

    const config = makeConfig();
    const service = new MailService(
      config as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("a@test.com", "Subject 1", "<p>First</p>", "org-1");
    await service.send("b@test.com", "Subject 2", "<p>Second</p>", "org-1");

    // Only one transporter should have been created
    expect(createdTransporters.length).toBe(1);
    expect(mockSendMail).toHaveBeenCalledTimes(2);
  });

  test("changing only the SMTP security mode builds a new transporter with the new TLS options", async () => {
    let security: "starttls" | "tls" = "starttls";
    const settings = makeSettingsService();
    settings.getEffectiveEmailConfig.mockImplementation(() =>
      Promise.resolve({
        provider: "smtp",
        from: "noreply@example.com",
        smtp: { host: "smtp.example.com", port: 587, user: "u", pass: "p", security },
        isOrgConfigured: true,
      }),
    );
    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("a@test.com", "One", "<p>1</p>", "org-1");
    security = "tls";
    await service.send("a@test.com", "Two", "<p>2</p>", "org-1");

    expect(createdTransporters.length).toBe(2);
    expect(createdTransporters[0]._config).toMatchObject({ secure: false, requireTLS: true });
    expect(createdTransporters[1]._config).toMatchObject({ secure: true, requireTLS: false });
  });

  test("different SMTP configs get different transporters", async () => {
    let callCount = 0;
    const smtpConfigs = [
      { host: "smtp1.example.com", port: 587, user: "user1", pass: "pass1", security: "starttls" },
      { host: "smtp2.example.com", port: 465, user: "user2", pass: "pass2", security: "tls" },
    ];

    const settings = makeSettingsService();
    settings.getEffectiveEmailConfig.mockImplementation(() => {
      const cfg = smtpConfigs[callCount % 2];
      callCount += 1;
      return Promise.resolve({
        provider: "smtp",
        from: "noreply@example.com",
        smtp: cfg,
        isOrgConfigured: true,
      });
    });

    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("a@test.com", "S1", "<p>1</p>", "org-1");
    await service.send("b@test.com", "S2", "<p>2</p>", "org-1");

    // Two distinct transporters for two distinct configs
    expect(createdTransporters.length).toBe(2);
  });

  // --- SMTP private-address guard (hosted installs) ---

  function hostedSmtpService(host: string): MailService {
    const settings = makeSettingsService({
      provider: "smtp",
      from: "noreply@example.com",
      smtp: { host, port: 587, user: null, pass: null, security: "starttls" },
      isOrgConfigured: true,
    }, false);
    return new MailService(
      makeConfig({ BILLING_ENABLED: "true" }) as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );
  }

  test("on a hosted install, SMTP connects to the checked public address with the hostname kept for TLS", async () => {
    const service = hostedSmtpService("smtp.example.com");
    service.lookupHost = async (): Promise<string[]> => ["203.0.114.10"];

    const result = await service.send("a@test.com", "Hi", "<p>Hi</p>", "org-1");

    expect(result).toEqual({ sent: true, viaOrgConfig: true });
    expect(createdTransporters[0]._config).toMatchObject({ host: "203.0.114.10", tls: { servername: "smtp.example.com" } });
  });

  test("on a hosted install, an SMTP host that now resolves to cloud metadata is never connected to", async () => {
    const service = hostedSmtpService("rebind.example.com");
    service.lookupHost = async (): Promise<string[]> => ["169.254.169.254"];

    const result = await service.send("a@test.com", "Hi", "<p>Hi</p>", "org-1");

    expect(createdTransporters.length).toBe(0);
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: false, viaOrgConfig: false });
  });

  test("a self-hosted install may send through a local relay", async () => {
    const settings = makeSettingsService({
      provider: "smtp",
      from: "noreply@example.com",
      smtp: { host: "127.0.0.1", port: 25, user: null, pass: null, security: "none" },
      isOrgConfigured: true,
    }, true);
    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("a@test.com", "Hi", "<p>Hi</p>", "org-1");

    expect(createdTransporters[0]._config).toMatchObject({ host: "127.0.0.1" });
  });

  // --- Resend provider ---

  test("sends via Resend when DB config has resend provider and API key", async () => {
    const settings = makeSettingsService({
      provider: "resend",
      apiKey: "re_test_key",
      from: "noreply@example.com",
      smtp: null,
      isOrgConfigured: true,
    });

    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("client@test.com", "Hello", "<p>Hi</p>", "org-1");

    expect(mockResendSend).toHaveBeenCalledTimes(1);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  test("sends via env-var Resend when no organizationId is provided", async () => {
    const settings = makeSettingsService(null);
    const config = makeConfig({ RESEND_API_KEY: "re_env_key" });

    const service = new MailService(
      config as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    // No organizationId — uses the env-var Resend initialized in the constructor
    await service.send("client@test.com", "Subject", "<p>Body</p>");

    expect(mockResendSend).toHaveBeenCalledTimes(1);
  });

  // --- Silent skip when no provider ---

  test("silently skips sending when no provider is configured and no org ID", async () => {
    const settings = makeSettingsService(null);
    // No RESEND_API_KEY in env — this means this.resend is null
    const config = makeConfig({ RESEND_API_KEY: undefined });

    const service = new MailService(
      config as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    // Should not throw
    await service.send("someone@test.com", "Test", "<p>Body</p>");

    expect(mockResendSend).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalled();
  });

  test("falls back to env-var Resend when DB provider fails", async () => {
    const settings = makeSettingsService(null);
    settings.getEffectiveEmailConfig.mockImplementation(() =>
      Promise.reject(new Error("DB error")),
    );
    const config = makeConfig({ RESEND_API_KEY: "re_fallback_key" });

    const service = new MailService(
      config as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("someone@test.com", "Test", "<p>Body</p>", "org-1");

    // Should warn about the DB failure and fall back to env-var Resend
    expect(mockLogger.warn).toHaveBeenCalled();
    expect(mockResendSend).toHaveBeenCalledTimes(1);
  });

  test("silently skips when DB config has no provider and no env fallback", async () => {
    const settings = makeSettingsService({
      provider: null,
      apiKey: null,
      from: "noreply@example.com",
      smtp: null,
    });
    const config = makeConfig({ RESEND_API_KEY: undefined });

    const service = new MailService(
      config as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    await service.send("someone@test.com", "Test", "<p>Body</p>", "org-1");

    expect(mockResendSend).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });
  // --- Resend returns { error } instead of throwing ---

  test("DB-configured Resend error is logged and falls back to env-var Resend", async () => {
    let call = 0;
    mockResendSend.mockImplementation(() => {
      call += 1;
      return Promise.resolve(
        call === 1
          ? { data: null, error: { name: "validation_error", message: "Domain not verified" } }
          : { data: { id: "resend-id" }, error: null },
      );
    });
    const settings = makeSettingsService({
      provider: "resend",
      apiKey: "re_test_key",
      from: "noreply@example.com",
      smtp: null,
      isOrgConfigured: true,
    });
    const service = new MailService(
      makeConfig({ RESEND_API_KEY: "re_env_key" }) as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    const result = await service.send("client@test.com", "Hello", "<p>Hi</p>", "org-1");

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockResendSend).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ sent: true, viaOrgConfig: false });
  });

  test("DB-configured Resend error with no env fallback reports not sent", async () => {
    mockResendSend.mockImplementation(() =>
      Promise.resolve({ data: null, error: { name: "validation_error", message: "Domain not verified" } }),
    );
    const settings = makeSettingsService({
      provider: "resend",
      apiKey: "re_test_key",
      from: "noreply@example.com",
      smtp: null,
      isOrgConfigured: true,
    });
    const service = new MailService(
      makeConfig({ RESEND_API_KEY: undefined }) as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    const result = await service.send("client@test.com", "Hello", "<p>Hi</p>", "org-1");

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ sent: false, viaOrgConfig: false });
  });

  test("env-var Resend error is logged and reports not sent", async () => {
    mockResendSend.mockImplementation(() =>
      Promise.resolve({ data: null, error: { name: "invalid_api_key", message: "API key is invalid" } }),
    );
    const service = new MailService(
      makeConfig({ RESEND_API_KEY: "re_env_key" }) as unknown as ConfigService,
      makeSettingsService(null) as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    const result = await service.send("client@test.com", "Subject", "<p>Body</p>");

    expect(mockResendSend).toHaveBeenCalledTimes(1);
    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ sent: false, viaOrgConfig: false });
  });

  test("at most two sends run at once, and all of them complete", async () => {
    let active = 0;
    let peak = 0;
    mockResendSend.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { data: { id: "x" }, error: null };
    });
    const service = new MailService(
      makeConfig({ RESEND_API_KEY: "re_env" }) as unknown as ConfigService,
      makeSettingsService() as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) => service.send(`u${i}@test.com`, "Hi", "<p>x</p>")),
    );
    expect(results.every((r) => r.sent)).toBe(true);
    expect(mockResendSend).toHaveBeenCalledTimes(7);
    expect(peak).toBe(2);
  });

  test("a hung send times out and frees its slot, so later mail still goes out", async () => {
    const statics = MailService as unknown as { sendTimeoutMs: number };
    const original = statics.sendTimeoutMs;
    statics.sendTimeoutMs = 20;
    try {
      let calls = 0;
      mockResendSend.mockImplementation(() => {
        calls++;
        // The first two hang forever; later ones succeed.
        return calls <= 2
          ? new Promise(() => {})
          : Promise.resolve({ data: { id: "ok" }, error: null });
      });
      const service = new MailService(
        makeConfig({ RESEND_API_KEY: "re_env" }) as unknown as ConfigService,
        makeSettingsService() as unknown as SettingsService,
        mockLogger as unknown as PinoLogger,
        makePrisma() as unknown as PrismaService,
      );
      const results = await Promise.all(
        ["a", "b", "c"].map((u) => service.send(`${u}@test.com`, "Hi", "<p>x</p>")),
      );
      expect(results.map((r) => r.sent)).toEqual([false, false, true]);
    } finally {
      statics.sendTimeoutMs = original;
    }
  });

  // --- canSend: whether send() has any provider for a workspace ---

  describe("canSend", () => {
    function serviceWith(env: Record<string, string | undefined>, emailConfig: EmailConfig | null): MailService {
      return new MailService(
        makeConfig(env) as unknown as ConfigService,
        makeSettingsService(emailConfig) as unknown as SettingsService,
        mockLogger as unknown as PinoLogger,
        makePrisma() as unknown as PrismaService,
      );
    }

    test("is true when the server has RESEND_API_KEY, whatever the workspace has", async () => {
      expect(await serviceWith({ RESEND_API_KEY: "re_env" }, { provider: null }).canSend("org-1")).toBe(true);
      expect(await serviceWith({ RESEND_API_KEY: "re_env" }, null).canSend(undefined)).toBe(true);
    });

    test("is true when the workspace has its own SMTP server", async () => {
      const smtp = { host: "smtp.example.com", port: 587, user: "u", pass: "p", security: "starttls" };
      expect(await serviceWith({}, { provider: "smtp", smtp, isOrgConfigured: true }).canSend("org-1")).toBe(true);
    });

    test("is true when the workspace has its own Resend key", async () => {
      expect(await serviceWith({}, { provider: "resend", apiKey: "re_org", isOrgConfigured: true }).canSend("org-1")).toBe(true);
    });

    test("is false when neither the server nor the workspace can send", async () => {
      expect(await serviceWith({}, { provider: null, isOrgConfigured: false }).canSend("org-1")).toBe(false);
      expect(await serviceWith({}, null).canSend(undefined)).toBe(false);
    });

    test("is false for a half-configured workspace send() would not use", async () => {
      expect(await serviceWith({}, { provider: "resend", apiKey: null, isOrgConfigured: true }).canSend("org-1")).toBe(false);
      expect(await serviceWith({}, { provider: "smtp", smtp: null, isOrgConfigured: true }).canSend("org-1")).toBe(false);
    });

    // Fails closed: the invite rule treats "can send" as "verification required",
    // so a read error must not switch that rule off.
    test("logs and answers true when the workspace's config can't be read", async () => {
      const settings = makeSettingsService();
      settings.getEffectiveEmailConfig.mockImplementation(() => Promise.reject(new Error("db down")));
      const service = new MailService(
        makeConfig() as unknown as ConfigService,
        settings as unknown as SettingsService,
        mockLogger as unknown as PinoLogger,
        makePrisma() as unknown as PrismaService,
      );
      mockLogger.warn.mockClear();
      expect(await service.canSend("org-1")).toBe(true);
      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });

  // --- Connect-time SMTP rules ---

  test("a workspace refused private hosts never connects to a local relay", async () => {
    const settings = makeSettingsService({
      provider: "smtp",
      from: "noreply@example.com",
      smtp: { host: "127.0.0.1", port: 25, user: null, pass: null, security: "none" },
      isOrgConfigured: true,
    }, false);
    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    const result = await service.send("a@test.com", "Hi", "<p>Hi</p>", "org-2");

    expect(settings.smtpAllowsPrivateHosts).toHaveBeenCalledWith("org-2");
    expect(createdTransporters.length).toBe(0);
    expect(result).toEqual({ sent: false, viaOrgConfig: false });
  });

  test("a saved SMTP port outside the allowed list is never connected to", async () => {
    const settings = makeSettingsService({
      provider: "smtp",
      from: "noreply@example.com",
      smtp: { host: "127.0.0.1", port: 22, user: null, pass: null, security: "none" },
      isOrgConfigured: true,
    }, true);
    const service = new MailService(
      makeConfig() as unknown as ConfigService,
      settings as unknown as SettingsService,
      mockLogger as unknown as PinoLogger,
      makePrisma() as unknown as PrismaService,
    );

    const result = await service.send("a@test.com", "Hi", "<p>Hi</p>", "org-1");

    expect(createdTransporters.length).toBe(0);
    expect(result).toEqual({ sent: false, viaOrgConfig: false });
  });

  // --- Emails carrying a sign-in or credential token ---

  describe("sendAuthEmail", () => {
    const orgSmtp: EmailConfig = {
      provider: "smtp",
      from: "noreply@agency.example",
      smtp: { host: "smtp.agency.example", port: 587, user: null, pass: null, security: "starttls" },
      isOrgConfigured: true,
    };

    function authService(env: Record<string, string | undefined>, ties: Ties, emailConfig: EmailConfig | null = orgSmtp) {
      const settings = makeSettingsService(emailConfig, true);
      const prisma = makePrisma(ties);
      const service = new MailService(
        makeConfig(env) as unknown as ConfigService,
        settings as unknown as SettingsService,
        mockLogger as unknown as PinoLogger,
        prisma as unknown as PrismaService,
      );
      return { service, settings, prisma };
    }

    test("uses the server's provider whenever there is one, never the workspace's settings", async () => {
      const { service, settings, prisma } = authService({ RESEND_API_KEY: "re_env" }, { members: ["org-1"] });

      const result = await service.sendAuthEmail("victim@x.com", "Reset your password", "<p>link</p>", "u-1");

      expect(result).toEqual({ sent: true, viaOrgConfig: false });
      expect(mockResendSend).toHaveBeenCalledTimes(1);
      expect(settings.getEffectiveEmailConfig).not.toHaveBeenCalled();
      expect(createdTransporters.length).toBe(0);
      expect(prisma.member.findMany).not.toHaveBeenCalled();
    });

    test("without a server provider, uses the workspace's settings when the user belongs only to it", async () => {
      const { service } = authService({}, { members: ["org-1"], invitations: ["org-1"] });

      const result = await service.sendAuthEmail("client@x.com", "Sign in to Atrium", "<p>link</p>", "u-1");

      expect(result).toEqual({ sent: true, viaOrgConfig: true });
      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });

    test("without a server provider, a brand-new invitee gets it through the inviting workspace", async () => {
      const { service, prisma } = authService({}, { userId: null, invitations: ["org-1"] });

      expect(await service.authEmailSender("new@x.com")).toEqual({ organizationId: "org-1" });
      expect(prisma.member.findMany).not.toHaveBeenCalled();
    });

    test("looks up the account by address when no user id is given", async () => {
      const { service, prisma } = authService({}, { userId: "u-9", members: ["org-1", "org-2"] });

      expect(await service.authEmailSender("Jane@X.com")).toBeNull();
      expect(prisma.user.findFirst).toHaveBeenCalledWith({
        where: { email: { equals: "Jane@X.com", mode: "insensitive" } },
        select: { id: true },
      });
      expect(prisma.member.findMany).toHaveBeenCalledWith({ where: { userId: "u-9" }, select: { organizationId: true } });
    });

    test.each([
      ["a member of another workspace too", { members: ["org-1", "org-2"] }],
      ["invited to another workspace", { members: ["org-1"], invitations: ["org-2"] }],
      ["invited by two workspaces", { userId: null, invitations: ["org-1", "org-2"] }],
      ["tied to no workspace", { members: [], invitations: [] }],
    ])("without a server provider, is not sent when the user is %s", async (_label: string, ties: Ties) => {
      const { service } = authService({}, ties);
      mockLogger.warn.mockClear();

      const result = await service.sendAuthEmail("victim@x.com", "Reset your password", "<p>link</p>", "u-1");

      expect(result).toEqual({ sent: false, viaOrgConfig: false });
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockResendSend).not.toHaveBeenCalled();
      expect(mockLogger.warn).toHaveBeenCalled();
    });

    test("is not sent when the one workspace has no mail settings of its own", async () => {
      const { service } = authService({}, { members: ["org-1"] }, { provider: null, isOrgConfigured: false });

      expect(await service.canSendAuthEmail("client@x.com", "u-1")).toBe(false);
    });

    test("logs and reports not sent when the ties can't be read", async () => {
      const { service, prisma } = authService({}, {});
      prisma.member.findMany.mockImplementation(() => Promise.reject(new Error("db down")));
      mockLogger.error.mockClear();

      expect(await service.sendAuthEmail("a@x.com", "Sign in", "<p/>", "u-1")).toEqual({ sent: false, viaOrgConfig: false });
      expect(mockLogger.error).toHaveBeenCalled();
    });

    test("an ordinary email still goes through the workspace's settings with a server provider present", async () => {
      const { service } = authService({ RESEND_API_KEY: "re_env" }, { members: ["org-1", "org-2"] });

      const result = await service.send("client@x.com", "New invoice", "<p>invoice</p>", "org-1");

      expect(result).toEqual({ sent: true, viaOrgConfig: true });
      expect(mockSendMail).toHaveBeenCalledTimes(1);
      expect(mockResendSend).not.toHaveBeenCalled();
    });
  });
});
