import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { SessionCache } from "../auth/session-cache";

/** A signed-in browser, as the user sees it. Never carries the session token. */
export interface SessionSummary {
  id: string;
  device: string;
  /** The address the session signed in from: the only location hint kept. */
  ipAddress: string | null;
  createdAt: Date;
  /** Refreshed at most once a day, when the session is extended. */
  lastActiveAt: Date;
  current: boolean;
}

const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** "Chrome on macOS" from a User-Agent header. */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const browser: string | undefined = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system: string | undefined = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (!browser) return "Unknown browser";
  return system ? `${browser} on ${system}` : browser;
}

@Injectable()
export class SessionsService {
  private readonly logger: Logger = new Logger(SessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: SessionCache,
  ) {}

  async list(userId: string, currentSessionId: string, now: Date = new Date()): Promise<SessionSummary[]> {
    const sessions = await this.prisma.session.findMany({
      where: { userId, expiresAt: { gt: now } },
      orderBy: { updatedAt: "desc" },
      select: { id: true, userAgent: true, ipAddress: true, createdAt: true, updatedAt: true },
    });
    return sessions.map((s) => ({
      id: s.id,
      device: describeDevice(s.userAgent),
      ipAddress: s.ipAddress,
      createdAt: s.createdAt,
      lastActiveAt: s.updatedAt,
      current: s.id === currentSessionId,
    }));
  }

  /** Signs one of the user's other browsers out on its next request. */
  async revoke(userId: string, sessionId: string, currentSessionId: string): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException("Session not found");
    if (session.id === currentSessionId) {
      throw new BadRequestException("That's this browser. Sign out instead.");
    }
    await this.remove(userId, [session]);
  }

  /** Signs out every browser but this one. */
  async revokeOthers(userId: string, currentSessionId: string): Promise<{ revoked: number }> {
    const others = await this.prisma.session.findMany({
      where: { userId, id: { not: currentSessionId } },
      select: { id: true },
    });
    return { revoked: await this.remove(userId, others) };
  }

  private async remove(userId: string, sessions: { id: string }[]): Promise<number> {
    if (sessions.length === 0) return 0;
    const { count } = await this.prisma.session.deleteMany({
      where: { id: { in: sessions.map((s) => s.id) }, userId },
    });
    // The middleware caches sessions for 30 seconds; drop them so they stop working now.
    for (const s of sessions) this.cache.deleteSession(s.id);
    this.logger.log(`Revoked ${count} session(s) for user ${userId}`);
    return count;
  }
}
