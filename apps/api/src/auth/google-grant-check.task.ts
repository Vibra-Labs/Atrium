import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import { AuthService } from "./auth.service";
import { checkGoogleGrant, googleCredentials } from "./google";
import type { GoogleCredentials } from "./google";
import { SessionCache } from "./session-cache";

/**
 * Once a day, asks Google whether each Google sign-in still stands. Atrium's
 * own sessions don't depend on Google after sign-in, so without this a Google
 * account that was deleted or suspended (say, by a Workspace admin when someone
 * leaves) would keep its Atrium sessions until they expire. When Google says
 * the grant is gone, the user is signed out everywhere and the Google link is
 * removed; their other sign-in methods still work. Only a clear `invalid_grant`
 * counts, so an outage signs no one out. Idempotent, so concurrent replicas
 * running the same sweep are harmless.
 */
@Injectable()
export class GoogleGrantCheckTask {
  private readonly logger = new Logger(GoogleGrantCheckTask.name);
  /** Swappable in specs. */
  checkGrant: typeof checkGoogleGrant = checkGoogleGrant;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private authService: AuthService,
    private sessionCache: SessionCache,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async checkGoogleGrants(): Promise<void> {
    const credentials: GoogleCredentials | null = googleCredentials(this.config);
    if (!credentials) return;

    let accounts: { id: string; userId: string; refreshToken: string | null }[];
    try {
      accounts = await this.prisma.account.findMany({
        where: { providerId: "google", refreshToken: { not: null } },
        select: { id: true, userId: true, refreshToken: true },
      });
    } catch (err) {
      this.logger.error("Could not list Google sign-ins to check", err instanceof Error ? err.stack : String(err));
      return;
    }

    for (const account of accounts) {
      if (!account.refreshToken) continue;
      try {
        const refreshToken: string = await this.authService.decryptProviderToken(account.refreshToken);
        if ((await this.checkGrant(credentials, refreshToken)) !== "revoked") continue;
        await this.prisma.$transaction([
          this.prisma.session.deleteMany({ where: { userId: account.userId } }),
          this.prisma.account.deleteMany({ where: { id: account.id } }),
        ]);
        this.sessionCache.deleteUser(account.userId);
        this.logger.warn(`Google revoked the sign-in of user ${account.userId}; signed them out and removed the Google link`);
      } catch (err) {
        this.logger.error(
          `Could not check the Google sign-in of account ${account.id}`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
  }
}
