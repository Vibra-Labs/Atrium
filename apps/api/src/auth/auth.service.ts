import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/nestjs";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { decryptOAuthToken } from "better-auth/oauth2";
import { organization, magicLink, twoFactor } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { passkey } from "@better-auth/passkey";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { seedDefaultPipelines } from "../projects/pursuit-stages.service";
import { PrismaService } from "../prisma/prisma.service";
import { isAllowedRedirectUri } from "./oauth-redirect";
import { type DemoKind, type DemoSettings, demoAddressFor, demoSettings, isDemoDomainAddress } from "../demo/demo-config";
import { applyConsentOutcome } from "../mcp-auth/consent-hooks";
import { revokeCredentialsIfDemoted } from "../common/helpers/member-credentials";
import { ProjectsService } from "../projects/projects.service";
import { ContactSyncService } from "../contact-sync/contact-sync.service";
import { MailService } from "../mail/mail.service";
import { PlanOffersService } from "../plan-offers/plan-offers.service";
import { BillingService } from "../billing/billing.service";
import {
  DEFAULT_STATUSES,
  DEFAULT_BRANDING,
  DEFAULT_LEAD_SOURCES,
} from "@atrium/shared";
import { render } from "@react-email/render";
import { InvitationEmail, MagicLinkEmail, ResetPasswordEmail, VerifyEmail } from "@atrium/email";
import {
  formatInvitationExpiry,
  INVITATION_EXPIRES_IN_SECONDS,
  isInviteEmailToken,
  isPortalInviteRole,
  logsInviteLinks,
  sendInviteEmail,
} from "../clients/invitations";
import { cookieUrlWarning, secureCookies } from "../common/helpers/secure-cookies";
import { publicApiUrl } from "../common/helpers/public-api-url";
import { hashOAuthToken, mcpOAuthUnavailableReason, mcpResourceUrl } from "../common/helpers/mcp-oauth";
import { isPrivilegedRole } from "../common/helpers/privileged-role";
import { passkeyRelyingParty, passkeyUnavailableReason } from "../common/helpers/passkeys";
import { SendLimiter } from "./send-limiter";
import { googleCredentials, googleProfile, googleVouchesForEmail, keepOnlyRefreshToken, revokeGoogleToken } from "./google";
import type { GoogleCredentials } from "./google";
import type { GoogleProfile } from "better-auth/social-providers";
import { SessionCache } from "./session-cache";
import { credentialsResetLocation, FIRST_PROOF_FAILED, firstProofErrorUrl, revokeUnprovenAccess } from "./unproven-access";
import type { RevokedAccess } from "./unproven-access";
import { readVerifyEmailToken } from "./verify-email-token";
import type { VerifyEmailClaims } from "./verify-email-token";
import { adminResetStillAllowed, isAdminResetLink, recordAdminReset, resetPasswordToken } from "./admin-reset";
import { CONFIRM_EMAIL_FIRST_MESSAGE, EMAIL_NOT_VERIFIED, emailProofRequired, needsEmailProof } from "../common/helpers/email-proof";
import { onWebOrigin } from "./auth-email-links";
import { stampFor } from "../two-factor/second-factor";
import { TWO_FACTOR_BEFORE_PATHS, twoFactorAfterHook, twoFactorBeforeHook } from "../two-factor/two-factor-hooks";
import { INTERNAL_CHECK_TOKEN, verifyOwnCode } from "../two-factor/verify-own-code";
import type { CodeApi } from "../two-factor/verify-own-code";
import { isStaffAnywhere, isStaffInRequiringWorkspace } from "../two-factor/staff-requirement";
import { hookUserId, PASSKEY_BEFORE_PATHS, passkeyAfterHook, passkeyBeforeHook } from "../two-factor/passkey-hooks";
import type { PasskeyAfterInput, PasskeyHookDeps } from "../two-factor/passkey-hooks";
import { claimTotpDisable, deletePasskeyGuarded, releaseTotpDisable } from "../two-factor/passkey-delete";
import type { PasskeyDeleteOutcome } from "../two-factor/passkey-delete";
import { countRecoveryCodes } from "../two-factor/recovery-codes";
import { secondFactorsOf } from "../two-factor/second-factors-of";
import type { SecondFactors } from "../two-factor/second-factors-of";
import { sendSecurityAlert } from "../two-factor/security-alerts";
import type { SecurityAlert } from "../two-factor/security-alerts";
import { EmailRenderer } from "../mail/email-renderer";
import type { AuthHookContext, PasswordCheck, TwoFactorHookDeps } from "../two-factor/two-factor-hooks";
import type { SecondFactor } from "../two-factor/second-factor";

/** The context Better Auth passes to a before/after hook. */
type AuthHookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** The parts of Better Auth's endpoint context the session.create hook reads. */
interface SessionCreateContext {
  path?: string;
  context?: { session?: { session?: { secondFactor?: string | null }; user?: { id?: string } } | null };
}

interface AdminResetContext {
  /** The workspace whose admin asked; recorded against the token so /reset-password can re-check. */
  issuingOrgId: string;
  capturedUrl: string | null;
  emailSent: boolean;
}

/** Holds the verify URL of a magic link minted for the browser that asked, instead of emailing it. */
interface MagicLinkCapture {
  url: string | null;
}

/**
 * Set while /magic-link/verify, /verify-email or a Google sign-in runs: the
 * account whose email is being proven, when that address had never been proven
 * (and, for /verify-email, the link was opened away from that account's own
 * session). Read by the after-hook.
 */
interface FirstEmailProof {
  unprovenUserId: string | null;
  /** The Google account signing in, which stays linked, and the address Google vouches for; null otherwise. */
  googleId: string | null;
  googleEmail: string | null;
  /** The token a /reset-password request used; read by onPasswordReset (see proveEmailByPasswordReset). */
  resetToken: string | null;
}

/** What Google granted during this request's callback. See endRefusedGoogleGrant. */
interface GoogleGrant {
  token: string | null;
  googleId: string | null;
}

/** Endpoints that add a way to sign in, refused until the email is confirmed (see needsEmailProof). */
const NEEDS_EMAIL_PROOF_PATHS: ReadonlySet<string> = new Set<string>([
  "/two-factor/enable",
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
]);

/** Better Auth error code for accepting an invite (or adding a sign-in method) before confirming the email address. */
export { EMAIL_NOT_VERIFIED };

/** What the accept-invite page shows before anyone is signed in. */
export interface InvitationSummary {
  email: string;
  organizationName: string;
  /** Portal (client) invites sign in by link; staff invites keep the password form. */
  portal: boolean;
}

/** A sign-in link was emailed, or `verifyQuery` is the /magic-link/verify query that signs in right away. */
export type InviteSignInResult = { emailed: true } | { verifyQuery: string };

/** The magic link plugin's endpoint, which `auth`'s plugin-less type leaves out. */
type SignInMagicLink = (input: {
  body: { email: string; name?: string; callbackURL: string; errorCallbackURL: string };
  headers: Headers;
}) => Promise<unknown>;

/** How long wrong step-up codes are remembered for a session. */
const STEP_UP_FAILURE_TTL_MS: number = 24 * 60 * 60 * 1000;

/** How recently the session must have signed in to set a first password. */
const SET_PASSWORD_FRESH_MS: number = 10 * 60 * 1000;

export const MAGIC_LINK_EXPIRES_IN_SECONDS: number = 60 * 60;

/** The MCP OAuth plugin's `/oauth2/*` endpoints that Atrium serves; the rest answer 404. */
const MCP_OAUTH_PUBLIC_PATHS: ReadonlySet<string> = new Set<string>([
  "/oauth2/register",
  "/oauth2/authorize",
  "/oauth2/token",
  "/oauth2/consent",
  "/oauth2/revoke",
  "/oauth2/introspect",
  "/oauth2/userinfo",
  "/oauth2/end-session",
]);

/** Sign-in emails per address per window, so nobody can flood someone's inbox from the login page. */
const MAGIC_LINK_EMAILS_PER_WINDOW = 3;
const MAGIC_LINK_EMAIL_WINDOW_MS: number = 15 * 60 * 1000;

/** The request's host without a port, lowercased. */
function requestHost(request?: Request): string | null {
  const host: string | null = request?.headers.get("host") ?? null;
  return host ? host.split(":")[0].toLowerCase() : null;
}

@Injectable()
export class AuthService {
  public auth: ReturnType<typeof betterAuth>;
  private readonly logger = new Logger(AuthService.name);
  private readonly adminResetStorage = new AsyncLocalStorage<AdminResetContext>();
  private readonly magicLinkCapture = new AsyncLocalStorage<MagicLinkCapture>();
  private readonly firstEmailProof = new AsyncLocalStorage<FirstEmailProof>();
  private readonly googleGrant = new AsyncLocalStorage<GoogleGrant>();
  private readonly emailRenderer = new EmailRenderer();
  private readonly magicLinkEmails = new SendLimiter(MAGIC_LINK_EMAILS_PER_WINDOW, MAGIC_LINK_EMAIL_WINDOW_MS);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private mail: MailService,
    private billingService: BillingService,
    private contactSync: ContactSyncService,
    private projects: ProjectsService,
    private planOffers: PlanOffersService,
    // Defaulted so specs that build the service by hand need not pass one.
    private sessionCache: SessionCache = new SessionCache(),
  ) {
    const webUrl = this.config.get("WEB_URL", "http://localhost:3000");
    const apiUrl: string = publicApiUrl(this.config);
    const betterAuthSecret: string = this.config.getOrThrow("BETTER_AUTH_SECRET");
    // Lets MCP clients sign in instead of pasting an API key. Opt-out only,
    // and off on plain-HTTP installs, where the plugin cannot work.
    const mcpOAuthOff: string | null = mcpOAuthUnavailableReason(this.config);
    const mcpOAuthEnabled: boolean = mcpOAuthOff === null;
    if (mcpOAuthOff && this.config.get("MCP_OAUTH_ENABLED") !== "false") {
      this.logger.warn(`MCP sign-in (OAuth) is off: ${mcpOAuthOff}. MCP clients can still connect with an API key.`);
    }

    // Passkeys need a secure web address; off (with a warning) otherwise.
    const passkeysOff: string | null = passkeyUnavailableReason(this.config);
    if (passkeysOff) this.logger.warn(`Passkeys are off: ${passkeysOff}.`);
    const relyingParty = passkeysOff ? null : passkeyRelyingParty(this.config);

    // Shared with the CSRF guard so both cookies agree. See secure-cookies.ts.
    const useSecure: boolean = secureCookies();
    const cookieWarning: string | null = cookieUrlWarning();
    if (cookieWarning) this.logger.warn(cookieWarning);

    // Hardening applied to the MCP plugin's endpoints before they run.
    const mcpOAuthBeforeHook = async (ctx: AuthHookCtx) => {
      if (ctx.path === "/oauth2/register") {
        // Dynamic registration is anonymous, and the consent page navigates
        // the browser to the registered redirect URI — a `javascript:` or
        // `data:` URI would run script in the Atrium web origin. The body
        // reaches a before-hook unvalidated, hence the shape guards.
        const body: Record<string, unknown> = (ctx.body ?? {}) as Record<string, unknown>;
        const redirectUris: unknown = body.redirect_uris;
        const acceptable: boolean =
          Array.isArray(redirectUris) &&
          redirectUris.length > 0 &&
          redirectUris.every(
            (uri: unknown) =>
              typeof uri === "string" && isAllowedRedirectUri(uri),
          );
        if (!acceptable) {
          throw new APIError("BAD_REQUEST", {
            error: "invalid_redirect_uri",
            error_description:
              "redirect_uris must be a non-empty list of absolute URIs, and may not use the javascript, data, vbscript, blob, file or about schemes.",
          });
        }
        // Tokens are never DPoP-bound (see /oauth2/token below), so register a
        // client asking for that as plain Bearer. Set to false, not removed:
        // hook output is merged with defu, which ignores undefined.
        if (body.dpop_bound_access_tokens === undefined) return;
        return { context: { body: { ...body, dpop_bound_access_tokens: false } } };
      }

      // Endpoints the plugin adds that Atrium does not use. They are
      // session-authenticated client and consent management, outside the
      // registration rate limit and the redirect URI check above.
      if (
        ctx.path.startsWith("/oauth2/") &&
        !MCP_OAUTH_PUBLIC_PATHS.has(ctx.path)
      ) {
        throw new APIError("NOT_FOUND");
      }

      // The MCP endpoint accepts plain bearer tokens only and does not check
      // DPoP proofs, so never bind a token to a DPoP key: without the header
      // the plugin issues an ordinary Bearer token, which RFC 9449 lets the
      // client use as one.
      if (ctx.path === "/oauth2/token") {
        // Hook headers are merged into the request's, so blank it rather than
        // delete it; the plugin treats an empty DPoP header as none.
        if (!ctx.headers?.has("dpop")) return;
        return { context: { headers: new Headers({ dpop: "" }) } };
      }

      if (ctx.path !== "/oauth2/authorize") return;

      // Authorize takes its parameters from the query, or from a form body
      // on POST. Patch whichever one the plugin will read.
      const fromBody: boolean = ctx.method === "POST";
      const params = ((fromBody ? ctx.body : ctx.query) ?? {}) as Record<string, unknown>;

      // Defence in depth for clients registered before the check above.
      const redirectUri: unknown = params.redirect_uri;
      if (
        redirectUri !== undefined &&
        (typeof redirectUri !== "string" || !isAllowedRedirectUri(redirectUri))
      ) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_request",
          error_description: "redirect_uri is not an acceptable absolute URI.",
        });
      }
      // A dpop_jkt binds the code to a DPoP key, and the token endpoint would
      // then demand a proof Atrium strips. Discovery doesn't advertise DPoP.
      if (params.dpop_jkt !== undefined) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_request",
          error_description: "DPoP is not supported. Use a plain Bearer token.",
        });
      }

      // Always show the consent page. The plugin skips it once a user has
      // consented to a client, and no real MCP client sends prompt=consent,
      // but the consent page is where the user picks the workspace the
      // client acts in, so it is never optional. Overwritten rather than
      // merged, so a `prompt=none` cannot turn consent into an error.
      // That also drops login/create/select_account: Atrium resumes from its
      // own login page by rebuilding the authorize URL, so a kept
      // prompt=login would send the user back to sign in forever.
      const forced: Record<string, unknown> = { ...params, prompt: "consent" };
      return { context: fromBody ? { body: forced } : { query: forced } };
    };

    // The other half of the two-step consent: /oauth2/consent is where the
    // user's Allow takes effect, so the workspace choice is parked as an
    // McpPendingGrant beforehand and only becomes a grant here, after the
    // endpoint has actually succeeded. See applyConsentOutcome.
    const mcpOAuthAfterHook = async (ctx: AuthHookCtx): Promise<void> => {
      if (ctx.path !== "/oauth2/consent") return;
      // /oauth2/consent runs behind sessionMiddleware, so the signed-in user
      // is on the context by the time an after-hook sees it; `returned` holds
      // the endpoint's APIError when it failed.
      const context = ctx.context as {
        returned?: unknown;
        session?: { user?: { id?: string } };
      };
      // ctx.context.secret: the secret Better Auth signed oauth_query with (BETTER_AUTH_SECRETS when rotating).
      await applyConsentOutcome(
        this.prisma,
        ctx.context.secret,
        { returned: context.returned, body: ctx.body, sessionUserId: context.session?.user?.id },
        (userId: string): void => this.sessionCache.deleteUser(userId),
      );
    };

    const twoFactorDeps: TwoFactorHookDeps = {
      prisma: this.prisma,
      forgetSession: (token: string): void => this.sessionCache.delete(token),
      forgetUser: (userId: string): void => this.sessionCache.deleteUser(userId),
      isStaffInRequiringWorkspace: (userId: string): Promise<boolean> =>
        isStaffInRequiringWorkspace(this.prisma, userId),
      factorsOf: (userId: string): Promise<SecondFactors> => secondFactorsOf(this.prisma, userId),
      claimTotpDisable: (userId: string): Promise<"ok" | "last_factor"> => claimTotpDisable(this.prisma, userId),
      releaseTotpDisable: async (userId: string): Promise<void> => {
        try {
          await releaseTotpDisable(this.prisma, userId);
        } catch (err) {
          // It expires on its own within a minute.
          this.logger.error(`Could not clear the 2FA turn-off mark: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
      sendAlert: (userId: string, alert: SecurityAlert): Promise<void> => this.sendAlert(userId, alert),
      verifyOwnCode: (code: string, headers: Headers): Promise<boolean> =>
        verifyOwnCode(this.auth.api as unknown as CodeApi, code, headers),
      checkPassword: (userId: string, password: string | undefined): Promise<PasswordCheck> =>
        this.checkPassword(userId, password),
      internalCheckToken: INTERNAL_CHECK_TOKEN,
      // Feeds an alert email only, so a failure must not fail the sign-in.
      recoveryCodesLeft: async (userId: string): Promise<number> => {
        try {
          const { secretConfig } = await this.auth.$context;
          return (await countRecoveryCodes(this.prisma, secretConfig, userId)) ?? 0;
        } catch (err) {
          this.logger.error(`Could not count recovery codes: ${err instanceof Error ? err.message : String(err)}`);
          return 0;
        }
      },
      recordStepUpFailure: (sessionId: string): Promise<number> => this.recordStepUpFailure(sessionId),
    };

    const passkeyDeps: PasskeyHookDeps = {
      ...twoFactorDeps,
      isStaffAnywhere: (userId: string): Promise<boolean> => isStaffAnywhere(this.prisma, userId),
      deletePasskey: (userId: string, passkeyId: string): Promise<PasskeyDeleteOutcome> =>
        deletePasskeyGuarded(this.prisma, userId, passkeyId, (id: string) => isStaffInRequiringWorkspace(this.prisma, id)),
      passkeyOwner: async (credentialId: string): Promise<string | null> => {
        const passkey: { userId: string } | null = await this.prisma.passkey.findFirst({
          where: { credentialID: credentialId },
          select: { userId: true },
        });
        return passkey?.userId ?? null;
      },
    };

    // Cast: better-auth >=1.6 makes Auth<Options> invariant, so the concrete
    // instance no longer assigns to the default-typed field.
    const google: GoogleCredentials | null = googleCredentials(this.config);
    this.auth = betterAuth({
      database: prismaAdapter(this.prisma, { provider: "postgresql" }),
      secret: betterAuthSecret,
      baseURL: apiUrl,
      basePath: "/api/auth",
      session: {
        expiresIn: 60 * 60 * 24 * 30,   // 30 days
        updateAge: 60 * 60 * 24,         // refresh if older than 1 day
        // Which second factor this session passed, if any. Stamped by the
        // session.create hook and the two-factor after-hook, never by input.
        // No default, so a replacement session can carry its predecessor's.
        additionalFields: {
          secondFactor: { type: "string", required: false, input: false },
          passkeyVerifiedAt: { type: "date", required: false, input: false },
        },
      },
      // Only when the operator configured their own Google OAuth client. Google links to
      // an existing account only when it vouches for the email (googleVouchesForEmail:
      // Gmail or Google Workspace only). An account whose email was never confirmed is
      // linked too, but loses every earlier way in, since someone else may have set them
      // up (see stripBeforeGoogleProof). A Google session doesn't count as a second factor: a
      // user with 2FA is still asked for their code.
      // Google's refresh token is stored encrypted with the auth secret.
      account: { encryptOAuthTokens: true, accountLinking: { requireLocalEmailVerified: false } },
      socialProviders: google
        ? {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
              prompt: "select_account",
              // A refresh token, so GoogleGrantCheckTask can notice a deleted or suspended Google account.
              accessType: "offline",
              // Better Auth's own, plus the vouching rule and a note of the grant (see endRefusedGoogleGrant).
              getUserInfo: async (tokens) => {
                if (!tokens.idToken) return null;
                const profile: GoogleProfile = googleProfile(tokens.idToken);
                const grant: GoogleGrant | undefined = this.googleGrant.getStore();
                if (grant) {
                  grant.token = tokens.refreshToken ?? tokens.accessToken ?? null;
                  grant.googleId = profile.sub;
                }
                const vouched: boolean = googleVouchesForEmail(profile);
                if (vouched) {
                  const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
                  if (!proof) throw new Error("Google sign-in outside handleRequest");
                  proof.googleId = profile.sub;
                  // The exact form Better Auth looks the account up by.
                  proof.googleEmail = profile.email.toLowerCase();
                }
                return {
                  user: {
                    name: profile.name,
                    email: profile.email,
                    image: profile.picture,
                    emailVerified: vouched,
                  },
                  data: profile,
                };
              },
            },
          }
        : {},
      rateLimit: {
        // Dynamic client registration is unauthenticated by design, so cap it
        // well below the global default.
        customRules: {
          "/oauth2/register": { window: 3600, max: 10 },
        },
      },
      databaseHooks: {
        // Only Google's refresh token is kept, encrypted, for the daily check (see keepOnlyRefreshToken).
        account: {
          create: { before: async (account) => ({ data: keepOnlyRefreshToken(account) }) },
          update: { before: async (account) => ({ data: keepOnlyRefreshToken(account) }) },
          delete: {
            // Unlinking Google also ends Atrium's grant at Google.
            after: async (account, ctx) => {
              if (account.providerId !== "google" || !account.refreshToken || !ctx) return;
              try {
                await revokeGoogleToken(await decryptOAuthToken(account.refreshToken, ctx.context));
              } catch (err) {
                this.logger.error(`Could not revoke the Google grant of account ${account.id}: ${err instanceof Error ? err.message : String(err)}`);
              }
            },
          },
        },
        user: {
          update: {
            before: async (user) => {
              if (user.emailVerified === true) await this.stripBeforeGoogleProof();
            },
          },
          create: {
            // Every route that can mint a user funnels through here: the
            // email/password endpoint /accept-invite posts to directly, the
            // onboarding endpoint, and social sign-in. See maySignUp.
            before: async (user) => {
              if (!(await this.maySignUp(user.email))) {
                // Two reasons land here, and telling an operator "signups are
                // disabled" while signups are open would send them to the
                // wrong setting entirely.
                // A code, so the Google callback redirects to the error page with it
                // instead of answering with bare JSON on the API's address.
                throw new APIError("FORBIDDEN", isDemoDomainAddress(user.email)
                  ? {
                      message: "That address is reserved for the public demo and cannot be registered.",
                      code: "DEMO_ADDRESS_RESERVED",
                    }
                  : {
                      message: "Signups are disabled on this instance. Ask the workspace owner for an invitation.",
                      code: "SIGNUP_DISABLED",
                    });
              }
              return { data: user };
            },
          },
        },
        session: {
          create: {
            // Stamp a deterministic active org on every new session. Without
            // this the web app fell back to orgs[0] from an unordered list,
            // so a user who owns one org and is a client of another could
            // land on either, and on a different one each login.
            // Also records which second factor the session passed; see stampFor.
            before: async (session, ctx) => {
              const activeOrganizationId =
                await this.getPreferredActiveOrgForUserId(session.userId);
              const secondFactor: SecondFactor | null = await this.secondFactorForNewSession(
                session.userId,
                ctx as SessionCreateContext | null | undefined,
              );
              return {
                data: {
                  ...session,
                  ...(activeOrganizationId ? { activeOrganizationId } : {}),
                  secondFactor,
                },
              };
            },
          },
        },
      },
      trustedOrigins: (request?: Request) => this.trustedOriginsFor(request),
      hooks: {
        before: createAuthMiddleware(async (ctx: AuthHookCtx) => {
          if (NEEDS_EMAIL_PROOF_PATHS.has(ctx.path)) {
            const session = await getSessionFromCtx(ctx);
            if (session) await this.assertEmailProvenForSignInMethod(session.user.id);
          }
          if (ctx.path === "/reset-password") {
            const token: unknown = resetPasswordToken(ctx.body, ctx.query);
            await this.assertAdminResetStillAllowed(token);
            const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
            if (proof && typeof token === "string" && token) proof.resetToken = token;
          }
          if (TWO_FACTOR_BEFORE_PATHS.has(ctx.path)) {
            const session = await getSessionFromCtx(ctx);
            const user = session?.user as { id: string; twoFactorEnabled?: boolean | null } | undefined;
            const body = (ctx.body ?? {}) as { code?: unknown; password?: unknown };
            await twoFactorBeforeHook(
              {
                path: ctx.path,
                userId: user?.id ?? null,
                twoFactorEnabled: user?.twoFactorEnabled === true,
                code: typeof body.code === "string" ? body.code : undefined,
                password: typeof body.password === "string" ? body.password : undefined,
                headers: ctx.headers ?? new Headers(),
              },
              twoFactorDeps,
            );
          }
          if (PASSKEY_BEFORE_PATHS.has(ctx.path)) {
            const session = await getSessionFromCtx(ctx);
            // Returns the response itself for delete-passkey (see passkeyBeforeHook).
            const answered = await passkeyBeforeHook(
              {
                path: ctx.path,
                userId: session?.user.id ?? null,
                isDemoUser: isDemoDomainAddress(session?.user.email ?? ""),
                body: (ctx.body ?? {}) as Record<string, unknown>,
              },
              passkeyDeps,
            );
            if (answered) return answered;
          }
          if (ctx.path === "/magic-link/verify") {
            const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
            if (proof) proof.unprovenUserId = await this.unprovenMagicLinkUser(ctx.query?.token);
          }
          if (ctx.path === "/verify-email") {
            const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
            if (proof) {
              let sessionUserId: string | null = null;
              try {
                sessionUserId = (await getSessionFromCtx(ctx))?.user.id ?? null;
              } catch (err) {
                this.logger.warn(`Could not read the session on /verify-email: ${err instanceof Error ? err.message : String(err)}`);
              }
              // The secret Better Auth itself verifies with: BETTER_AUTH_SECRETS (rotation) wins over BETTER_AUTH_SECRET.
              proof.unprovenUserId = await this.unprovenVerifyEmailUser(ctx.query?.token, sessionUserId, ctx.context.secret);
            }
          }
          return mcpOAuthEnabled ? mcpOAuthBeforeHook(ctx) : undefined;
        }),
        after: createAuthMiddleware(async (ctx: AuthHookCtx): Promise<void> => {
          await twoFactorAfterHook(ctx as unknown as AuthHookContext, twoFactorDeps);
          if (ctx.path.startsWith("/passkey/")) await passkeyAfterHook(await this.passkeyAfterInput(ctx), passkeyDeps);
          if (mcpOAuthEnabled) await mcpOAuthAfterHook(ctx);
          // Not tied to a path: Google signs in through its callback or an id token posted to /sign-in/social.
          const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
          // Only a sign-in that worked sets newSession; a bad token redirects without one.
          const newSession = ctx.context.newSession as { session: { token: string }; user: { id: string } } | null;
          if (proof?.unprovenUserId && newSession?.user.id === proof.unprovenUserId) {
            const googleCallback: boolean = ctx.path.startsWith("/callback/");
            try {
              await this.stripUnprovenAccess(proof.unprovenUserId, newSession.session.token, ctx.path, proof.googleId);
            } catch (err) {
              // The endpoint was about to redirect to its callback; send the browser to the error page instead.
              const errorUrl: string | null = googleCallback
                ? `${new URL(webUrl).origin}/login?via=google&error=${FIRST_PROOF_FAILED}`
                : firstProofErrorUrl(ctx.path, ctx.query ?? {}, ctx.context.baseURL);
              if (errorUrl) throw ctx.redirect(errorUrl);
              throw err;
            }
            if (ctx.path === "/verify-email" || googleCallback) {
              // Tell the landing page why other devices were signed out, so it can say how to sign in there again.
              const location: string | null = credentialsResetLocation(
                ctx.context.responseHeaders?.get("location"),
                new URL(webUrl).origin,
              );
              if (location) ctx.setHeader("location", location);
            }
          }
        }),
      },
      // Firebase Hosting strips all cookies except "__session".
      // When FIREBASE_HOSTING=true, override the cookie name.
      // On other hosts (Coolify, VPS, etc.) use Better Auth defaults.
      ...(this.config.get("FIREBASE_HOSTING") === "true"
        ? {
            advanced: {
              useSecureCookies: false,
              cookies: {
                session_token: {
                  name: "__session",
                  attributes: {
                    secure: true,
                    httpOnly: true,
                    sameSite: "lax" as const,
                    path: "/",
                  },
                },
              },
            },
          }
        : {
            advanced: {
              useSecureCookies: useSecure,
            },
          }),
      emailAndPassword: {
        enabled: true,
        minPasswordLength: 8,
        maxPasswordLength: 128,
        // Revoke all existing sessions when a password is reset so a stolen or
        // forgotten session can't be used after the user (or an admin) recovers
        // the account.
        revokeSessionsOnPasswordReset: true,
        // Only called once the reset worked. `user` is as it was before the reset.
        onPasswordReset: async ({ user }: { user: { id: string; emailVerified: boolean } }): Promise<void> => {
          await this.sendAlert(user.id, { kind: "password_changed", signedOut: true });
          await this.proveEmailByPasswordReset(user, this.firstEmailProof.getStore()?.resetToken ?? null);
        },
        sendResetPassword: async ({ user, url, token }) => {
          const ctx = this.adminResetStorage.getStore();
          if (ctx) {
            // Marker first: without it /reset-password can't re-check the link, so the
            // admin only gets the URL (and the email only goes out) once it is recorded.
            // Same lifetime as Better Auth's own token row (its 1 hour default).
            await recordAdminReset(this.prisma, token, ctx.issuingOrgId, new Date(Date.now() + 60 * 60 * 1000));
            ctx.capturedUrl = onWebOrigin(url, { webUrl, apiUrl });
          }
          const html = await render(ResetPasswordEmail({ url: onWebOrigin(url, { webUrl, apiUrl }) }));
          // Carries a credential token: only through the trusted channel (see MailService.authEmailChannel).
          const result = await this.mail.sendAuthEmail(user.email, "Reset your password", html);
          if (ctx) ctx.emailSent = result.sent;
        },
      },
      emailVerification: {
        sendOnSignUp: true,
        autoSignInAfterVerification: true,
        sendVerificationEmail: async ({ user, url }) => {
          try {
            const html = await render(VerifyEmail({ url: onWebOrigin(url, { webUrl, apiUrl }) }));
            await this.mail.sendAuthEmail(user.email, "Verify your email address", html);
          } catch (err) {
            // Never fail the sign-up over it; the page offers "Resend confirmation email".
            this.logger.error(`Verification email not sent: ${err instanceof Error ? err.message : String(err)}`);
          }
        },
      },
      plugins: [
        organization({
          allowUserToCreateOrganization: (user: { id: string }) =>
            this.mayCreateOrganization(user.id),
          // Better Auth's default is 48 hours, which a client who reads email
          // on Monday misses for an invite sent on Friday.
          invitationExpiresIn: INVITATION_EXPIRES_IN_SECONDS,
          sendInvitationEmail: async ({ invitation, inviter, organization }) => {
            let sent: boolean = false;
            try {
              const result = await sendInviteEmail(
                { mail: this.mail, config: this.config },
                invitation,
                `You've been invited to ${organization.name}`,
                (inviteUrl: string) =>
                  render(
                    InvitationEmail({
                      inviteUrl,
                      organizationName: organization.name,
                      inviterName: inviter.user.name,
                      expiresOn: formatInvitationExpiry(new Date(invitation.expiresAt)),
                    }),
                  ),
              );
              sent = result.sent;
            } finally {
              // Lets a local tester accept an invite without a working mail provider.
              if (logsInviteLinks(process.env.NODE_ENV)) {
                this.logger.log(
                  `Invitation for ${invitation.email} ${sent ? "emailed" : "NOT emailed"}; accept at ${webUrl}/accept-invite?id=${invitation.id}`,
                );
              }
            }
          },
          organizationHooks: {
            // The clients page disables inviting at the limit; this makes the API agree.
            beforeCreateInvitation: async ({ invitation }) => {
              await this.assertInviteWithinPlan(invitation.organizationId, invitation.role);
            },
            // Invites sent during a trial can be accepted after the drop to Free; re-check then.
            // The invite being accepted is still pending and counted, so it is reserved out.
            beforeAcceptInvitation: async ({ invitation, user }) => {
              await this.assertEmailProvenForInvite(user);
              await this.assertInviteWithinPlan(invitation.organizationId, invitation.role ?? "member", 1);
            },
            afterCreateInvitation: async ({ invitation }) => {
              try {
                await this.contactSync.recordInvited(invitation.organizationId, invitation.email, invitation.role);
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to record invitation on contact", err);
              }
              try {
                await this.planOffers.recordClientInvited(invitation.organizationId, invitation.role ?? null);
              } catch (err) {
                this.logger.error("Failed to record the invite for plan offers", err);
              }
            },
            afterAcceptInvitation: async ({ invitation, user }) => {
              if ((invitation.role ?? "member") !== "member") return;
              try {
                await this.contactSync.ensureForMember(invitation.organizationId, user.id);
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to sync contact after invitation accepted", err);
              }
              try {
                // A potential contract won with "Invite to the portal now" promised this client access.
                await this.projects.grantPendingAccess(invitation.organizationId, user.id, user.email);
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to grant project access after invitation accepted", err);
              }
            },
            afterCreateOrganization: async ({ organization }) => {
              await this.seedOrganizationDefaults(organization.id);
              try {
                await this.billingService.initializeFreePlan(organization.id, { trial: true });
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to initialize free plan", err);
              }
            },
            // Atrium's own role endpoint revokes in the same transaction
            // (ClientsService.changeRole); this covers Better Auth's route.
            afterUpdateMemberRole: async ({ member, previousRole }) => {
              try {
                await revokeCredentialsIfDemoted(this.prisma, member);
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to revoke credentials after demotion", err);
              }
              // Cached sessions carry the old role, and cached bearer entries the revoked keys and grants.
              this.sessionCache.deleteUser(member.userId);
              try {
                await this.contactSync.syncRoleChange(
                  member.organizationId,
                  member.userId,
                  previousRole,
                  member.role,
                );
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to sync contact after role change", err);
              }
            },
            // Atrium's own remove endpoint detaches itself (ClientsService.removeMember);
            // this covers Better Auth's /organization/remove-member. /organization/leave
            // does not fire this hook in Better Auth 1.4.18.
            afterRemoveMember: async ({ member }) => {
              // Cached sessions, API keys and OAuth tokens still carry the membership.
              this.sessionCache.deleteUser(member.userId);
              if (member.role !== "member") return;
              try {
                await this.contactSync.detachMember(member.organizationId, member.userId);
              } catch (err) {
                Sentry.captureException(err);
                this.logger.error("Failed to detach contact after member removal", err);
              }
            },
          },
        }),
        twoFactor({
          issuer: "Atrium",
          twoFactorPage: "/login/2fa",
          // Clients who only sign in by email link have no password to give.
          allowPasswordless: true,
          backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: "encrypted" },
        }),
        // Pinned to the web address: the plugin's defaults would use the API
        // host and trust custom portal domains. User verification is required
        // so a passkey counts as two factors (device plus PIN or biometric).
        ...(relyingParty
          ? [
              passkey({
                rpID: relyingParty.rpID,
                rpName: "Atrium",
                origin: relyingParty.origin,
                authenticatorSelection: { residentKey: "required", userVerification: "required" },
              }),
            ]
          : []),
        magicLink({
          expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
          sendMagicLink: ({ email, url }) => this.deliverMagicLink(email, url),
        }),
        ...(mcpOAuthEnabled
          ? [
              mcp({
                loginPage: `${webUrl}/login`,
                consentPage: `${webUrl}/oauth/consent`,
                resource: mcpResourceUrl(this.config),
                // Opaque access tokens, stored (hashed) in the database, so
                // Disconnect and a workspace change take effect at once.
                disableJwtPlugin: true,
                storeTokens: { hash: hashOAuthToken },
                // MCP clients register themselves (RFC 7591) with no account.
                allowDynamicClientRegistration: true,
                allowUnauthenticatedClientRegistration: true,
                // Native clients (Claude Code, Cursor) register loopback or
                // custom-scheme redirects without saying they are native.
                clientRegistrationDefaultApplicationType: "infer",
                scopes: ["openid", "profile", "email", "offline_access"],
                accessTokenExpiresIn: 3600,
                refreshTokenExpiresIn: 60 * 60 * 24 * 30,
              }),
            ]
          : []),
      ],
    }) as unknown as ReturnType<typeof betterAuth>;
  }

  /**
   * Seeds default project statuses and branding for a new organization.
   * Called after organization creation.
   */
  async seedOrganizationDefaults(organizationId: string) {
    await this.prisma.$transaction(async (tx) => {
      for (const status of DEFAULT_STATUSES) {
        await tx.projectStatus.create({
          data: {
            name: status.name,
            slug: status.slug,
            order: status.order,
            color: status.color,
            organizationId,
          },
        });
      }
      await tx.branding.create({
        data: {
          organizationId,
          primaryColor: DEFAULT_BRANDING.primaryColor,
        },
      });
      await tx.systemSettings.create({
        data: { organizationId },
      });
      await tx.leadSource.createMany({
        data: DEFAULT_LEAD_SOURCES.map((name) => ({ organizationId, name })),
        skipDuplicates: true,
      });
      await seedDefaultPipelines(tx, organizationId);
    });
  }

  /** What passkeyAfterHook needs from Better Auth's after-hook context. */
  private async passkeyAfterInput(ctx: AuthHookCtx): Promise<PasskeyAfterInput> {
    const context = ctx.context as unknown as {
      returned?: unknown;
      session?: { session: { token: string; secondFactor?: string | null }; user: { id: string } } | null;
      newSession?: { session: { token: string }; user: { id: string } } | null;
      authCookies: { sessionToken: { name: string } };
      secret: string;
    };
    // The cookie the browser sent: for a passkey sign-in, the session it is replacing.
    const signed = ctx as unknown as { getSignedCookie: (name: string, secret: string) => Promise<string | null | false> };
    let previousToken: string | null = null;
    try {
      previousToken = (await signed.getSignedCookie(context.authCookies.sessionToken.name, context.secret)) || null;
    } catch (err) {
      this.logger.warn(`Could not read the session cookie: ${err instanceof Error ? err.message : String(err)}`);
    }
    const current = context.session ?? null;
    return {
      path: ctx.path,
      ok: !(context.returned instanceof Error),
      userId: hookUserId(current?.user.id ?? null, context.newSession?.user.id ?? null),
      currentSession: current
        ? { token: current.session.token, secondFactor: current.session.secondFactor ?? null }
        : null,
      previousToken,
      newSessionToken: context.newSession?.session.token ?? null,
    };
  }

  /** Emails a user about a change to their account security. Never throws. */
  sendAlert(userId: string, alert: SecurityAlert): Promise<void> {
    return sendSecurityAlert(
      { prisma: this.prisma, mail: this.mail, renderer: this.emailRenderer, logger: this.logger },
      userId,
      alert,
    );
  }

  /**
   * Counts a wrong step-up code for one session, in the verification table so
   * every API instance shares the count. Expires with the session's challenge.
   */
  private async recordStepUpFailure(sessionId: string): Promise<number> {
    const identifier: string = `two-factor-step-up:${sessionId}`;
    // One row per wrong code, then count: codes sent in parallel can't overwrite each other's count.
    await this.prisma.verification.create({
      data: {
        id: randomUUID(),
        identifier,
        value: "1",
        expiresAt: new Date(Date.now() + STEP_UP_FAILURE_TTL_MS),
      },
    });
    return this.prisma.verification.count({ where: { identifier, expiresAt: { gt: new Date() } } });
  }

  /** The user's password against their credential account; "none" when they have no password. */
  private async checkPassword(userId: string, password: string | undefined): Promise<PasswordCheck> {
    const account: { password: string | null } | null = await this.prisma.account.findFirst({
      where: { userId, providerId: "credential" },
      select: { password: true },
    });
    if (!account?.password) return "none";
    if (!password) return "wrong";
    const context = await this.auth.$context;
    const matches: boolean = await context.password.verify({ hash: account.password, password });
    return matches ? "ok" : "wrong";
  }

  /** See stampFor. Only a password sign-in needs to know whether the user has TOTP. */
  private async secondFactorForNewSession(
    userId: string,
    ctx: SessionCreateContext | null | undefined,
  ): Promise<SecondFactor | null> {
    const path: string = ctx?.path ?? "";
    const current = ctx?.context?.session;
    const currentSecondFactor: string | null = current?.session?.secondFactor ?? null;
    const sameUser: boolean = current?.user?.id === userId;
    let userHasTotp: boolean = false;
    if (path === "/sign-in/email" || path === "/sign-in/username") {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { twoFactorEnabled: true },
      });
      userHasTotp = user?.twoFactorEnabled === true;
    }
    return stampFor({ path, currentSecondFactor, userHasTotp, sameUser });
  }

  async handleRequest(request: Request): Promise<Response> {
    const grant: GoogleGrant = { token: null, googleId: null };
    const proof: FirstEmailProof = { unprovenUserId: null, googleId: null, googleEmail: null, resetToken: null };
    const response: Response = await this.googleGrant.run(grant, () =>
      this.firstEmailProof.run(proof, () => this.auth.handler(request)),
    );
    await this.endRefusedGoogleGrant(grant, response);
    return response;
  }

  /**
   * Google sends a refresh token only when the person consents, so a refused
   * sign-in would use it up and a later one that works would have none for
   * GoogleGrantCheckTask. Ending the grant makes Google ask again next time.
   * Not when the Google account is already linked: its stored token would die too.
   */
  private async endRefusedGoogleGrant(grant: GoogleGrant, response: Response): Promise<void> {
    if (!grant.token || !grant.googleId) return;
    const location: string = response.headers.get("location") ?? "";
    if (response.status < 400 && !/[?&]error=/.test(location)) return;
    try {
      const linked: number = await this.prisma.account.count({
        where: { providerId: "google", accountId: grant.googleId },
      });
      if (linked === 0) await revokeGoogleToken(grant.token);
    } catch (err) {
      this.logger.error(`Could not end a refused Google grant: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Refuses adding a passkey, authenticator app or API key until the email is confirmed. See needsEmailProof. */
  async assertEmailProvenForSignInMethod(userId: string): Promise<void> {
    if (!(await needsEmailProof({ prisma: this.prisma, mail: this.mail }, userId))) return;
    throw new APIError("FORBIDDEN", { message: CONFIRM_EMAIL_FIRST_MESSAGE, code: EMAIL_NOT_VERIFIED });
  }

  /** Refuses an admin-issued reset link once the person is tied to another workspace. See adminResetStillAllowed. */
  async assertAdminResetStillAllowed(token: unknown): Promise<void> {
    if (typeof token !== "string" || !token) return;
    if (await adminResetStillAllowed(this.prisma, token)) return;
    this.logger.warn("Refused an admin-issued password reset: the account is now tied to another workspace");
    throw new APIError("FORBIDDEN", {
      message:
        "This reset link can no longer be used because the account now belongs to another workspace. " +
        'Use "Forgot password" on the sign-in page instead.',
      code: "ADMIN_RESET_NOT_ALLOWED",
    });
  }

  /**
   * Holding an invite link is not proof of owning the invited inbox: anyone
   * with it can sign up as the invitee with their own password. So an
   * unconfirmed account may not join, while the install has a trusted channel
   * for the confirmation email (see emailProofRequired). Without one nothing
   * could be confirmed, so the rule is off and invites work as before.
   */
  async assertEmailProvenForInvite(user: { emailVerified: boolean }): Promise<void> {
    if (user.emailVerified) return;
    if (!(await emailProofRequired(this.mail))) return;
    throw new APIError("FORBIDDEN", {
      message: "Confirm your email address to join. We've emailed you a link.",
      code: EMAIL_NOT_VERIFIED,
    });
  }

  /** The account a magic-link token signs in to, if its email address was never proven. */
  async unprovenMagicLinkUser(token: unknown): Promise<string | null> {
    if (typeof token !== "string" || !token) return null;
    try {
      const row: { value: string } | null = await this.prisma.verification.findFirst({
        where: { identifier: `magic-link:${token}` },
        select: { value: true },
      });
      if (!row) return null;
      let email: unknown;
      try {
        email = (JSON.parse(row.value) as { email?: unknown }).email;
      } catch {
        return null;
      }
      if (typeof email !== "string") return null;
      const user: { id: string; emailVerified: boolean } | null = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true, emailVerified: true },
      });
      return user && !user.emailVerified ? user.id : null;
    } catch (err) {
      // Fail the link rather than let it prove the address while skipping the clean-up.
      this.logger.error(`Could not check the magic link's account: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * The account a verify-email link confirms, if its address was never proven
   * and the link was opened somewhere other than that account's own session.
   * Opened in the browser that signed up, it is the signer confirming their
   * own address, and they keep everything. Opened anywhere else, whoever set
   * the account up may only have known the address (and squatted it before
   * an invite, or before the real owner signed up), so its sign-in methods
   * go; the landing page is told so it can explain (see credentialsResetLocation).
   *
   * `secret` is the one Better Auth verifies the token with (ctx.context.secret).
   */
  async unprovenVerifyEmailUser(token: unknown, sessionUserId: string | null, secret: string): Promise<string | null> {
    try {
      const claims: VerifyEmailClaims | null = readVerifyEmailToken(token, secret);
      if (!claims) return null;
      const user: { id: string; emailVerified: boolean } | null = await this.prisma.user.findFirst({
        where: { email: { equals: claims.email, mode: "insensitive" } },
        select: { id: true, emailVerified: true },
      });
      if (!user || user.emailVerified) return null;
      if (claims.userId && claims.userId !== user.id) return null;
      return sessionUserId === user.id ? null : user.id;
    } catch (err) {
      // Fail the link rather than let it prove the address while skipping the clean-up.
      this.logger.error(`Could not check the verify-email link's account: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * Better Auth is about to mark an email confirmed. When Google is what proves
   * it, everything set up on the account before goes first, so a failure in
   * between can never leave it confirmed with an earlier password still working.
   * The after-hook then clears any session created meanwhile. Throwing here
   * fails the sign-in with the email still unconfirmed, so a retry starts over.
   */
  private async stripBeforeGoogleProof(): Promise<void> {
    const proof: FirstEmailProof | undefined = this.firstEmailProof.getStore();
    if (!proof?.googleEmail) return;
    try {
      const user: { id: string; emailVerified: boolean } | null = await this.prisma.user.findUnique({
        where: { email: proof.googleEmail },
        select: { id: true, emailVerified: true },
      });
      if (!user || user.emailVerified) return;
      await revokeUnprovenAccess(this.prisma, user.id, { sessionToken: null, password: false, googleId: proof.googleId });
      this.sessionCache.deleteUser(user.id);
      proof.unprovenUserId = user.id;
      this.logger.warn(`Google is confirming the email of an unverified account (${user.id}); removed its earlier ways in`);
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(
        `Could not strip access from an unverified account before Google confirmed it: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new APIError("INTERNAL_SERVER_ERROR", {
        message: "We couldn't confirm your email address. Please try again.",
        code: FIRST_PROOF_FAILED,
      });
    }
  }

  /**
   * A link or a Google sign-in just proved the email of an account nobody had proven before.
   * Everything set up on it so far (password, sessions, passkeys, authenticator
   * app, API keys, connected apps) may belong to someone who only knew the
   * address, so it goes; only the new session (and the Google account that
   * did the proving, `keepGoogleId`) stays. The session cache (cookie and
   * bearer entries) is flushed too, or a revoked session or key would keep
   * working until its entry expires.
   *
   * Fails closed. This runs after Better Auth has already marked the email
   * verified and created the new session, so if revoking fails both are undone
   * and the request fails: the account stays unproven and the person can try
   * the link again (a verify-email link is reusable until it expires) or ask
   * for a new one (a magic link is used up).
   */
  async stripUnprovenAccess(
    userId: string,
    keepSessionToken: string,
    via: string = "/magic-link/verify",
    keepGoogleId: string | null = null,
  ): Promise<void> {
    try {
      const revoked: RevokedAccess = await revokeUnprovenAccess(this.prisma, userId, {
        sessionToken: keepSessionToken,
        password: false,
        googleId: keepGoogleId,
      });
      this.sessionCache.deleteUser(userId);
      this.logger.warn(
        `First proof of email (${via}) for an unverified account (${userId}); removed ` +
          `${revoked.passwords} password(s), ${revoked.socialLinks} Google sign-in(s), ${revoked.sessions} other session(s), ${revoked.passkeys} passkey(s), ` +
          `${revoked.twoFactor} authenticator app(s), ${revoked.apiKeys} API key(s), ` +
          `${revoked.mcpGrants} connected app(s) and ${revoked.oauthTokens} OAuth token(s)`,
      );
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(
        `Could not strip access from an unverified account (${userId}) on ${via}; undoing the proof: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      await this.undoEmailProof(userId, keepSessionToken);
      throw new APIError("INTERNAL_SERVER_ERROR", {
        message: "We couldn't confirm your email address. Please try the link again, or request a new one.",
        code: "EMAIL_PROOF_FAILED",
      });
    }
  }

  /**
   * Better Auth just reset this account's password with `token`. A reset link
   * the person asked for themselves was emailed to them, so using it proves
   * the address, like a magic link does (see stripUnprovenAccess). Better Auth
   * neither marks the email verified nor clears what was set up before, so
   * this does both: everything but the new password goes (Better Auth has
   * already revoked every session), then the email is marked verified.
   *
   * An admin-issued link proves nothing (it may have been handed to the
   * admin; see isAdminResetLink), nor does a reset without a token from a
   * request (a server-side call), so neither changes anything.
   *
   * Fails closed: if anything fails, the email stays unverified and the
   * request fails. The new password stays (Better Auth has already saved it)
   * and the person can ask for another link, which tries again.
   */
  async proveEmailByPasswordReset(user: { id: string; emailVerified: boolean }, token: string | null): Promise<void> {
    if (user.emailVerified || !token) return;
    try {
      if (await isAdminResetLink(this.prisma, token)) return;
      const revoked: RevokedAccess = await revokeUnprovenAccess(this.prisma, user.id, {
        sessionToken: null,
        password: true,
        googleId: null,
      });
      this.sessionCache.deleteUser(user.id);
      await this.prisma.user.update({ where: { id: user.id }, data: { emailVerified: true } });
      this.logger.warn(
        `First proof of email (/reset-password) for an unverified account (${user.id}); removed ` +
          `${revoked.socialLinks} Google sign-in(s), ${revoked.sessions} session(s), ${revoked.passkeys} passkey(s), ${revoked.twoFactor} authenticator app(s), ` +
          `${revoked.apiKeys} API key(s), ${revoked.mcpGrants} connected app(s) and ${revoked.oauthTokens} OAuth token(s)`,
      );
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(
        `Could not strip access from an unverified account (${user.id}) on /reset-password; email left unverified: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      throw new APIError("INTERNAL_SERVER_ERROR", {
        message: "Your password was changed, but we couldn't finish securing your account. Please request a new reset link.",
        code: "EMAIL_PROOF_FAILED",
      });
    }
  }

  /** Puts an account back to unproven and drops the session a proof link just created. Logs what it can't undo. */
  private async undoEmailProof(userId: string, sessionToken: string): Promise<void> {
    try {
      await this.prisma.user.update({ where: { id: userId }, data: { emailVerified: false } });
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(`Could not mark account ${userId} unverified again: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      await this.prisma.session.deleteMany({ where: { token: sessionToken } });
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error(`Could not delete the new session of account ${userId}: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.sessionCache.deleteUser(userId);
  }

  /**
   * Whether a brand-new account may be created for this email address.
   *
   * `ALLOW_SIGNUPS=false` has never meant "no new users" — `/accept-invite`
   * creates accounts by posting straight to `/api/auth/sign-up/email`, and an
   * operator who closes public signup still needs invited clients to get in.
   * What it means is no *unsolicited* users, so the test is whether someone
   * already asked this address to join.
   *
   * Enforced in the `user.create` database hook rather than at any one
   * endpoint, because the auth proxy is `@All("*path") @Public()` and exposes
   * every Better Auth route, social providers included. Gating a single
   * controller would leave the rest open.
   *
   * Fails closed: if the invitation lookup errors we refuse rather than let an
   * outage turn a locked-down deploy into an open one.
   */
  async maySignUp(email: string): Promise<boolean> {
    // Refused unconditionally, before ALLOW_SIGNUPS is even consulted. Demo
    // entry signs visitors in to a @demo.invalid address with no password, and
    // DemoGuard fences only the workspace whose slug is the configured one, so
    // an account pre-registered on that address would collect every demo
    // visitor into a workspace nothing fences and no reset restores. The seed
    // writes its users through Prisma, not Better Auth, so it is unaffected.
    if (isDemoDomainAddress(email)) return false;

    if (this.config.get("ALLOW_SIGNUPS") !== "false") return true;

    try {
      const invitation = await this.prisma.invitation.findFirst({
        where: {
          email: { equals: email, mode: "insensitive" },
          status: "pending",
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      return invitation !== null;
    } catch (err) {
      this.logger.warn({ err }, "Invitation lookup failed; refusing signup");
      return false;
    }
  }

  /** Plan gate for invites. Clients count against the clients limit, staff against team members. */
  async assertInviteWithinPlan(organizationId: string, role: string, reserved = 0): Promise<void> {
    try {
      await this.billingService.assertPlanLimit(organizationId, role === "member" ? "clients" : "members", reserved);
    } catch (err) {
      if (err instanceof ForbiddenException) {
        throw new APIError("FORBIDDEN", { message: err.message });
      }
      throw err;
    }
  }

  /**
   * Who is allowed to create an organization.
   *
   * `ALLOW_SIGNUPS=false` locks the deploy down entirely. Otherwise the rule
   * is about role, not mere membership: portal clients are invited with
   * `role: "member"` and so hold a `Member` row just like staff do — the
   * dashboard layout relies on exactly that to send them to /portal. So the
   * question is whether the user runs an organization anywhere.
   *
   * - owner or admin somewhere — allowed; this is the multi-org agency case
   * - a brand-new signup (no rows at all) — allowed, because signup creates
   *   the first org through this same endpoint (see
   *   `OnboardingController.signup`), so denying it would break signup
   * - anyone else — a portal client (`role: "member"` and/or a
   *   `ProjectClient` row) — denied; the auth proxy exposes
   *   `organization/create` to every logged-in user, and a client of an
   *   agency has no business creating organizations on its deploy
   */
  /** A provider token Better Auth stored encrypted (encryptOAuthTokens), in plain text. */
  async decryptProviderToken(token: string): Promise<string> {
    return decryptOAuthToken(token, await this.auth.$context);
  }

  async mayCreateOrganization(userId: string): Promise<boolean> {
    if (this.config.get("ALLOW_SIGNUPS") === "false") return false;

    const memberships = await this.prisma.member.findMany({
      where: { userId },
      select: { role: true },
    });
    if (memberships.some((m) => isPrivilegedRole(m.role))) {
      return true;
    }
    // Only client-role memberships: this is a portal client.
    if (memberships.length > 0) return false;

    const clientOf = await this.prisma.projectClient.count({
      where: { userId },
    });
    return clientOf === 0;
  }

  /**
   * The org a fresh session should start in. Prefer somewhere the user runs
   * things (owner/admin, most recent first) over somewhere they are merely a
   * client, so an agency owner who is also a client elsewhere lands on their
   * dashboard rather than another agency's portal.
   */
  async getPreferredActiveOrgForUserId(
    userId: string,
  ): Promise<string | undefined> {
    try {
      const staff = await this.prisma.member.findFirst({
        where: { userId, role: { in: ["owner", "admin"] } },
        orderBy: { createdAt: "desc" },
        select: { organizationId: true },
      });
      if (staff) return staff.organizationId;

      const any = await this.prisma.member.findFirst({
        where: { userId },
        orderBy: { createdAt: "desc" },
        select: { organizationId: true },
      });
      return any?.organizationId;
    } catch (err) {
      this.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "Failed to resolve preferred active org for user",
      );
      return undefined;
    }
  }

  /** A still-usable invitation, or null when it is unknown, expired or already answered. */
  async describeInvitation(id: string): Promise<InvitationSummary | null> {
    const invitation = await this.findOpenInvitation(id);
    if (!invitation) return null;
    return {
      email: invitation.email,
      organizationName: invitation.organization.name,
      portal: isPortalInviteRole(invitation.role),
    };
  }

  private async findOpenInvitation(id: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { id },
      include: { organization: { select: { name: true } } },
    });
    if (!invitation || invitation.status !== "pending" || invitation.expiresAt <= new Date()) {
      return null;
    }
    return invitation;
  }

  /**
   * One click on a portal invite signs the invitee in, then returns to
   * /accept-invite, which joins the workspace. With the token from the invite
   * email (see inviteEmailToken) that happens right away. Without it, a
   * short-lived sign-in link is emailed instead and never handed back: whoever
   * holds only the invite link (the inviting admin included) must not be able
   * to sign in as the invitee, create their account, and keep it after the real
   * person joins. An account with a confirmed email always gets the emailed
   * link: it may open other workspaces, too much for a two-week-old email.
   */
  async startInviteSignIn(id: string, token?: unknown): Promise<InviteSignInResult> {
    const invitation = await this.findOpenInvitation(id);
    if (!invitation) throw new NotFoundException("This invitation has expired or was already used");
    if (!isPortalInviteRole(invitation.role)) throw new BadRequestException("Team invitations are accepted with a password");
    const account: { emailVerified: boolean } | null = await this.findAccount(invitation.email);
    const inboxProven: boolean =
      isInviteEmailToken(token, this.config.getOrThrow("BETTER_AUTH_SECRET"), id) && !account?.emailVerified;
    // Otherwise the page would say "check your email" for an email that never leaves.
    if (!inboxProven && !(await this.mail.authEmailChannel())) {
      throw new ServiceUnavailableException("Email isn't set up on this server — use a password instead");
    }

    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    const acceptUrl = `${webUrl}/accept-invite?id=${id}`;
    // The name is only used when verifying the link creates the account.
    const name: string | undefined = account
      ? undefined
      : await this.inviteeName(invitation.organizationId, invitation.email);
    const body = { email: invitation.email, name, callbackURL: acceptUrl, errorCallbackURL: acceptUrl };

    const signInMagicLink = (this.auth.api as unknown as { signInMagicLink: SignInMagicLink }).signInMagicLink;
    const capture: MagicLinkCapture = { url: null };
    await this.magicLinkCapture.run(capture, () => signInMagicLink({ body, headers: new Headers() }));
    if (!capture.url) throw new InternalServerErrorException("Sign-in link was not captured");
    if (inboxProven) return { verifyQuery: new URL(capture.url).search };
    await this.emailMagicLink(invitation.email, capture.url);
    return { emailed: true };
  }

  /**
   * Signs a visitor in to the public demo workspace with no account and no
   * email. Deliberately skips the invitation and `hasAccount` rules that
   * startInviteSignIn applies, so it is fenced instead by what it cannot do:
   * the caller picks a `kind`, never an address; the address comes from
   * configuration and must sit on the @demo.invalid domain; and the whole
   * method is unreachable unless DEMO_MODE is on. 404, not 403, so an install
   * without demo mode does not advertise that this exists.
   *
   * No mail is sent — the capture hands the link back to this request — so the
   * per-address send limiter is deliberately not consulted: it must not be able
   * to lock visitors out of the demo.
   */
  async startDemoSignIn(kind: DemoKind): Promise<{ url: string }> {
    const settings: DemoSettings = demoSettings(this.config);
    if (!settings.enabled) throw new NotFoundException("Not found");
    const email: string | null = demoAddressFor(settings, kind);
    if (!email) throw new NotFoundException("Not found");

    // Entry requires the demo workspace to exist and this address to be a
    // member of it. Holding the address is not enough, and that difference is
    // the whole point: DemoGuard fences only the organization whose slug is
    // DEMO_ORG_SLUG and returns true for every other one, so signing someone
    // in to an account outside it would hand them an unfenced workspace that
    // no reset restores — on the one page strangers are invited to visit.
    //
    // It also covers what `hasAccount` covered: the magic-link plugin signs up
    // unknown addresses on verify, so before `db:seed:demo` has run this would
    // otherwise mint a User with the demo address and no membership, leaving a
    // visitor on a dashboard DemoGuard cannot fence and every later reset
    // colliding on User.email. Fail closed — the entry page sends a 404 to
    // /demo/unavailable.
    // Narrowed rather than asserted: DemoSettings still types orgSlug as
    // nullable, and while demoSettings never returns null for it once enabled,
    // a `!` here would be a claim the type does not make. Fails closed if that
    // ever changes.
    const demoSlug: string | null = settings.orgSlug;
    if (demoSlug === null) throw new NotFoundException("Not found");

    const demoOrg = await this.prisma.organization.findUnique({
      where: { slug: demoSlug },
      select: { id: true },
    });
    if (!demoOrg) {
      this.logger.warn(
        `Demo sign-in refused: no workspace with slug "${demoSlug}". ` +
          "Has `bun run db:seed:demo` been run?",
      );
      throw new NotFoundException("Not found");
    }

    const membership = await this.prisma.member.findFirst({
      where: {
        organizationId: demoOrg.id,
        user: { email: { equals: email, mode: "insensitive" } },
      },
      select: { id: true },
    });
    if (!membership) {
      this.logger.warn(
        `Demo sign-in refused: ${email} is not a member of the demo workspace. ` +
          "Has `bun run db:seed:demo` been run?",
      );
      throw new NotFoundException("Not found");
    }

    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    const landing: string = kind === "owner" ? "/dashboard" : "/portal";
    const target = `${webUrl}${landing}`;
    // A distinct error target: with both the same, a failed verify looks like a
    // success to the entry page and the visitor is bounced to /login unexplained.
    const body = {
      email,
      callbackURL: target,
      errorCallbackURL: `${webUrl}/demo/unavailable`,
    };

    const signInMagicLink = (this.auth.api as unknown as { signInMagicLink: SignInMagicLink })
      .signInMagicLink;
    const capture: MagicLinkCapture = { url: null };
    await this.magicLinkCapture.run(capture, () =>
      signInMagicLink({ body, headers: new Headers() }),
    );
    if (!capture.url) throw new InternalServerErrorException("Demo sign-in link was not captured");
    return { url: capture.url };
  }

  /**
   * The magic link plugin's sender. A link minted inside a capture (invite or
   * demo sign-in) is handed back to that caller rather than sent here.
   * Otherwise it goes only to existing accounts, so "email me a sign-in link"
   * on the login page can't create one (the plugin signs up unknown addresses
   * on verify) and answers the same whether or not the address is registered.
   */
  async deliverMagicLink(email: string, url: string): Promise<void> {
    const capture: MagicLinkCapture | undefined = this.magicLinkCapture.getStore();
    if (capture) {
      capture.url = url;
      return;
    }
    if (!(await this.hasAccount(email))) {
      this.logger.log("Sign-in link requested for an address with no account; not sent");
      return;
    }
    await this.emailMagicLink(email, url);
  }

  /**
   * Emails a sign-in link. It opens a web page with a button: mail scanners
   * fetch every link they see, and fetching the verify endpoint itself would
   * spend the single-use token before the person clicks. Carries a sign-in
   * token, so it goes only through MailService.sendAuthEmail, and opens on
   * WEB_URL, never a workspace's custom domain (see onWebOrigin).
   */
  private async emailMagicLink(email: string, url: string): Promise<void> {
    if (!this.magicLinkEmails.allow(email.toLowerCase())) {
      this.logger.warn("Sign-in link not sent: too many requested for this address recently");
      return;
    }
    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    const link: string = onWebOrigin(url, { webUrl, apiUrl: publicApiUrl(this.config) });
    const confirmUrl = `${webUrl}/magic-link${new URL(link).search}`;
    const html = await render(MagicLinkEmail({ url: confirmUrl }));
    await this.mail.sendAuthEmail(email, "Sign in to Atrium", html);
  }

  /**
   * The web and API origins, plus the custom domain a request arrived on when a
   * workspace serves its portal there. Lets pages on that domain call the auth
   * API and pass callbacks on it; links in auth emails still open on WEB_URL
   * (see onWebOrigin).
   */
  async trustedOriginsFor(request?: Request): Promise<string[]> {
    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    const origins: string[] = [webUrl, publicApiUrl(this.config)];
    const host: string | null = requestHost(request);
    if (!host || origins.some((origin: string) => new URL(origin).hostname === host)) return origins;
    return (await this.customDomainOrgId(host)) ? [...origins, `https://${host}`] : origins;
  }

  /** The workspace serving its portal on this verified domain, if its plan still includes custom domains. */
  private async customDomainOrgId(host: string): Promise<string | null> {
    try {
      const org = await this.prisma.organization.findUnique({
        where: { customDomain: host, customDomainVerifiedAt: { not: null } },
        select: { id: true },
      });
      if (!org) return null;
      return (await this.billingService.hasFeature(org.id, "custom_domain")) ? org.id : null;
    } catch (err) {
      this.logger.error(`Custom domain lookup failed for ${host}`, err instanceof Error ? err.stack : String(err));
      return null;
    }
  }

  /** Whether "Email me a sign-in link" can work: the install has a trusted auth-email channel. */
  async signInLinksAvailable(): Promise<boolean> {
    try {
      return (await this.mail.authEmailChannel()) !== null;
    } catch (err) {
      this.logger.error(`Could not check the auth email channel: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * A first password for someone who joined by link. Better Auth refuses if one
   * is already set. A password is a new way in that outlives the session, so it
   * needs a session signed in within SET_PASSWORD_FRESH_MS (a stolen or
   * left-open one is not enough), and the user is emailed about it.
   */
  async setPassword(requestHeaders: Record<string, string | string[] | undefined>, newPassword: string): Promise<void> {
    const headers = new Headers();
    for (const [key, value] of Object.entries(requestHeaders)) {
      if (value) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
    }
    const current: { user: { id: string }; session: { createdAt: Date | string } } | null =
      await this.auth.api.getSession({ headers });
    if (!current) throw new UnauthorizedException();
    if (Date.now() - new Date(current.session.createdAt).getTime() > SET_PASSWORD_FRESH_MS) {
      throw new ForbiddenException("For your security, sign in again, then set your password within 10 minutes.");
    }
    try {
      await this.auth.api.setPassword({ body: { newPassword }, headers });
    } catch (err) {
      if (err instanceof APIError) throw new BadRequestException(err.message);
      throw err;
    }
    await this.sendAlert(current.user.id, { kind: "password_set" });
  }

  private async hasAccount(email: string): Promise<boolean> {
    return (await this.findAccount(email)) !== null;
  }

  private findAccount(email: string): Promise<{ emailVerified: boolean } | null> {
    return this.prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { emailVerified: true },
    });
  }

  /** The contact's name when the agency gave one; otherwise the part of the email before the @. */
  private async inviteeName(organizationId: string, email: string): Promise<string> {
    const contact = await this.prisma.contact.findFirst({
      where: { organizationId, email: email.toLowerCase() },
      select: { name: true },
    });
    const name: string = contact?.name.trim() ?? "";
    return name && name.toLowerCase() !== email.toLowerCase() ? name : email.split("@")[0];
  }

  /** A reset link asked for by an admin of `issuingOrgId`, emailed to the person when email works. */
  async generateResetLink(
    email: string,
    issuingOrgId: string,
  ): Promise<{ url: string; emailSent: boolean }> {
    const webUrl = this.config.get("WEB_URL", "http://localhost:3000");
    const ctx: AdminResetContext = {
      issuingOrgId,
      capturedUrl: null,
      emailSent: false,
    };
    await this.adminResetStorage.run(ctx, async () => {
      await this.auth.api.requestPasswordReset({
        body: {
          email,
          redirectTo: `${webUrl}/reset-password`,
        },
      });
    });
    // Only set once the admin-reset marker is recorded; without it the link could not be re-checked.
    if (!ctx.capturedUrl) {
      throw new InternalServerErrorException("Reset URL was not captured");
    }
    return {
      url: ctx.capturedUrl,
      emailSent: ctx.emailSent,
    };
  }
}
