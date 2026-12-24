import {
  Body,
  Controller,
  Headers,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  UnauthorizedException,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { ConfigService } from "@nestjs/config";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import type { Request, Response } from "express";
import { render } from "@react-email/render";
import { WelcomeEmail } from "@atrium/email";
import { Public } from "../common";
import type { AuthenticatedRequest, AuthUser } from "../common";
import { AuthService } from "../auth/auth.service";
import { BillingService } from "../billing/billing.service";
import type { BillingInterval } from "../billing/billing.dto";
import { MailService } from "../mail/mail.service";
import { CreateWorkspaceDto, SignupDto } from "./signup.dto";
import type { SignupAttributionDto } from "./signup.dto";

/** What a new workspace is set up from: the signup form, or a Google user plus a name. */
interface WorkspaceDetails {
  name: string;
  email: string;
  /** Google's user data may not be used for ads, so such an email is never reported to Reddit. */
  emailFromGoogle?: boolean;
  orgName: string;
  planSlug?: string;
  interval?: BillingInterval;
  attribution?: SignupAttributionDto;
  /** The browser's Reddit pixel id, so one signup isn't counted twice. */
  conversionId?: string;
}

export interface WorkspaceStatus {
  hasWorkspace: boolean;
  canCreate: boolean;
  invitations: { id: string; organizationName: string }[];
}

export interface WorkspaceSetupResult {
  success: boolean;
  message?: string;
  checkoutUrl?: string | null;
}
import { PlanOffersService } from "../plan-offers/plan-offers.service";
import { publicApiUrl } from "../common/helpers/public-api-url";
import { PrismaService } from "../prisma/prisma.service";
import { RedditConversionsService } from "./reddit-conversions";
import { SampleProjectService } from "./sample-project";
import { SessionCache } from "../auth/session-cache";
import { UserOnlyAuthGuard } from "../account/user-only-auth.guard";

@Controller("onboarding")
export class OnboardingController {
  constructor(
    private authService: AuthService,
    private billingService: BillingService,
    private config: ConfigService,
    private mail: MailService,
    @InjectPinoLogger(OnboardingController.name)
    private readonly logger: PinoLogger,
    private planOffers: PlanOffersService,
    private prisma: PrismaService,
    private reddit: RedditConversionsService,
    private sampleProject: SampleProjectService,
    /** Dropped after the new workspace is made active, which bypasses the session middleware. */
    private sessionCache: SessionCache = new SessionCache(),
  ) {}

  @Post("signup")
  @Public()
  @Throttle({ default: { ttl: 60000, limit: parseInt(process.env.SIGNUP_THROTTLE_LIMIT || "5", 10) } })
  async signup(
    @Body() body: SignupDto,
    @Res({ passthrough: true }) res: Response,
    @Headers("user-agent") userAgent?: string,
  ) {
    if (this.config.get("ALLOW_SIGNUPS") === "false") {
      throw new ForbiddenException("Signups are disabled");
    }

    const baseUrl: string = publicApiUrl(this.config);

    // 1. Create user via Better Auth
    const signupReq = new globalThis.Request(
      `${baseUrl}/api/auth/sign-up/email`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: JSON.stringify({
          name: body.name,
          email: body.email,
          password: body.password,
        }),
      },
    );

    const signupRes = await this.authService.auth.handler(signupReq);

    if (!signupRes.ok) {
      const err: Record<string, unknown> = await signupRes.json().catch(() => ({}));
      this.logger.error(
        { status: signupRes.status, error: err.message, code: err.code },
        "Better Auth signup failed",
      );
      throw new BadRequestException(
        (err.message as string) || "Signup failed",
      );
    }

    const signupData: { user?: { id?: string } } | null = await signupRes.json().catch(() => null);
    const userId: string | undefined = signupData?.user?.id;

    // 2. Extract session cookies from signup response
    const setCookies = signupRes.headers.getSetCookie?.() ?? [];
    const cookieStr = setCookies.map((c) => c.split(";")[0]).join("; ");

    return this.setUpWorkspace({ baseUrl, cookieStr, setCookies, userId, details: body, res, userAgent });
  }

  /**
   * A first workspace for a user who signed in with Google and so skipped the signup form.
   * Same setup as email signup. Only for someone with no workspace yet, and only while
   * signups are open: an invited user joins the inviting workspace instead.
   */
  @Post("workspace")
  @UseGuards(UserOnlyAuthGuard)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  async createWorkspace(
    @Req() req: Request,
    @Body() body: CreateWorkspaceDto,
    @Res({ passthrough: true }) res: Response,
    @Headers("user-agent") userAgent?: string,
  ): Promise<WorkspaceSetupResult> {
    // UserOnlyAuthGuard, not AuthGuard: that one requires a workspace, which is what this creates.
    const user: AuthUser | undefined = (req as Partial<AuthenticatedRequest>).user;
    if (!user) throw new UnauthorizedException("Sign in first");
    if (this.config.get("ALLOW_SIGNUPS") === "false") {
      throw new ForbiddenException("Signups are disabled");
    }
    // One at a time per user, or two tabs (or a double submit) would both find no
    // membership and each create a workspace. The lock is held until the workspace
    // exists, so the second request then sees it and gets the 409.
    const result: WorkspaceSetupResult = await this.prisma.$transaction(
      async (tx): Promise<WorkspaceSetupResult> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`create-workspace:${user.id}`}))`;
        if ((await tx.member.count({ where: { userId: user.id } })) > 0) {
          throw new ConflictException("You already belong to a workspace");
        }
        if (!(await this.authService.mayCreateOrganization(user.id))) {
          throw new ForbiddenException("This account can't create a workspace. Ask the workspace owner for an invitation.");
        }
        return this.setUpWorkspace({
          baseUrl: publicApiUrl(this.config),
          cookieStr: req.headers.cookie ?? "",
          setCookies: [],
          userId: user.id,
          details: { ...body, name: user.name, email: user.email, emailFromGoogle: true },
          res,
          userAgent,
        });
      },
      // Covers seeding the sample project and sending the welcome email.
      { timeout: 60_000 },
    );
    // The cached session still has no workspace; drop it so the next request sees the new one.
    this.sessionCache.deleteUser(user.id);
    // Signup answers 207 here, because its account exists; this request made nothing, so it failed.
    if (!result.success) {
      throw new InternalServerErrorException("We couldn't create your workspace. Please try again.");
    }
    return result;
  }

  /**
   * For the "Name your workspace" page: whether this user may create one, and the
   * invitations waiting for their email, so an invited user is sent to join instead.
   */
  @Get("workspace")
  @UseGuards(UserOnlyAuthGuard)
  async workspaceStatus(@Req() req: Request): Promise<WorkspaceStatus> {
    const user: AuthUser | undefined = (req as Partial<AuthenticatedRequest>).user;
    if (!user) throw new UnauthorizedException("Sign in first");
    const [memberships, invitations] = await Promise.all([
      this.prisma.member.count({ where: { userId: user.id } }),
      this.prisma.invitation.findMany({
        where: { email: { equals: user.email, mode: "insensitive" }, status: "pending", expiresAt: { gt: new Date() } },
        select: { id: true, organization: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return {
      hasWorkspace: memberships > 0,
      canCreate: memberships === 0 && (await this.authService.mayCreateOrganization(user.id)),
      invitations: invitations.map((i) => ({ id: i.id, organizationName: i.organization.name })),
    };
  }

  /** Creates the organization with the user's session, makes it active, seeds it, and welcomes them. */
  private async setUpWorkspace(opts: {
    baseUrl: string;
    cookieStr: string;
    setCookies: string[];
    userId: string | undefined;
    details: WorkspaceDetails;
    res: Response;
    userAgent: string | undefined;
  }): Promise<WorkspaceSetupResult> {
    const { baseUrl, cookieStr, setCookies, userId, details, res, userAgent } = opts;

    // 3. Create organization using the new session
    const baseSlug = details.orgName
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");

    // Append random suffix to avoid slug collisions from orgs with the same name
    const suffix = Math.random().toString(36).substring(2, 8);
    const slug = `${baseSlug}-${suffix}`;

    const orgReq = new globalThis.Request(
      `${baseUrl}/api/auth/organization/create`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          Cookie: cookieStr,
        },
        body: JSON.stringify({ name: details.orgName, slug }),
      },
    );

    const orgRes = await this.authService.auth.handler(orgReq);

    // Collect all cookies to forward
    const allCookies = [...setCookies];
    for (const cookie of orgRes.headers.getSetCookie?.() ?? []) {
      allCookies.push(cookie);
    }

    if (!orgRes.ok) {
      const orgErr = await orgRes.json().catch(() => ({}));
      this.logger.error(
        { status: orgRes.status, orgErr },
        "Organization creation failed",
      );
      for (const cookie of allCookies) {
        res.append("Set-Cookie", cookie);
      }
      res.status(207);
      return {
        success: false,
        message:
          "Account created but organization setup failed. Please sign in to continue.",
      };
    }

    // 4. Set the new org as active
    const orgData = await orgRes.json().catch(() => null);
    const orgId = orgData?.id;
    const updatedCookieStr = allCookies
      .map((c: string) => c.split(";")[0])
      .join("; ");

    if (orgId) {
      const setActiveReq = new globalThis.Request(
        `${baseUrl}/api/auth/organization/set-active`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: baseUrl,
            Cookie: updatedCookieStr,
          },
          body: JSON.stringify({ organizationId: orgId }),
        },
      );

      const setActiveRes =
        await this.authService.auth.handler(setActiveReq);
      for (const cookie of setActiveRes.headers.getSetCookie?.() ?? []) {
        allCookies.push(cookie);
      }
    }

    // 4b. Record where the signup came from, and tell Reddit about its own.
    // Neither may fail the signup.
    if (orgId && details.attribution && Object.keys(details.attribution).length > 0) {
      try {
        await this.prisma.organization.update({
          where: { id: orgId },
          data: { signupAttribution: { ...details.attribution } },
        });
      } catch (err) {
        this.logger.error({ err, orgId }, "Failed to save the signup attribution");
      }
      void this.reddit.sendSignup({
        conversionId: details.conversionId ?? orgId,
        email: details.emailFromGoogle ? undefined : details.email,
        userAgent,
        attribution: details.attribution,
      });
    }

    // 4c. Give the workspace an example project to look around. Must not fail the signup.
    if (orgId && userId) {
      try {
        await this.sampleProject.seed(orgId, userId);
      } catch (err) {
        this.logger.error({ err, orgId }, "Failed to seed the sample project");
      }
    }

    // 5. Forward all cookies to client
    for (const cookie of allCookies) {
      res.append("Set-Cookie", cookie);
    }

    // 6. Send welcome email (fire and forget)
    const webUrl = this.config.get("WEB_URL", "http://localhost:3000");
    render(
      WelcomeEmail({
        name: details.name,
        organizationName: details.orgName,
        portalUrl: `${webUrl}/dashboard`,
      }),
    )
      .then((html) =>
        this.mail.send(
          details.email,
          `Welcome to ${details.orgName}`,
          html,
        ),
      )
      .catch((err) => {
        this.logger.warn(
          { err },
          "Failed to send welcome email",
        );
      });

    // 7. Create checkout session for paid plans
    const billingEnabled = this.config.get("BILLING_ENABLED", "false");
    if (billingEnabled === "true" && details.planSlug && details.planSlug !== "free" && orgId) {
      try {
        // The plan rides along so the return page can record which one was bought.
        const successUrl = `${webUrl}/setup?checkout=success&purchased=${encodeURIComponent(details.planSlug)}`;
        const cancelUrl = `${webUrl}/setup?checkout=cancelled`;
        const result = await this.billingService.createCheckoutSession(
          orgId,
          details.planSlug,
          successUrl,
          cancelUrl,
          details.interval,
        );
        try {
          await this.planOffers.recordSignupCheckout(orgId);
        } catch (err) {
          this.logger.error({ err, orgId }, "Failed to record the signup checkout for plan offers");
        }
        return { success: true, checkoutUrl: result.url };
      } catch (err) {
        this.logger.warn(
          { err, planSlug: details.planSlug, orgId },
          "Failed to create checkout session during signup, falling back to free plan",
        );
      }
    }

    return { success: true };
  }
}
