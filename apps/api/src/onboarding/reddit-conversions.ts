import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { createHash } from "node:crypto";
import type { SignupAttributionDto } from "./signup.dto";

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface RedditSignup {
  /**
   * Unique per signup, so Reddit can drop a duplicate: the id the browser also
   * gave the Reddit pixel, else the new workspace id.
   */
  conversionId: string;
  email: string;
  userAgent?: string;
  attribution?: SignupAttributionDto;
}

export interface RedditPurchase {
  /** Unique per purchase, so Reddit can drop a duplicate webhook. The Stripe checkout session id. */
  conversionId: string;
  /** The Reddit ad click id recorded at signup. */
  clickId: string;
  email?: string;
  /** Amount paid, in major units (49 for $49.00). */
  value: number;
  currency: string;
}

/** Conversions API v3: https://ads-api.reddit.com/docs/v3/operations/Post%20Conversion%20Events */
const API_BASE: string = "https://ads-api.reddit.com/api/v3/pixels";
const TIMEOUT_MS: number = 10_000;

/**
 * True only for a signup that followed a Reddit ad click. Reddit adds `rdt_cid`
 * to ad clicks; organic posts and our own tagged links don't carry one, and
 * must not be counted as ad conversions.
 */
export function isRedditSignup(attribution: SignupAttributionDto | undefined): boolean {
  return Boolean(attribution?.rdt_cid);
}

function hashEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Reports signups that came from Reddit, and the paid plans those workspaces
 * later buy, to Reddit's Conversions API, so Reddit Ads can count and optimize
 * for them. Hosted only: does nothing unless
 * REDDIT_ADS_ACCOUNT_ID and REDDIT_CONVERSIONS_TOKEN are set.
 *
 * Only workspaces whose signup followed a Reddit ad click are sent, and only what
 * matching needs: the ad click id, a SHA-256 hash of the email, the browser's user
 * agent at signup, and for a purchase its amount and currency.
 * Best-effort: a failure is logged and never affects the signup or the payment.
 */
@Injectable()
export class RedditConversionsService {
  private readonly fetchFn: FetchFn;

  constructor(
    private config: ConfigService,
    @InjectPinoLogger(RedditConversionsService.name)
    private readonly logger: PinoLogger,
    @Optional() fetchFn?: FetchFn,
  ) {
    this.fetchFn = fetchFn ?? ((url: string, init: RequestInit) => fetch(url, init));
  }

  async sendSignup(signup: RedditSignup): Promise<void> {
    if (!isRedditSignup(signup.attribution)) return;

    const user: Record<string, string> = { email: hashEmail(signup.email) };
    if (signup.userAgent) user.user_agent = signup.userAgent;

    const event: Record<string, unknown> = {
      event_at: Date.now(),
      action_source: "WEBSITE",
      type: { tracking_type: "SIGN_UP" },
      click_id: signup.attribution?.rdt_cid,
      metadata: { conversion_id: signup.conversionId },
      user,
    };

    await this.send(event, "signup");
  }

  /** Reports a paid plan bought by a workspace whose signup followed a Reddit ad click. */
  async sendPurchase(purchase: RedditPurchase): Promise<void> {
    const event: Record<string, unknown> = {
      event_at: Date.now(),
      action_source: "WEBSITE",
      type: { tracking_type: "PURCHASE" },
      click_id: purchase.clickId,
      metadata: {
        conversion_id: purchase.conversionId,
        value: purchase.value,
        currency: purchase.currency.toUpperCase(),
        item_count: 1,
      },
    };
    if (purchase.email) event.user = { email: hashEmail(purchase.email) };

    await this.send(event, "purchase");
  }

  private async send(event: Record<string, unknown>, kind: "signup" | "purchase"): Promise<void> {
    const pixelId: string | undefined = this.config.get("REDDIT_ADS_ACCOUNT_ID");
    const token: string | undefined = this.config.get("REDDIT_CONVERSIONS_TOKEN");
    if (!pixelId || !token) return;
    if (this.config.get("DEMO_MODE") === "true") return;

    try {
      const testId: string | undefined = this.config.get("REDDIT_CONVERSIONS_TEST_ID") || undefined;
      const res: Response = await this.fetchFn(`${API_BASE}/${encodeURIComponent(pixelId)}/conversion_events`, {
        method: "POST",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ data: { ...(testId ? { test_id: testId } : {}), events: [event] } }),
      });
      if (!res.ok) {
        const detail: string = await res.text().catch(() => "");
        this.logger.error({ status: res.status, detail }, `Reddit rejected the ${kind} conversion`);
      }
    } catch (err) {
      this.logger.error({ err }, `Failed to send the ${kind} conversion to Reddit`);
    }
  }
}
