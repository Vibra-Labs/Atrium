import { Injectable, ConflictException, BadRequestException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { PrismaService } from "../prisma/prisma.service";
import { UpdateSettingsDto } from "./settings.dto";
import { setSentryEnabled } from "../instrument";
import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from "crypto";
import dns from "node:dns/promises";
import { isValidTimeZone } from "../common/helpers/local-time";
import { insecureCookiesInProduction } from "../common/helpers/secure-cookies";
import { SMTP_DEFAULT_PORTS, SMTP_PORT_MESSAGE } from "@atrium/shared";
import { resolveSmtpSecurity, smtpErrorLogFields, smtpErrorMessage } from "../mail/smtp-security";
import type { SmtpConfig } from "../mail/smtp-security";
import { isAllowedSmtpPort, lookupAll, resolveSmtpConnection, SmtpPortError, smtpAllowsPrivateHosts } from "../mail/smtp-host-guard";
import type { LookupAll } from "../mail/smtp-host-guard";
import { SsrfError } from "../embeds/safe-fetch";
import { domainVerificationRecord, txtRecordsContain } from "./custom-domain-verification";
import type { DomainVerificationRecord } from "./custom-domain-verification";

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const EMAIL_CONFIG_TTL_MS = 60_000;
/** Why an SMTP host was refused, whether it is private or does not resolve at all. */
const SMTP_HOST_REFUSED_MESSAGE = "SMTP host must resolve to a public address";

/** A DNS lookup that found no such record (as opposed to a resolver failure). */
function isDnsNotFound(err: unknown): boolean {
  const code: string | undefined = (err as { code?: string }).code;
  return code === "ENODATA" || code === "ENOTFOUND" || code === "ESERVFAIL";
}

export interface CustomDomainState {
  customDomain: string | null;
  /** Ownership proven with the TXT record; only then is the domain served. */
  verified: boolean;
  /** The TXT record to add, while the domain is unverified. */
  verification: DomainVerificationRecord | null;
}

export interface CustomDomainVerifyResult {
  verified: boolean;
  domain?: string;
  reason?: string;
  /** Set when ownership is proven but the CNAME does not point here yet. */
  cnameWarning?: string;
}

/** The DNS lookups the service makes; replaced in tests. */
export interface SettingsDns {
  resolveTxt(name: string): Promise<string[][]>;
  resolveCname(name: string): Promise<string[]>;
  lookupAll: LookupAll;
}

export interface EffectiveEmailConfig {
  provider: string | null;
  apiKey: string | null;
  from: string;
  isOrgConfigured: boolean;
  smtp: SmtpConfig | null;
}

@Injectable()
export class SettingsService {
  private encryptionKey: Buffer;
  private domainVerificationKey: Buffer;
  resolver: SettingsDns = {
    resolveTxt: (name: string): Promise<string[][]> => dns.resolveTxt(name),
    resolveCname: (name: string): Promise<string[]> => dns.resolveCname(name),
    lookupAll,
  };
  private emailConfigCache = new Map<
    string,
    { value: Promise<EffectiveEmailConfig>; expiresAt: number }
  >();

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    @InjectPinoLogger(SettingsService.name) private readonly logger: PinoLogger,
  ) {
    const secret = this.config.getOrThrow<string>("BETTER_AUTH_SECRET");
    // Derive a dedicated encryption key using HKDF so the auth signing
    // secret is never reused directly as AES key material.
    this.encryptionKey = Buffer.from(
      hkdfSync("sha256", secret, "atrium-settings-encryption", "aes-256-gcm-key", 32),
    );
    this.domainVerificationKey = Buffer.from(
      hkdfSync("sha256", secret, "atrium-domain-verification", "hmac-sha256-key", 32),
    );
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv(ENCRYPTION_ALGORITHM, this.encryptionKey, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    // Format: iv:authTag:ciphertext (all hex)
    return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
  }

  decrypt(encryptedValue: string): string {
    try {
      const [ivHex, authTagHex, ciphertextHex] = encryptedValue.split(":");
      const iv = Buffer.from(ivHex, "hex");
      const authTag = Buffer.from(authTagHex, "hex");
      const ciphertext = Buffer.from(ciphertextHex, "hex");
      const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, this.encryptionKey, iv);
      decipher.setAuthTag(authTag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
    } catch {
      this.logger.warn("Failed to decrypt settings value — returning empty string");
      return "";
    }
  }

  async getSettings(organizationId: string) {
    const settings = await this.prisma.systemSettings.upsert({
      where: { organizationId },
      create: { organizationId },
      update: {},
    });

    // Mask sensitive fields for API responses
    return {
      ...settings,
      resendApiKey: settings.resendApiKey ? "••••••••" : null,
      smtpPass: settings.smtpPass ? "••••••••" : null,
      smtpSecurity: resolveSmtpSecurity(settings.smtpSecurity, settings.smtpSecure, settings.smtpPort),
      paymentDetails: settings.paymentDetails ? "••••••••" : null,
      stripeSecretKey: settings.stripeSecretKey ? "••••••••" : null,
      stripeWebhookSecret: settings.stripeWebhookSecret ? "••••••••" : null,
      // Instance-wide, not stored: lets the dashboard warn an owner that
      // sign-in cookies travel over plain HTTP.
      insecureCookies: insecureCookiesInProduction(),
    };
  }

  async updateSettings(organizationId: string, dto: UpdateSettingsDto) {
    const data: Record<string, unknown> = {};

    // Copy non-sensitive fields directly
    if (dto.emailProvider !== undefined) data.emailProvider = dto.emailProvider;
    if (dto.emailFrom !== undefined) data.emailFrom = dto.emailFrom;
    if (dto.smtpPort !== undefined) {
      if (dto.smtpPort !== null && !isAllowedSmtpPort(dto.smtpPort)) throw new BadRequestException(SMTP_PORT_MESSAGE);
      data.smtpPort = dto.smtpPort;
    }
    if (dto.smtpHost !== undefined) {
      if (dto.smtpHost) await this.assertSmtpHostAllowed(organizationId, dto.smtpHost);
      data.smtpHost = dto.smtpHost;
    }
    if (dto.smtpUser !== undefined) data.smtpUser = dto.smtpUser;
    if (dto.smtpSecurity !== undefined) {
      data.smtpSecurity = dto.smtpSecurity;
    } else if (dto.smtpSecure !== undefined) {
      // An older client sent only the checkbox: let it decide again.
      data.smtpSecure = dto.smtpSecure;
      data.smtpSecurity = null;
    }
    if (dto.maxFileSizeMb !== undefined) data.maxFileSizeMb = dto.maxFileSizeMb;
    if (dto.paymentInstructions !== undefined) data.paymentInstructions = dto.paymentInstructions;
    if (dto.paymentMethod !== undefined) data.paymentMethod = dto.paymentMethod;
    if (dto.plainHttpNoticeDismissed !== undefined) data.plainHttpNoticeDismissed = dto.plainHttpNoticeDismissed;
    if (dto.timezone !== undefined) {
      if (dto.timezone !== null && !isValidTimeZone(dto.timezone)) {
        throw new BadRequestException("timezone must be an IANA zone such as Europe/Berlin");
      }
      data.timezone = dto.timezone;
    }
    if (dto.telemetryEnabled !== undefined) {
      data.telemetryEnabled = dto.telemetryEnabled;
      // Keep the in-process Sentry client in sync so errors are captured
      // immediately without requiring a restart.
      if (dto.telemetryEnabled === true || dto.telemetryEnabled === false) {
        setSentryEnabled(dto.telemetryEnabled);
      }
    }

    // Encrypt sensitive fields
    if (dto.resendApiKey !== undefined) {
      data.resendApiKey = dto.resendApiKey ? this.encrypt(dto.resendApiKey) : null;
    }
    if (dto.smtpPass !== undefined) {
      data.smtpPass = dto.smtpPass ? this.encrypt(dto.smtpPass) : null;
    }
    if (dto.paymentDetails !== undefined) {
      data.paymentDetails = dto.paymentDetails ? this.encrypt(dto.paymentDetails) : null;
    }

    const settings = await this.prisma.systemSettings.upsert({
      where: { organizationId },
      create: { organizationId, ...data },
      update: data,
    });
    this.emailConfigCache.delete(organizationId);

    return {
      ...settings,
      resendApiKey: settings.resendApiKey ? "••••••••" : null,
      smtpPass: settings.smtpPass ? "••••••••" : null,
      smtpSecurity: resolveSmtpSecurity(settings.smtpSecurity, settings.smtpSecure, settings.smtpPort),
      paymentDetails: settings.paymentDetails ? "••••••••" : null,
      stripeSecretKey: settings.stripeSecretKey ? "••••••••" : null,
      stripeWebhookSecret: settings.stripeWebhookSecret ? "••••••••" : null,
    };
  }

  async getPaymentInstructions(organizationId: string) {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId },
    });

    return {
      paymentInstructions: settings?.paymentInstructions ?? null,
      paymentMethod: settings?.paymentMethod ?? null,
      stripeConnectEnabled: settings?.stripeConnectEnabled ?? false,
    };
  }

  /**
   * Cached per organization for EMAIL_CONFIG_TTL_MS (a project update to 30 clients would otherwise
   * read and decrypt it 30 times). The cache is per process: saving settings clears it here, other
   * instances pick the change up when their entry expires.
   */
  getEffectiveEmailConfig(organizationId: string): Promise<EffectiveEmailConfig> {
    const now = Date.now();
    const cached = this.emailConfigCache.get(organizationId);
    if (cached && cached.expiresAt > now) return cached.value;
    // Expired entries hold decrypted secrets: drop them all rather than letting them linger.
    for (const [key, entry] of this.emailConfigCache) {
      if (entry.expiresAt <= now) this.emailConfigCache.delete(key);
    }
    const value = this.loadEffectiveEmailConfig(organizationId);
    this.emailConfigCache.set(organizationId, { value, expiresAt: now + EMAIL_CONFIG_TTL_MS });
    // Never cache a failure.
    value.catch(() => {
      if (this.emailConfigCache.get(organizationId)?.value === value) this.emailConfigCache.delete(organizationId);
    });
    return value;
  }

  private async loadEffectiveEmailConfig(organizationId: string): Promise<EffectiveEmailConfig> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId },
    });

    const provider =
      settings?.emailProvider ??
      (this.config.get("RESEND_API_KEY") ? "resend" : null);

    const apiKey = settings?.resendApiKey
      ? this.decrypt(settings.resendApiKey)
      : this.config.get("RESEND_API_KEY") ?? null;

    const from: string =
      settings?.emailFrom ??
      this.config.get("EMAIL_FROM") ??
      "noreply@atrium.local";

    return {
      provider,
      apiKey,
      from,
      isOrgConfigured: !!settings?.emailProvider,
      smtp: provider === "smtp" ? this.smtpConfig(settings) : null,
    };
  }

  private smtpConfig(
    settings: { smtpHost: string | null; smtpPort: number | null; smtpUser: string | null; smtpPass: string | null; smtpSecure: boolean; smtpSecurity: string | null } | null,
  ): SmtpConfig {
    const security = resolveSmtpSecurity(settings?.smtpSecurity, settings?.smtpSecure, settings?.smtpPort);
    return {
      host: settings?.smtpHost ?? null,
      port: settings?.smtpPort ?? SMTP_DEFAULT_PORTS[security],
      user: settings?.smtpUser ?? null,
      pass: settings?.smtpPass ? this.decrypt(settings.smtpPass) : null,
      security,
    };
  }

  async getEffectiveMaxFileSize(organizationId: string): Promise<number> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId },
    });

    if (settings?.maxFileSizeMb) return settings.maxFileSizeMb;

    const envMax = this.config.get("MAX_FILE_SIZE_MB");
    if (envMax) return parseInt(envMax, 10);

    return 50;
  }

  /**
   * Whether this workspace may use a private SMTP host; see smtpAllowsPrivateHosts.
   * The first workspace is the earliest created, ties broken by id.
   */
  smtpAllowsPrivateHosts(organizationId: string | undefined): Promise<boolean> {
    return smtpAllowsPrivateHosts(this.config, organizationId, async (): Promise<string | null> => {
      const first: { id: string } | null = await this.prisma.organization.findFirst({
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      return first?.id ?? null;
    });
  }

  /**
   * Unless this workspace may use private hosts, an SMTP host must resolve only
   * to public addresses, so a workspace cannot use the mailer to reach the
   * server's own network. Sends check again at connect time, since DNS can
   * change after saving.
   */
  private async assertSmtpHostAllowed(organizationId: string, host: string): Promise<void> {
    if (await this.smtpAllowsPrivateHosts(organizationId)) return;
    try {
      await resolveSmtpConnection(
        { host, port: SMTP_DEFAULT_PORTS.starttls, user: null, pass: null, security: "none" },
        false,
        this.resolver.lookupAll,
      );
    } catch (err: unknown) {
      this.logger.warn({ host, error: err instanceof Error ? err.message : String(err) }, "Refused SMTP host");
      // One message whatever the reason, so a workspace can't probe which internal hostnames exist.
      throw new BadRequestException(SMTP_HOST_REFUSED_MESSAGE);
    }
  }

  private customDomainState(organizationId: string, domain: string | null, verifiedAt: Date | null): CustomDomainState {
    if (!domain) return { customDomain: null, verified: false, verification: null };
    const verified: boolean = verifiedAt !== null;
    return {
      customDomain: domain,
      verified,
      verification: verified ? null : domainVerificationRecord(this.domainVerificationKey, organizationId, domain),
    };
  }

  async saveCustomDomain(organizationId: string, domain: string): Promise<CustomDomainState> {
    const webUrl = this.config.get<string>("WEB_URL") ?? "";
    const mainHostname = webUrl ? new URL(webUrl).hostname : "";
    if (mainHostname && domain === mainHostname) {
      throw new BadRequestException("Cannot use the main application domain as a custom domain.");
    }

    const current = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { customDomain: true, customDomainVerifiedAt: true },
    });
    // Re-saving the same domain keeps its verification; a new domain must be proven again.
    const verifiedAt: Date | null = current?.customDomain === domain ? current.customDomainVerifiedAt : null;

    try {
      const org = await this.prisma.$transaction(async (tx) => {
        // An unproven claim by another workspace does not block the real owner;
        // whoever adds the TXT record first keeps the domain.
        await tx.organization.updateMany({
          where: { customDomain: domain, customDomainVerifiedAt: null, id: { not: organizationId } },
          data: { customDomain: null },
        });
        return tx.organization.update({
          where: { id: organizationId },
          data: { customDomain: domain, customDomainVerifiedAt: verifiedAt },
          select: { customDomain: true, customDomainVerifiedAt: true },
        });
      });
      return this.customDomainState(organizationId, org.customDomain, org.customDomainVerifiedAt);
    } catch (err: unknown) {
      if ((err as { code?: string }).code === "P2002") {
        throw new ConflictException("This domain is already in use by another organization.");
      }
      throw err;
    }
  }

  async removeCustomDomain(organizationId: string): Promise<CustomDomainState> {
    await this.prisma.organization.update({
      where: { id: organizationId },
      data: { customDomain: null, customDomainVerifiedAt: null },
      select: { id: true },
    });
    return this.customDomainState(organizationId, null, null);
  }

  async getCustomDomain(organizationId: string): Promise<CustomDomainState> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { customDomain: true, customDomainVerifiedAt: true },
    });
    return this.customDomainState(organizationId, org?.customDomain ?? null, org?.customDomainVerifiedAt ?? null);
  }

  /**
   * Proves control of the saved domain by its _atrium-verify TXT record and, once
   * found, marks it verified so it is served. Also reports whether the CNAME points here.
   */
  async verifyCustomDomain(organizationId: string): Promise<CustomDomainVerifyResult> {
    const org = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { customDomain: true, customDomainVerifiedAt: true },
    });
    const domain: string | null = org?.customDomain ?? null;
    if (!domain) return { verified: false, reason: "No domain configured" };

    if (!org?.customDomainVerifiedAt) {
      const record: DomainVerificationRecord = domainVerificationRecord(this.domainVerificationKey, organizationId, domain);
      let records: string[][] = [];
      try {
        records = await this.resolver.resolveTxt(record.name);
      } catch (err: unknown) {
        if (!isDnsNotFound(err)) throw err;
        this.logger.info({ domain, code: (err as { code?: string }).code }, "Custom domain verification record not found");
      }
      if (!txtRecordsContain(records, record.value)) {
        return {
          verified: false,
          domain,
          reason: `No TXT record ${record.name} with value ${record.value} found. DNS may still be propagating.`,
        };
      }
      // Only mark it if this workspace still holds the domain.
      await this.prisma.organization.updateMany({
        where: { id: organizationId, customDomain: domain },
        data: { customDomainVerifiedAt: new Date() },
      });
    }

    const cnameWarning: string | undefined = await this.cnameWarning(domain);
    return { verified: true, domain, ...(cnameWarning ? { cnameWarning } : {}) };
  }

  /** Why the domain's CNAME does not route here yet, or undefined when it does. */
  private async cnameWarning(domain: string): Promise<string | undefined> {
    const webUrl = this.config.get<string>("WEB_URL") ?? "";
    const mainDomain = webUrl ? new URL(webUrl).hostname.toLowerCase() : "";
    if (!mainDomain) return "MAIN_DOMAIN not configured on this instance";

    const normalize = (s: string) => s.replace(/\.$/, "").toLowerCase();

    try {
      const cnames = await this.resolver.resolveCname(domain);
      if (cnames.some((c) => normalize(c) === mainDomain)) return undefined;
      return `CNAME points to ${cnames[0] ?? "unknown"}, expected ${mainDomain}`;
    } catch (err: unknown) {
      if (isDnsNotFound(err)) return "No CNAME record found. DNS may still be propagating";
      throw err;
    }
  }

  async testEmailConfig(organizationId: string, recipientEmail: string): Promise<{ success: boolean; message: string }> {
    const emailConfig = await this.getEffectiveEmailConfig(organizationId);

    if (!emailConfig.provider) {
      return { success: false, message: "No email provider configured" };
    }

    const subject = "Atrium - Test Email";
    const html = `<p>This is a test email from Atrium to verify your email configuration is working correctly.</p><p>If you received this, your email settings are configured properly.</p>`;
    try {
      if (emailConfig.provider === "resend") {
        if (!emailConfig.apiKey) {
          return { success: false, message: "Resend API key not configured" };
        }
        const { Resend } = await import("resend");
        const resend = new Resend(emailConfig.apiKey);
        // Resend reports failures in the result rather than throwing. Its messages come from
        // Resend's own API, not from a host the workspace chose, so they are safe to show.
        const { error } = await resend.emails.send({ from: emailConfig.from, to: recipientEmail, subject, html });
        if (error) {
          this.logger.warn({ recipientEmail, errorName: error.name, error: error.message }, "Test email failed");
          return { success: false, message: `Failed to send test email: ${error.message}` };
        }
      } else if (emailConfig.provider === "smtp") {
        const nodemailer = await import("nodemailer");
        const allowPrivate: boolean = await this.smtpAllowsPrivateHosts(organizationId);
        const options = await resolveSmtpConnection(emailConfig.smtp!, allowPrivate, this.resolver.lookupAll);
        const transporter = nodemailer.createTransport(options);
        await transporter.sendMail({ from: emailConfig.from, to: recipientEmail, subject, html });
      }

      this.logger.info({ recipientEmail }, "Test email sent successfully");
      return { success: true, message: "Test email sent" };
    } catch (err) {
      const smtp: SmtpConfig | null = emailConfig.smtp;
      this.logger.warn({ recipientEmail, ...smtpErrorLogFields(err, smtp) }, "Test email failed");
      return { success: false, message: `Failed to send test email: ${this.testEmailErrorMessage(err, smtp)}` };
    }
  }

  /** Only our own wording: the mail server's reply is never shown (see SMTP_ERROR). */
  private testEmailErrorMessage(err: unknown, smtp: SmtpConfig | null): string {
    if (err instanceof SmtpPortError) return SMTP_PORT_MESSAGE;
    if (err instanceof SsrfError) return SMTP_HOST_REFUSED_MESSAGE;
    if (!smtp) return "The email couldn't be sent";
    return smtpErrorMessage(err, smtp.security, smtp.port);
  }
}
