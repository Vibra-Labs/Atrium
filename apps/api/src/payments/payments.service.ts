import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ServiceUnavailableException,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createHmac, timingSafeEqual } from "crypto";
import Stripe from "stripe";
import type { Prisma } from "@atrium/database";
import * as Sentry from "@sentry/nestjs";
import { PrismaService } from "../prisma/prisma.service";
import { StripeService } from "../billing/stripe.service";
import { SettingsService } from "../settings/settings.service";
import { NotificationsService } from "../notifications/notifications.service";
import { ContactSyncService } from "../contact-sync/contact-sync.service";
import { calculateInvoiceTotal } from "./invoice-total";
import { CLIENT_HIDDEN_STATUSES } from "../invoices/invoices.service";
import { publicApiUrl } from "../common/helpers/public-api-url";
import { fromStripeAmount, toStripeAmount } from "@atrium/shared";
import { getCurrency, invoiceCurrency, isSupportedCurrency, workspaceCurrency } from "../common/helpers/currency";

interface StripeConfig {
  stripe: Stripe;
  stripeAccount?: string;
}

/** True when Stripe says the requested object does not exist. */
function isStripeResourceMissing(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { code, statusCode } = err as { code?: unknown; statusCode?: unknown };
  return code === "resource_missing" || statusCode === 404;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  private readonly CAPABILITY_MAP: Record<string, string> = {
    card_payments: "card",
    link_payments: "link",
    us_bank_account_ach_payments: "us_bank_account",
    sepa_debit_payments: "sepa_debit",
    ideal_payments: "ideal",
    bacs_debit_payments: "bacs_debit",
    klarna_payments: "klarna",
    afterpay_clearpay_payments: "afterpay_clearpay",
    affirm_payments: "affirm",
    cashapp_payments: "cashapp",
  };
  private readonly webUrl: string;
  private readonly apiUrl: string;
  private readonly appOrigin: string;
  private readonly hmacSecret: string;

  /** Events the per-org (direct keys) webhook endpoint is registered for. */
  static readonly WEBHOOK_EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
  ];

  private static readonly PAYMENTS_CLEAR_DATA = {
    stripeSecretKey: null,
    stripeWebhookSecret: null,
    stripeConnectAccountId: null,
    stripeConnectEnabled: false,
    stripeConnectLivemode: false,
  } as const;

  constructor(
    private prisma: PrismaService,
    private stripeService: StripeService,
    private settingsService: SettingsService,
    private config: ConfigService,
    private notifications: NotificationsService,
    private contactSync: ContactSyncService,
  ) {
    this.webUrl = this.config.get("WEB_URL", "http://localhost:3000");
    this.apiUrl = publicApiUrl(this.config);
    this.appOrigin = new URL(this.webUrl).origin;
    this.hmacSecret = this.config.getOrThrow<string>("BETTER_AUTH_SECRET");
  }

  // ── Helpers ──

  isConnectMode(): boolean {
    return !!this.config.get<string>("STRIPE_CONNECT_CLIENT_ID");
  }

  private async getStripeConfig(orgId: string): Promise<StripeConfig> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
    });

    // Connect mode: platform stripe instance + stripeAccount param
    if (settings?.stripeConnectEnabled && settings.stripeConnectAccountId) {
      return {
        stripe: this.stripeService.stripe,
        stripeAccount: settings.stripeConnectAccountId,
      };
    }

    // Direct keys mode: agency's own stripe instance
    if (settings?.stripeSecretKey) {
      const key = this.settingsService.decrypt(settings.stripeSecretKey);
      if (!key) {
        throw new BadRequestException("Failed to decrypt Stripe key. Re-enter your key in Settings.");
      }
      return { stripe: new Stripe(key) };
    }

    throw new BadRequestException("Online payments are not configured");
  }

  private signState(payload: string): string {
    return `${payload}.${createHmac("sha256", this.hmacSecret).update(payload).digest("base64url")}`;
  }

  private verifyState(state: string): string {
    const lastDot = state.lastIndexOf(".");
    if (lastDot === -1) throw new BadRequestException("Invalid OAuth state");
    const payload = state.slice(0, lastDot);
    const sig = state.slice(lastDot + 1);
    const expected = createHmac("sha256", this.hmacSecret).update(payload).digest("base64url");
    if (
      sig.length !== expected.length ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
    ) {
      throw new BadRequestException("Invalid OAuth state signature");
    }
    return payload;
  }

  private validateAppUrl(url: string): void {
    try {
      const parsed = new URL(url);
      if (parsed.origin !== this.appOrigin) {
        throw new BadRequestException("URL must be on the application domain");
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw new BadRequestException("Invalid URL");
    }
  }

  buildOAuthErrorRedirect(error?: string): string {
    const status = error === "access_denied" ? "cancelled" : "error";
    return `${this.webUrl}/dashboard/settings/payments?stripe=${status}`;
  }

  // ── Unified status ──

  async getPaymentStatus(orgId: string) {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
    });
    const connectMode = this.isConnectMode();

    if (connectMode && settings?.stripeConnectAccountId) {
      return {
        mode: "connect" as const,
        enabled: settings.stripeConnectEnabled,
        livemode: settings.stripeConnectLivemode,
        paymentMethods: settings?.stripePaymentMethods ?? [],
      };
    }

    if (settings?.stripeSecretKey) {
      return {
        mode: "direct" as const,
        enabled: settings.stripeConnectEnabled,
        livemode: settings.stripeConnectLivemode,
        paymentMethods: settings?.stripePaymentMethods ?? [],
      };
    }

    return {
      mode: connectMode ? ("connect" as const) : ("direct" as const),
      enabled: false,
      livemode: false,
      paymentMethods: settings?.stripePaymentMethods ?? [],
    };
  }

  // ── Direct Keys mode ──

  async saveDirectKeys(orgId: string, secretKey: string) {
    if (!secretKey.startsWith("sk_test_") && !secretKey.startsWith("sk_live_") && !secretKey.startsWith("rk_test_") && !secretKey.startsWith("rk_live_")) {
      throw new BadRequestException("Invalid Stripe key format. Use a secret key (sk_) or restricted key (rk_).");
    }

    const livemode = secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_");

    // Clean up old webhook if replacing an existing key
    const existing = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
      select: { stripeSecretKey: true },
    });
    if (existing?.stripeSecretKey) {
      try {
        const oldKey = this.settingsService.decrypt(existing.stripeSecretKey);
        if (oldKey) {
          const oldStripe = new Stripe(oldKey);
          const webhookUrl = `${this.apiUrl}/api/payments/webhook/${orgId}`;
          const endpoints = await oldStripe.webhookEndpoints.list({ limit: 100 });
          for (const ep of endpoints.data) {
            if (ep.url === webhookUrl) await oldStripe.webhookEndpoints.del(ep.id);
          }
        }
      } catch {
        // Best-effort cleanup
      }
    }

    const encrypted = this.settingsService.encrypt(secretKey);

    const stripe = new Stripe(secretKey);
    try {
      await stripe.balance.retrieve();
    } catch {
      throw new BadRequestException("Invalid Stripe key. Could not connect to your Stripe account.");
    }

    // Auto-register webhook endpoint on the agency's Stripe account
    const webhookUrl = `${this.apiUrl}/api/payments/webhook/${orgId}`;
    let webhookSecret: string;
    try {
      const endpoint = await stripe.webhookEndpoints.create({
        url: webhookUrl,
        enabled_events: PaymentsService.WEBHOOK_EVENTS,
      });
      if (!endpoint.secret) {
        throw new Error("Stripe did not return a webhook signing secret");
      }
      webhookSecret = endpoint.secret;
    } catch (err) {
      this.logger.error("Failed to register webhook endpoint", err);
      throw new BadRequestException(
        "Failed to register webhook on your Stripe account. Check that your API URL is publicly accessible.",
      );
    }

    await this.prisma.systemSettings.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId,
        stripeSecretKey: encrypted,
        stripeWebhookSecret: this.settingsService.encrypt(webhookSecret),
        stripeConnectEnabled: true,
        stripeConnectLivemode: livemode,
      },
      update: {
        stripeSecretKey: encrypted,
        stripeWebhookSecret: this.settingsService.encrypt(webhookSecret),
        stripeConnectEnabled: true,
        stripeConnectLivemode: livemode,
        // Clear any Connect fields
        stripeConnectAccountId: null,
      },
    });

    this.logger.log(`Saved direct Stripe key for org ${orgId} (livemode: ${livemode})`);
    return { livemode };
  }

  async removeDirectKeys(orgId: string) {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
    });

    if (!settings?.stripeSecretKey) {
      throw new BadRequestException("No Stripe key configured");
    }

    // Try to clean up the webhook endpoint on Stripe's side
    try {
      const key = this.settingsService.decrypt(settings.stripeSecretKey);
      const stripe = new Stripe(key);
      const webhookUrl = `${this.apiUrl}/api/payments/webhook/${orgId}`;
      const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
      for (const ep of endpoints.data) {
        if (ep.url === webhookUrl) {
          await stripe.webhookEndpoints.del(ep.id);
        }
      }
    } catch (err) {
      this.logger.warn("Failed to delete webhook endpoint on Stripe side", err);
    }

    await this.prisma.systemSettings.update({
      where: { organizationId: orgId },
      data: PaymentsService.PAYMENTS_CLEAR_DATA,
    });

    this.logger.log(`Removed direct Stripe key for org ${orgId}`);
  }

  async getAvailablePaymentMethods(orgId: string) {
    try {
      const config = await this.getStripeConfig(orgId);
      const accountId = config.stripeAccount ?? "me";

      const account = await config.stripe.accounts.retrieve(
        accountId,
        { expand: ["capabilities"] },
      );

      const capabilities = (account as any).capabilities ?? {};
      const methods = Object.entries(this.CAPABILITY_MAP).map(([capKey, methodId]) => ({
        id: methodId,
        active: capabilities[capKey] === "active",
      }));

      return { methods };
    } catch {
      // Payments not configured or Stripe error — return all inactive
      const methods = Object.values(this.CAPABILITY_MAP).map((methodId) => ({
        id: methodId,
        active: false,
      }));
      return { methods };
    }
  }

  /** The currency new invoices are issued in, and the instance default it overrides. */
  async getWorkspaceCurrency(orgId: string): Promise<{ currency: string; defaultCurrency: string }> {
    return {
      currency: await workspaceCurrency(this.prisma, orgId, this.config),
      defaultCurrency: getCurrency(this.config),
    };
  }

  /**
   * Sets the currency for new invoices. Existing invoices keep theirs. Saved payment methods
   * are left alone: checkout offers ACH only on USD invoices, which may still be open.
   */
  async saveWorkspaceCurrency(orgId: string, code: string): Promise<{ currency: string; defaultCurrency: string }> {
    if (!isSupportedCurrency(code)) {
      throw new BadRequestException(`"${code}" is not an ISO 4217 currency code`);
    }
    const currency: string = code.trim().toLowerCase();
    await this.prisma.systemSettings.upsert({
      where: { organizationId: orgId },
      create: { organizationId: orgId, currency },
      update: { currency },
    });
    return { currency, defaultCurrency: getCurrency(this.config) };
  }

  async savePaymentMethods(orgId: string, methods: string[]) {
    const deduped = [...new Set(methods)];
    if (deduped.includes("link") && !deduped.includes("card")) {
      deduped.push("card");
    }
    // Kept even for a non-USD workspace: checkout offers ACH only on USD invoices.
    const filtered = deduped;

    await this.prisma.systemSettings.upsert({
      where: { organizationId: orgId },
      create: { organizationId: orgId, stripePaymentMethods: filtered },
      update: { stripePaymentMethods: filtered },
    });
    return { paymentMethods: filtered };
  }

  // ── Stripe Connect OAuth ──

  async getConnectAuthorizeUrl(orgId: string, returnUrl: string) {
    this.validateAppUrl(returnUrl);

    const clientId = this.config.get<string>("STRIPE_CONNECT_CLIENT_ID");
    if (!clientId) {
      throw new BadRequestException("Stripe Connect is not configured.");
    }

    const payload = `${orgId}:${Buffer.from(returnUrl).toString("base64url")}`;
    const state = this.signState(payload);

    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      scope: "read_write",
      state,
    });

    return {
      url: `https://connect.stripe.com/oauth/authorize?${params.toString()}`,
    };
  }

  async handleOAuthCallback(code: string, state: string) {
    const payload = this.verifyState(state);
    const colonIdx = payload.indexOf(":");
    if (colonIdx === -1) throw new BadRequestException("Invalid OAuth state");

    const orgId = payload.slice(0, colonIdx);
    const returnUrlB64 = payload.slice(colonIdx + 1);
    const returnUrl = Buffer.from(returnUrlB64, "base64url").toString();
    this.validateAppUrl(returnUrl);

    try {
      const response = await this.stripeService.stripe.oauth.token({
        grant_type: "authorization_code",
        code,
      });

      const accountId = response.stripe_user_id;
      if (!accountId) throw new BadRequestException("No account ID returned from Stripe");

      await this.prisma.systemSettings.upsert({
        where: { organizationId: orgId },
        create: {
          organizationId: orgId,
          stripeConnectAccountId: accountId,
          stripeConnectEnabled: true,
          stripeConnectLivemode: response.livemode ?? false,
        },
        update: {
          stripeConnectAccountId: accountId,
          stripeConnectEnabled: true,
          stripeConnectLivemode: response.livemode ?? false,
          stripeSecretKey: null,
          stripeWebhookSecret: null,
        },
      });

      this.logger.log(`Connected Stripe account ${accountId} for org ${orgId}`);
      return { returnUrl };
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ForbiddenException) throw err;
      Sentry.captureException(err);
      this.logger.error("Stripe Connect OAuth failed", err);
      throw new BadRequestException("Failed to connect Stripe account");
    }
  }

  async disconnectAccount(orgId: string) {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
    });

    if (!settings?.stripeConnectAccountId) {
      throw new BadRequestException("No Stripe account connected");
    }

    const clientId = this.config.get<string>("STRIPE_CONNECT_CLIENT_ID");
    if (clientId) {
      try {
        await this.stripeService.stripe.oauth.deauthorize({
          client_id: clientId,
          stripe_user_id: settings.stripeConnectAccountId,
        });
      } catch (err) {
        this.logger.warn("Failed to deauthorize on Stripe side", err);
      }
    }

    await this.prisma.systemSettings.update({
      where: { organizationId: orgId },
      data: PaymentsService.PAYMENTS_CLEAR_DATA,
    });

    this.logger.log(`Disconnected Stripe account for org ${orgId}`);
  }

  // ── Invoice Checkout (mode-agnostic) ──

  async createCheckoutSession(
    invoiceId: string,
    userId: string,
    orgId: string,
    successUrl: string,
    cancelUrl: string,
  ) {
    this.validateAppUrl(successUrl);
    this.validateAppUrl(cancelUrl);

    const [config, invoice, settings] = await Promise.all([
      this.getStripeConfig(orgId),
      // A client must not learn that a draft or cancelled invoice exists.
      this.prisma.invoice.findFirst({
        where: { id: invoiceId, organizationId: orgId, status: { notIn: CLIENT_HIDDEN_STATUSES } },
        include: { lineItems: true },
      }),
      this.prisma.systemSettings.findUnique({
        where: { organizationId: orgId },
        select: { stripePaymentMethods: true },
      }),
    ]);

    if (!invoice) throw new NotFoundException("Invoice not found");

    if (invoice.projectId) {
      const assignment = await this.prisma.projectClient.findFirst({
        where: { projectId: invoice.projectId, userId },
      });
      if (!assignment) throw new ForbiddenException("Not assigned to this project");
    } else {
      throw new ForbiddenException("Invoice has no associated project");
    }

    if (!["sent", "overdue"].includes(invoice.status)) {
      throw new BadRequestException(`Invoice is ${invoice.status} and cannot be paid`);
    }

    const totalCents = calculateInvoiceTotal(invoice);
    // The invoice is charged in the currency it was issued in, not the current setting.
    const currency: string = invoiceCurrency(invoice, this.config);
    if (totalCents <= 0) {
      throw new BadRequestException("Invoice total must be greater than zero");
    }

    // Itemize only when every line converts to Stripe's units exactly. Rounding
    // each line (fractional yen, say) would be multiplied by its quantity, so the
    // charge could differ from the invoice; one line for the total avoids that.
    const itemize: boolean =
      invoice.type !== "uploaded" &&
      invoice.lineItems.length > 0 &&
      invoice.lineItems.every(
        (li) => fromStripeAmount(toStripeAmount(li.unitPrice, currency), currency) === li.unitPrice,
      );
    const lineItems = itemize
      ? invoice.lineItems.map((li) => ({
          price_data: {
            currency: currency,
            product_data: { name: li.description },
            unit_amount: toStripeAmount(li.unitPrice, currency),
          },
          quantity: li.quantity,
        }))
      : [{
          price_data: {
            currency: currency,
            product_data: { name: `Invoice ${invoice.invoiceNumber}` },
            unit_amount: toStripeAmount(totalCents, currency),
          },
          quantity: 1,
        }];
    const stripeTotal: number = lineItems.reduce((sum, li) => sum + li.price_data.unit_amount * li.quantity, 0);

    // Reuse existing open session
    if (invoice.stripeCheckoutSessionId) {
      let existingSession: Stripe.Checkout.Session | null = null;
      try {
        existingSession = await config.stripe.checkout.sessions.retrieve(
          invoice.stripeCheckoutSessionId,
          config.stripeAccount ? { stripeAccount: config.stripeAccount } : undefined,
        );
      } catch (err) {
        // Only a session Stripe no longer has may be replaced. Any other error
        // (network, Stripe outage) could hide a debit that is still clearing,
        // and a new session would let the client pay twice.
        if (!isStripeResourceMissing(err)) {
          this.logger.error(`Could not retrieve checkout session for invoice ${invoice.id}`, err);
          throw new ServiceUnavailableException("Could not check this invoice's payment status. Try again shortly.");
        }
        this.logger.warn(`Checkout session for invoice ${invoice.id} no longer exists; creating a new one`);
      }
      if (existingSession?.status === "open" && existingSession.url) {
        if (existingSession.amount_total === stripeTotal && existingSession.currency === currency) {
          return { url: existingSession.url };
        }
        // Priced differently (the invoice changed, or the session predates a
        // currency fix). Expire it first so the old price can't still be paid.
        try {
          await config.stripe.checkout.sessions.expire(
            existingSession.id ?? invoice.stripeCheckoutSessionId,
            config.stripeAccount ? { stripeAccount: config.stripeAccount } : undefined,
          );
        } catch (err) {
          this.logger.error(`Could not expire outdated checkout session for invoice ${invoice.id}`, err);
          throw new ServiceUnavailableException("Could not update this invoice's payment link. Try again shortly.");
        }
        this.logger.warn(`Expired outdated checkout session for invoice ${invoice.id}; creating a new one`);
      }
      // A bank debit (ACH, SEPA, Bacs) was submitted and is still clearing.
      if (existingSession?.status === "complete" && existingSession.payment_status === "unpaid") {
        throw new BadRequestException("A payment for this invoice is already processing");
      }
    }

    const rawMethods = settings?.stripePaymentMethods ?? [];
    // ACH debits only USD, whatever was saved while the workspace was in USD.
    const usableMethods: string[] = currency === "usd" ? rawMethods : rawMethods.filter((m) => m !== "us_bank_account");
    const paymentMethodTypes = (usableMethods.length > 0 ? usableMethods : ["card"]) as Stripe.Checkout.SessionCreateParams.PaymentMethodType[];

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      payment_method_types: paymentMethodTypes,
      line_items: lineItems,
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: { invoiceId: invoice.id, organizationId: orgId },
      payment_intent_data: { metadata: { invoiceId: invoice.id, organizationId: orgId } },
    };

    let session: Stripe.Checkout.Session;
    try {
      session = await config.stripe.checkout.sessions.create(
        sessionParams,
        config.stripeAccount ? { stripeAccount: config.stripeAccount } : undefined,
      );
    } catch (err: any) {
      // If Stripe rejects the payment methods (e.g. capability lost), retry with card only
      if (err?.type === "invalid_request_error" && paymentMethodTypes.length > 1) {
        this.logger.warn(`Checkout failed with methods [${paymentMethodTypes}], retrying with card only`);
        session = await config.stripe.checkout.sessions.create(
          { ...sessionParams, payment_method_types: ["card"] },
          config.stripeAccount ? { stripeAccount: config.stripeAccount } : undefined,
        );
      } else {
        throw err;
      }
    }

    // Don't overwrite a session a concurrent checkout saved. A null is fine to replace: the
    // checkout.session.expired webhook for the session replaced above can clear it first, and
    // losing the new id would let the next Pay click open a second payable session.
    const saved: { count: number } = await this.prisma.invoice.updateMany({
      where: {
        id: invoice.id,
        OR: [
          { stripeCheckoutSessionId: invoice.stripeCheckoutSessionId },
          { stripeCheckoutSessionId: null },
        ],
      },
      data: { stripeCheckoutSessionId: session.id },
    });
    if (saved.count === 0) return this.useSavedSession(config, invoice.id, session.id);

    return { url: session.url };
  }

  /**
   * A concurrent checkout saved its session first. This one was never handed out, but it
   * could still be paid, so cancel it and send the client to the saved one instead.
   */
  private async useSavedSession(
    config: StripeConfig,
    invoiceId: string,
    unsavedSessionId: string,
  ): Promise<{ url: string | null }> {
    const options: Stripe.RequestOptions | undefined = config.stripeAccount
      ? { stripeAccount: config.stripeAccount }
      : undefined;
    try {
      await config.stripe.checkout.sessions.expire(unsavedSessionId, options);
    } catch (err) {
      this.logger.error(`Could not expire unsaved checkout session ${unsavedSessionId} for invoice ${invoiceId}`, err);
      throw new ServiceUnavailableException("Could not update this invoice's payment link. Try again shortly.");
    }
    const current: { stripeCheckoutSessionId: string | null } | null = await this.prisma.invoice.findFirst({
      where: { id: invoiceId },
      select: { stripeCheckoutSessionId: true },
    });
    if (current?.stripeCheckoutSessionId) {
      try {
        const savedSession: Stripe.Checkout.Session = await config.stripe.checkout.sessions.retrieve(
          current.stripeCheckoutSessionId,
          options,
        );
        if (savedSession.status === "open" && savedSession.url) return { url: savedSession.url };
      } catch (err) {
        this.logger.error(`Could not retrieve saved checkout session for invoice ${invoiceId}`, err);
      }
    }
    throw new ServiceUnavailableException("This invoice's payment link just changed. Try again.");
  }

  // ── Webhook handling (mode-agnostic) ──

  getConnectWebhookSecret(): string | undefined {
    return this.config.get<string>("STRIPE_CONNECT_WEBHOOK_SECRET");
  }

  async getOrgWebhookSecret(orgId: string): Promise<string | null> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
      select: { stripeWebhookSecret: true },
    });
    if (!settings?.stripeWebhookSecret) return null;
    const decrypted = this.settingsService.decrypt(settings.stripeWebhookSecret);
    if (!decrypted) return null;
    return decrypted;
  }

  async handleWebhookEvent(event: Stripe.Event, verifiedOrgId?: string) {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await this.handleCheckoutCompleted(event.data.object, event.account, verifiedOrgId);
        break;
      case "checkout.session.async_payment_failed":
        await this.handleAsyncPaymentFailed(event.data.object, event.account, verifiedOrgId);
        break;
      case "account.application.deauthorized":
        await this.handleAccountDeauthorized(event.account);
        break;
      case "checkout.session.expired":
        await this.handleCheckoutExpired(
          event.data.object as unknown as Record<string, unknown>,
        );
        break;
    }
  }

  private async handleAccountDeauthorized(connectedAccountId?: string) {
    if (!connectedAccountId) return;

    const settings = await this.prisma.systemSettings.findFirst({
      where: { stripeConnectAccountId: connectedAccountId },
    });
    if (!settings) return;

    await this.prisma.systemSettings.update({
      where: { id: settings.id },
      data: PaymentsService.PAYMENTS_CLEAR_DATA,
    });

    this.logger.log(
      `Stripe account ${connectedAccountId} deauthorized — disabled payments for org ${settings.organizationId}`,
    );
    this.notifications.notifyStripeDisconnected(settings.organizationId);
  }

  private async handleCheckoutExpired(session: Record<string, unknown>) {
    const metadata = session.metadata as
      | { invoiceId?: string }
      | undefined;
    if (!metadata?.invoiceId) return;

    await this.prisma.invoice.updateMany({
      where: {
        id: metadata.invoiceId,
        stripeCheckoutSessionId: session.id as string,
      },
      data: { stripeCheckoutSessionId: null },
    });

    this.logger.log(`Checkout session expired for invoice ${metadata.invoiceId}`);
  }

  /**
   * The invoice a checkout webhook refers to, or null when the event is not
   * for an invoice or did not come from the org's own Stripe account.
   */
  private async findWebhookInvoice(
    session: Stripe.Checkout.Session,
    connectedAccountId?: string,
    verifiedOrgId?: string,
  ): Promise<Prisma.InvoiceGetPayload<{ include: { lineItems: true } }> | null> {
    const invoiceId: string | undefined = session.metadata?.invoiceId;
    const organizationId: string | undefined = session.metadata?.organizationId;
    if (!invoiceId || !organizationId) return null;

    // In direct mode, verify metadata orgId matches the org whose webhook secret verified the signature
    if (verifiedOrgId && organizationId !== verifiedOrgId) {
      this.logger.warn(
        `Webhook org mismatch: metadata says ${organizationId} but webhook secret belongs to ${verifiedOrgId}`,
      );
      return null;
    }

    // In Connect mode, verify the connected account matches
    if (connectedAccountId) {
      const settings = await this.prisma.systemSettings.findUnique({
        where: { organizationId },
      });
      if (settings?.stripeConnectAccountId !== connectedAccountId) {
        this.logger.warn(`Webhook account ${connectedAccountId} does not match org ${organizationId}`);
        return null;
      }
    }

    return this.prisma.invoice.findFirst({
      where: { id: invoiceId, organizationId },
      include: { lineItems: true },
    });
  }

  /** Handles checkout.session.completed and checkout.session.async_payment_succeeded. */
  private async handleCheckoutCompleted(
    session: Stripe.Checkout.Session,
    connectedAccountId?: string,
    verifiedOrgId?: string,
  ): Promise<void> {
    const invoice = await this.findWebhookInvoice(session, connectedAccountId, verifiedOrgId);
    if (!invoice) return;

    // Bank debits (ACH, SEPA, Bacs) complete checkout before the money moves.
    // The invoice is paid when async_payment_succeeded arrives.
    if (session.payment_status !== "paid") {
      this.logger.log(
        `Checkout for invoice ${invoice.invoiceNumber} completed with payment ${session.payment_status}; waiting for it to clear`,
      );
      if (verifiedOrgId) await this.ensureAsyncWebhookEvents(verifiedOrgId);
      return;
    }

    const totalCents = calculateInvoiceTotal(invoice);

    // Idempotent update: only mark as paid if not already paid
    const result = await this.prisma.invoice.updateMany({
      where: { id: invoice.id, status: { not: "paid" } },
      data: {
        status: "paid",
        paidAt: new Date(),
        paidAmount:
          session.amount_total != null
            ? fromStripeAmount(session.amount_total, session.currency ?? invoiceCurrency(invoice, this.config))
            : totalCents,
        stripePaymentIntentId: paymentIntentId(session),
      },
    });

    if (result.count === 0) return; // Already processed

    this.logger.log(`Invoice ${invoice.invoiceNumber} marked as paid via Stripe`);
    this.notifications.notifyInvoicePaid(invoice.id);
    try {
      await this.contactSync.recordInvoicePaid(invoice.id);
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error("Failed to record invoice paid on contact", err);
    }
  }

  /** A bank debit was rejected after checkout: the invoice stays (or goes back to) unpaid. */
  private async handleAsyncPaymentFailed(
    session: Stripe.Checkout.Session,
    connectedAccountId?: string,
    verifiedOrgId?: string,
  ): Promise<void> {
    const invoice = await this.findWebhookInvoice(session, connectedAccountId, verifiedOrgId);
    if (!invoice) return;

    // Undo a paid mark this payment made (invoices paid before payment_status was checked).
    const intentId: string | null = paymentIntentId(session);
    if (intentId) {
      const reverted = await this.prisma.invoice.updateMany({
        where: { id: invoice.id, status: "paid", stripePaymentIntentId: intentId },
        data: { status: "sent", paidAt: null, paidAmount: null, stripePaymentIntentId: null },
      });
      if (reverted.count > 0) {
        this.logger.warn(`Invoice ${invoice.invoiceNumber} returned to unpaid after its payment failed`);
      }
    }

    // Let the client start a new checkout.
    await this.prisma.invoice.updateMany({
      where: { id: invoice.id, stripeCheckoutSessionId: session.id },
      data: { stripeCheckoutSessionId: null },
    });

    this.logger.warn(`Bank debit payment failed for invoice ${invoice.invoiceNumber}`);
  }

  /**
   * Webhook endpoints registered before the async payment events existed only
   * listen for completed/expired. Add the missing events so a pending bank
   * debit can still be marked paid when it clears.
   */
  private async ensureAsyncWebhookEvents(orgId: string): Promise<void> {
    try {
      const settings = await this.prisma.systemSettings.findUnique({
        where: { organizationId: orgId },
        select: { stripeSecretKey: true },
      });
      if (!settings?.stripeSecretKey) return;
      const key: string = this.settingsService.decrypt(settings.stripeSecretKey);
      if (!key) return;

      const stripe: Stripe = this.createStripeClient(key);
      const webhookUrl = `${this.apiUrl}/api/payments/webhook/${orgId}`;
      const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
      for (const ep of endpoints.data) {
        if (ep.url !== webhookUrl) continue;
        const missing = PaymentsService.WEBHOOK_EVENTS.filter((e) => !ep.enabled_events.includes(e));
        if (missing.length === 0 || ep.enabled_events.includes("*")) continue;
        await stripe.webhookEndpoints.update(ep.id, {
          enabled_events: [
            ...(ep.enabled_events as Stripe.WebhookEndpointUpdateParams.EnabledEvent[]),
            ...missing,
          ],
        });
        this.logger.log(`Added async payment events to webhook endpoint for org ${orgId}`);
      }
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(`Failed to update webhook events for org ${orgId}`, err);
    }
  }

  /** Overridable in tests so no request reaches Stripe. */
  protected createStripeClient(key: string): Stripe {
    return new Stripe(key);
  }
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  const intent = session.payment_intent;
  if (!intent) return null;
  return typeof intent === "string" ? intent : intent.id;
}
