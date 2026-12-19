import { Controller, Delete, ForbiddenException, Get, HttpCode, Param, Req, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../common";
import type { AuthenticatedRequest } from "../common";
import { SessionsService } from "./sessions.service";
import { DEMO_EMAIL_DOMAIN } from "../demo/demo-seed-plan";
import type { SessionSummary } from "./sessions.service";

/** The signed-in user's own browser sessions. API keys and OAuth apps can't use these. */
@Controller("sessions")
@UseGuards(AuthGuard)
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  /**
   * The caller's own browser session. Refused for API keys and OAuth apps, for staff previewing
   * a client (req.user is then the client), and for the shared demo accounts, whose sessions
   * belong to strangers.
   */
  private browserSession(req: AuthenticatedRequest): string {
    if (req.bearerKind || req.apiKeyId) {
      throw new ForbiddenException("Sessions can only be managed from a signed-in browser");
    }
    if (req.previewMode) throw new ForbiddenException("Not available while previewing as a client");
    if (req.user.email.toLowerCase().endsWith(DEMO_EMAIL_DOMAIN)) {
      throw new ForbiddenException("Not available in the demo");
    }
    return req.session.id;
  }

  @Get()
  list(@Req() req: AuthenticatedRequest): Promise<SessionSummary[]> {
    return this.sessions.list(req.user.id, this.browserSession(req));
  }

  /** Signs out every other browser. */
  @Delete()
  revokeOthers(@Req() req: AuthenticatedRequest): Promise<{ revoked: number }> {
    return this.sessions.revokeOthers(req.user.id, this.browserSession(req));
  }

  @Delete(":id")
  @HttpCode(204)
  revoke(@Req() req: AuthenticatedRequest, @Param("id") id: string): Promise<void> {
    return this.sessions.revoke(req.user.id, id, this.browserSession(req));
  }
}
