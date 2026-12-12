import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { Resend } from "resend";
import * as nodemailer from "nodemailer";
import { SettingsService } from "../settings/settings.service";
import { PrismaService } from "../prisma/prisma.service";
import { lookupAll, resolveSmtpConnection } from "./smtp-host-guard";
import type { LookupAll } from "./smtp-host-guard";
import { smtpErrorLogFields } from "./smtp-security";
import type { SmtpConfig, SmtpTransportOptions } from "./smtp-security";

const MAX_CONCURRENT_SENDS = 2;

/**
 * Addresses the public demo workspace uses. Nothing is ever sent to them.
 *
 * The rule is on the address rather than the workspace on purpose: most mail
 * originates in scheduled tasks, which no request guard sees, and some — like
 * trial-emails.task.ts — pass no organizationId at all. The demo seed refuses
 * any address outside this domain and the demo blocks invites, so every demo
 * recipient is covered. Attempting them would bounce and spend the real
 * domain's sending reputation.
 */
export const DEMO_EMAIL_DOMAIN = "@demo.invalid";

export interface SendResult {
  sent: boolean;
  viaOrgConfig: boolean;
}

/**
 * Who may carry an email that signs someone in or changes their credentials:
 * the server's own provider (`organizationId: undefined`) or one workspace's
 * mail settings. See MailService.authEmailSender.
 */
export interface AuthEmailSender {
  organizationId: string | undefined;
}

export function isDemoRecipient(to: string): boolean {
  return to.trim().toLowerCase().endsWith(DEMO_EMAIL_DOMAIN);
}

/** Runs at most `max` tasks at once; a finished task hands its slot straight to the next waiter. */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

@Injectable()
export class MailService {
  private static sendTimeoutMs = 30_000;
  private readonly limitSend = createLimiter(MAX_CONCURRENT_SENDS);
  private resend: Resend | null;
  private from: string;
  private static readonly SMTP_CACHE_TTL_MS = 5 * 60 * 1000;
  private smtpTransporters = new Map<string, { transporter: nodemailer.Transporter; createdAt: number }>();
  /** Resolves SMTP hosts for the private-address check; replaced in tests. */
  lookupHost: LookupAll = lookupAll;

  constructor(
    private config: ConfigService,
    private settingsService: SettingsService,
    @InjectPinoLogger(MailService.name) private readonly logger: PinoLogger,
    private prisma: PrismaService,
  ) {
    // Initialize default Resend client from env vars (fallback)
    const apiKey = this.config.get("RESEND_API_KEY");
    this.resend = apiKey ? new Resend(apiKey) : null;
    this.from = this.config.get("EMAIL_FROM", "noreply@atrium.local");
  }

  /**
   * A cached transporter keeps the address checked when it was built, so a host
   * re-pointed at a private address is only reached again after a fresh check.
   */
  private async getSmtpTransporter(smtp: SmtpConfig, organizationId?: string): Promise<nodemailer.Transporter> {
    const key = `${organizationId ?? "default"}:${smtp.host}:${smtp.port}:${smtp.user}:${smtp.security}`;
    const cached = this.smtpTransporters.get(key);
    if (cached && Date.now() - cached.createdAt < MailService.SMTP_CACHE_TTL_MS) {
      return cached.transporter;
    }
    if (cached) {
      this.smtpTransporters.delete(key);
    }
    const allowPrivate: boolean = await this.settingsService.smtpAllowsPrivateHosts(organizationId);
    const options: SmtpTransportOptions = await resolveSmtpConnection(smtp, allowPrivate, this.lookupHost);
    const transporter = nodemailer.createTransport(options);
    this.smtpTransporters.set(key, { transporter, createdAt: Date.now() });
    return transporter;
  }

  /**
   * Whether send() has a provider for this workspace: its own Resend or SMTP
   * settings (as deliver() would use them), or the server's RESEND_API_KEY.
   * Says nothing about whether a send would actually succeed.
   *
   * Fails closed: if the settings can't be read it answers true, so callers
   * that relax a rule when mail is unavailable (invite email verification)
   * keep the rule on instead of switching it off on a transient error.
   */
  async canSend(organizationId?: string): Promise<boolean> {
    if (this.resend) return true;
    if (!organizationId) return false;
    try {
      const emailConfig = await this.settingsService.getEffectiveEmailConfig(organizationId);
      if (!emailConfig.isOrgConfigured) return false;
      if (emailConfig.provider === "resend") return Boolean(emailConfig.apiKey);
      if (emailConfig.provider === "smtp") return Boolean(emailConfig.smtp);
      return false;
    } catch (err) {
      this.logger.warn(
        { error: err instanceof Error ? err.message : String(err), organizationId },
        "Could not read the workspace's email settings; assuming mail can be sent",
      );
      return true;
    }
  }

  /**
   * Who may deliver an email carrying a sign-in or credential token (magic link,
   * email verification, password reset) to this address, or null when no one may.
   *
   * A workspace's own mail settings can point at a server its admin controls,
   * so whatever goes through them can be read by that admin. Hence:
   * - the server's provider (RESEND_API_KEY) whenever there is one;
   * - otherwise a workspace's settings only when every membership of the
   *   account (`userId`, or the account with this address) and every open
   *   invitation to the address is in that one workspace, so the admin who
   *   could read the link could only ever reach their own workspace with it;
   * - otherwise no one.
   * Throws when the database can't be read; callers decide how to fail.
   */
  async authEmailSender(to: string, userId?: string): Promise<AuthEmailSender | null> {
    if (this.resend) return { organizationId: undefined };
    const organizationIds: Set<string> = await this.tiedOrganizationIds(to, userId);
    if (organizationIds.size !== 1) return null;
    const [organizationId] = organizationIds;
    return (await this.canSend(organizationId)) ? { organizationId } : null;
  }

  /** Whether sendAuthEmail could send to this address. See authEmailSender. */
  async canSendAuthEmail(to: string, userId?: string): Promise<boolean> {
    return (await this.authEmailSender(to, userId)) !== null;
  }

  /**
   * Sends an email that signs someone in or changes their credentials, through
   * only the provider authEmailSender allows. Every other email uses send().
   */
  async sendAuthEmail(to: string, subject: string, html: string, userId?: string): Promise<SendResult> {
    let sender: AuthEmailSender | null;
    try {
      sender = await this.authEmailSender(to, userId);
    } catch (err) {
      this.logger.error({ error: err instanceof Error ? err.message : String(err), subject }, "Auth email not sent: could not check who may send it");
      return { sent: false, viaOrgConfig: false };
    }
    if (!sender) {
      this.logger.warn(
        { subject },
        "Auth email not sent: no server email provider, and the recipient is not tied to exactly one workspace with its own email settings",
      );
      return { sent: false, viaOrgConfig: false };
    }
    return this.send(to, subject, html, sender.organizationId);
  }

  /** Every workspace the address is a member of or has an open invitation to. */
  private async tiedOrganizationIds(email: string, userId?: string): Promise<Set<string>> {
    let accountId: string | undefined = userId;
    if (!accountId) {
      const user: { id: string } | null = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true },
      });
      accountId = user?.id;
    }
    const members: { organizationId: string }[] = accountId
      ? await this.prisma.member.findMany({ where: { userId: accountId }, select: { organizationId: true } })
      : [];
    const invitations: { organizationId: string }[] = await this.prisma.invitation.findMany({
      where: { email: { equals: email, mode: "insensitive" }, status: "pending", expiresAt: { gt: new Date() } },
      select: { organizationId: true },
    });
    return new Set([...members, ...invitations].map((row: { organizationId: string }) => row.organizationId));
  }

  /** Sends are capped at MAX_CONCURRENT_SENDS at a time so a burst stays under provider rate limits. */
  send(
    to: string,
    subject: string,
    html: string,
    organizationId?: string,
  ): Promise<{ sent: boolean; viaOrgConfig: boolean }> {
    if (isDemoRecipient(to)) {
      this.logger.info({ to, subject }, "Email not sent: demo recipient");
      return Promise.resolve({ sent: false, viaOrgConfig: false });
    }
    return this.limitSend(() => this.deliverWithTimeout(to, subject, html, organizationId));
  }

  /**
   * A hung provider call must not hold a send slot forever: give up on it and free the slot.
   * The abandoned send may still complete, so a timeout means "unknown"; callers must not retry on it.
   */
  private async deliverWithTimeout(
    to: string,
    subject: string,
    html: string,
    organizationId?: string,
  ): Promise<{ sent: boolean; viaOrgConfig: boolean }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ sent: boolean; viaOrgConfig: boolean }>((resolve) => {
      timer = setTimeout(() => {
        this.logger.error({ to, subject }, `Email send timed out after ${MailService.sendTimeoutMs} ms; giving up`);
        resolve({ sent: false, viaOrgConfig: false });
      }, MailService.sendTimeoutMs);
    });
    try {
      return await Promise.race([this.deliver(to, subject, html, organizationId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async deliver(
    to: string,
    subject: string,
    html: string,
    organizationId?: string,
  ): Promise<{ sent: boolean; viaOrgConfig: boolean }> {
    if (organizationId) {
      let smtp: SmtpConfig | null = null;
      try {
        const emailConfig = await this.settingsService.getEffectiveEmailConfig(organizationId);
        smtp = emailConfig.smtp;

        if (
          emailConfig.isOrgConfigured &&
          emailConfig.provider === "resend" &&
          emailConfig.apiKey
        ) {
          const resend = new Resend(emailConfig.apiKey);
          const { error } = await resend.emails.send({
            from: emailConfig.from,
            to,
            subject,
            html,
          });
          if (error) {
            this.logResendError(error, to, subject, "DB-configured Resend failed, falling back to env vars");
          } else {
            this.logger.info({ to, subject }, "Email sent via DB-configured Resend");
            return { sent: true, viaOrgConfig: true };
          }
        }

        if (
          emailConfig.isOrgConfigured &&
          emailConfig.provider === "smtp" &&
          emailConfig.smtp
        ) {
          const transporter = await this.getSmtpTransporter(emailConfig.smtp, organizationId);
          await transporter.sendMail({
            from: emailConfig.from,
            to,
            subject,
            html,
          });
          this.logger.info({ to, subject }, "Email sent via DB-configured SMTP");
          return { sent: true, viaOrgConfig: true };
        }
      } catch (err) {
        this.logger.warn(
          { ...smtpErrorLogFields(err, smtp), organizationId },
          "Failed to send via DB email config, falling back to env vars",
        );
      }
    }

    if (!this.resend) {
      this.logger.info({ to, subject }, "Email not sent (no email provider configured)");
      return { sent: false, viaOrgConfig: false };
    }

    const { error } = await this.resend.emails.send({
      from: this.from,
      to,
      subject,
      html,
    });
    if (error) {
      this.logResendError(error, to, subject, "Email not sent: env-var Resend failed");
      return { sent: false, viaOrgConfig: false };
    }
    this.logger.info({ to, subject }, "Email sent via env-var Resend");
    return { sent: true, viaOrgConfig: false };
  }

  /** Resend v4 reports failures in the return value instead of throwing. */
  private logResendError(error: { name: string; message: string }, to: string, subject: string, msg: string): void {
    this.logger.error({ errorName: error.name, error: error.message, to, subject }, msg);
  }
}
