import * as Sentry from "@sentry/nestjs";
import { BadRequestException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import * as webPush from "web-push";
import { createCipheriv, createDecipheriv, randomBytes, hkdfSync } from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import { pinnedFetch, SsrfError, type PinnedFetchDeps } from "../embeds/safe-fetch";
import {
  assertPushEndpointAllowed,
  isPushEndpointError,
} from "./push-endpoint-guard";

/** How long the server will wait on an outbound push request, start to finish. */
const PUSH_REQUEST_TIMEOUT_MS = 10_000;

const ENCRYPTION_ALGORITHM = "aes-256-gcm";

interface PushPayload {
  title: string;
  message: string;
  link?: string;
}

/** Host of an endpoint for logs, so a full push URL (with its token) is never logged. */
function safeHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "<invalid>";
  }
}

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

@Injectable()
export class PushService {
  private encryptionKey: Buffer;
  private vapidSubject: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    @InjectPinoLogger(PushService.name)
    private readonly logger: PinoLogger,
  ) {
    const secret = this.config.getOrThrow<string>("BETTER_AUTH_SECRET");
    this.encryptionKey = Buffer.from(
      hkdfSync("sha256", secret, "atrium-settings-encryption", "aes-256-gcm-key", 32),
    );
    const webUrl = this.config.get("WEB_URL", "http://localhost:3000");
    this.vapidSubject = `mailto:noreply@${new URL(webUrl).hostname}`;
  }

  private encrypt(plaintext: string): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv(ENCRYPTION_ALGORITHM, this.encryptionKey, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
  }

  private decrypt(encryptedValue: string): string | null {
    try {
      const [ivHex, authTagHex, ciphertextHex] = encryptedValue.split(":");
      const iv = Buffer.from(ivHex, "hex");
      const authTag = Buffer.from(authTagHex, "hex");
      const ciphertext = Buffer.from(ciphertextHex, "hex");
      const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, this.encryptionKey, iv);
      decipher.setAuthTag(authTag);
      const result = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
      return result || null;
    } catch {
      this.logger.warn("Failed to decrypt VAPID key");
      return null;
    }
  }

  async getOrCreateVapidKeys(orgId: string): Promise<VapidKeys> {
    // Use a serializable transaction to prevent race conditions where two
    // concurrent requests both see no keys and each generate/store different ones.
    return this.prisma.$transaction(async (tx) => {
      const settings = await tx.systemSettings.findUnique({
        where: { organizationId: orgId },
        select: { vapidPublicKey: true, vapidPrivateKey: true },
      });

      if (settings?.vapidPublicKey && settings?.vapidPrivateKey) {
        const publicKey = this.decrypt(settings.vapidPublicKey);
        const privateKey = this.decrypt(settings.vapidPrivateKey);
        // If decryption fails, fall through to regenerate
        if (publicKey && privateKey) {
          return { publicKey, privateKey };
        }
        this.logger.warn({ orgId }, "VAPID key decryption failed, regenerating");
      }

      const vapidKeys = webPush.generateVAPIDKeys();

      await tx.systemSettings.upsert({
        where: { organizationId: orgId },
        create: {
          organizationId: orgId,
          vapidPublicKey: this.encrypt(vapidKeys.publicKey),
          vapidPrivateKey: this.encrypt(vapidKeys.privateKey),
        },
        update: {
          vapidPublicKey: this.encrypt(vapidKeys.publicKey),
          vapidPrivateKey: this.encrypt(vapidKeys.privateKey),
        },
      });

      this.logger.info({ orgId }, "Auto-generated VAPID keys");
      return vapidKeys;
    });
  }

  async getPublicKey(orgId: string): Promise<string> {
    const keys = await this.getOrCreateVapidKeys(orgId);
    return keys.publicKey;
  }

  async subscribe(
    userId: string,
    orgId: string,
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  ) {
    // Refuse non-https / private / loopback endpoints before storing one. The
    // send path pins and re-checks too, so DNS rebinding after this point is
    // caught there (see sendToUser).
    try {
      await assertPushEndpointAllowed(subscription.endpoint);
    } catch (err) {
      if (isPushEndpointError(err)) {
        throw new BadRequestException("Invalid push endpoint");
      }
      throw err;
    }

    await this.prisma.pushSubscription.upsert({
      where: {
        userId_endpoint: { userId, endpoint: subscription.endpoint },
      },
      create: {
        userId,
        organizationId: orgId,
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      },
      update: {
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
      },
    });
  }

  async unsubscribe(userId: string, orgId: string, endpoint: string) {
    await this.prisma.pushSubscription.deleteMany({
      where: { userId, organizationId: orgId, endpoint },
    });
  }

  async sendToUser(
    userId: string,
    orgId: string,
    payload: PushPayload,
    vapidKeys: VapidKeys,
    deps: PinnedFetchDeps = {},
  ): Promise<void> {
    const subscriptions = await this.prisma.pushSubscription.findMany({
      where: { userId, organizationId: orgId },
    });

    if (subscriptions.length === 0) return;

    const body = JSON.stringify(payload);
    const vapidDetails = {
      subject: this.vapidSubject,
      publicKey: vapidKeys.publicKey,
      privateKey: vapidKeys.privateKey,
    };

    await Promise.allSettled(
      subscriptions.map((sub) => this.deliver(sub, body, vapidDetails, deps)),
    );
  }

  /**
   * Deliver one notification. web-push builds the encrypted body, VAPID headers
   * and target URL (`generateRequestDetails`), but we do NOT let it open the
   * socket: `pinnedFetch` resolves the host, refuses private/loopback addresses
   * and connects to the address it checked (no redirects, hard timeout). A
   * stored row whose endpoint now fails the check is deleted without being
   * contacted, which cleans up anything saved before this guard existed.
   */
  private async deliver(
    sub: { id: string; endpoint: string; p256dh: string; auth: string },
    body: string,
    vapidDetails: { subject: string; publicKey: string; privateKey: string },
    deps: PinnedFetchDeps,
  ): Promise<void> {
    const host: string = safeHost(sub.endpoint);
    try {
      const details = webPush.generateRequestDetails(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        body,
        { vapidDetails },
      );
      const url = new URL(details.endpoint);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(details.headers as Record<string, unknown>)) {
        headers[k] = String(v);
      }

      const res: Response = await pinnedFetch(
        url,
        {
          method: "POST",
          headers,
          body: details.body ?? undefined,
          idleTimeoutMs: PUSH_REQUEST_TIMEOUT_MS,
          signal: AbortSignal.timeout(PUSH_REQUEST_TIMEOUT_MS),
        },
        deps,
      );
      await res.body?.cancel().catch(() => undefined);

      // Push services reply 404/410 for an endpoint that no longer exists.
      if (res.status === 404 || res.status === 410) {
        await this.deleteSubscription(sub.id);
        return;
      }
      if (res.status < 200 || res.status > 299) {
        const err = new Error(`Push endpoint returned ${res.status}`);
        Sentry.captureException(err);
        this.logger.warn({ status: res.status, host }, "Failed to send push notification");
      }
    } catch (err: unknown) {
      // A private/non-public endpoint (blocked now, or a stored row from before
      // the guard) is dropped rather than retried, and never contacted again.
      if (err instanceof SsrfError) {
        await this.deleteSubscription(sub.id);
        this.logger.warn({ host }, "Dropped push subscription with a non-public endpoint");
        return;
      }
      Sentry.captureException(err);
      const message: string = err instanceof Error ? err.message : String(err);
      this.logger.warn({ err: message, host }, "Failed to send push notification");
    }
  }

  private async deleteSubscription(id: string): Promise<void> {
    await this.prisma.pushSubscription.delete({ where: { id } }).catch(() => {});
  }

  async sendToMany(userIds: string[], orgId: string, payload: PushPayload): Promise<void> {
    if (userIds.length === 0) return;

    // Fetch VAPID keys once for the entire batch
    const vapidKeys = await this.getOrCreateVapidKeys(orgId);

    await Promise.allSettled(
      userIds.map((userId) => this.sendToUser(userId, orgId, payload, vapidKeys)),
    );
  }

  async isEnabled(orgId: string): Promise<boolean> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
      select: { vapidPublicKey: true },
    });
    return !!settings?.vapidPublicKey;
  }
}
