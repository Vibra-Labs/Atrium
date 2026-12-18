import { AsyncLocalStorage } from "node:async_hooks";
import { ForbiddenException, Logger } from "@nestjs/common";
import type { SSOUserResolution, SSOUserResolutionContext, SSOUserResolutionInput } from "@better-auth/sso";
import { ROLES } from "@atrium/shared";
import type { PrismaService } from "../prisma/prisma.service";
import type { BillingService } from "../billing/billing.service";
import type { SessionCache } from "../auth/session-cache";
import { decideSsoAccess } from "./sso-access";
import type { SsoAccessDecision, SsoGroupRule, SsoRejectCode } from "./sso-access";
import { workspaceIdFromProviderId } from "./sso-session";

/** Refusals beyond the access rule itself. */
export type SsoResolveRejectCode = SsoRejectCode | "SSO_SEAT_LIMIT";

type Billing = Pick<BillingService, "hasFeature" | "assertPlanLimit">;

/** What the resolver needs about the workspace, loaded before Better Auth's transaction opens. */
interface WorkspaceFacts {
  providerId: string;
  organizationId: string;
  provider: { domain: string; domainVerified: boolean; organizationId: string | null } | null;
  groupRule: SsoGroupRule | null;
  planAllowsSso: boolean;
  seatAvailable: boolean;
}

/** One auth request: what its SSO callback needs, and what it leaves to do once the transaction is over. */
interface CallbackStore {
  workspace: WorkspaceFacts | null;
  removeMemberIds: string[];
}

const CALLBACK_PATH: RegExp = /\/sso\/callback\/([^/]+)$/;

/**
 * Better Auth's `resolveUser` for the SSO plugin: applies decideSsoAccess to a
 * verified sign-in. Runs inside the plugin's transaction, so it reads the
 * person and writes through `context.database` only (a second connection
 * there could wait on a pool the transactions already hold); a refusal rolls
 * the writes back. The workspace's provider, settings, plan and seats aren't
 * Better Auth models, so `around` loads them before the transaction opens.
 * Removing a member who left the admin group must survive the rollback, so it
 * is queued and applied by `around` after the request.
 */
export class SsoAccessResolver {
  private readonly logger = new Logger(SsoAccessResolver.name);
  private readonly store = new AsyncLocalStorage<CallbackStore>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: Billing,
    private readonly sessionCache: Pick<SessionCache, "deleteUser">,
  ) {}

  /** Runs one auth request at `path`, then applies what its SSO callback queued. */
  async around<T>(fn: () => Promise<T>, path: string): Promise<T> {
    const providerId: string | undefined = CALLBACK_PATH.exec(path)?.[1];
    const store: CallbackStore = {
      workspace: providerId ? await this.loadWorkspace(decodeURIComponent(providerId)) : null,
      removeMemberIds: [],
    };
    const result: T = await this.store.run(store, fn);
    for (const memberId of store.removeMemberIds) {
      try {
        await this.removeGroupAdmin(memberId);
      } catch (err) {
        this.logger.error(`Could not remove member ${memberId} after they left the SSO admin group`, err);
      }
    }
    return result;
  }

  async resolve(input: SSOUserResolutionInput, context: SSOUserResolutionContext): Promise<SSOUserResolution> {
    try {
      return await this.resolveOrThrow(input, context);
    } catch (err) {
      // Better Auth turns a throw into a generic failure without logging why.
      this.logger.error(`SSO sign-in through ${input.providerId} failed`, err);
      throw err;
    }
  }

  private async loadWorkspace(providerId: string): Promise<WorkspaceFacts | null> {
    const organizationId: string | null = workspaceIdFromProviderId(providerId);
    if (!organizationId) return null;
    try {
      const [provider, settings, planAllowsSso, seatAvailable] = await Promise.all([
        this.prisma.ssoProvider.findUnique({
          where: { providerId },
          select: { domain: true, domainVerified: true, organizationId: true },
        }),
        this.prisma.systemSettings.findUnique({
          where: { organizationId },
          select: { ssoAdminGroup: true, ssoGroupClaim: true },
        }),
        this.billing.hasFeature(organizationId, "sso"),
        this.withinSeatLimit(organizationId),
      ]);
      const groupRule: SsoGroupRule | null = settings?.ssoAdminGroup
        ? { group: settings.ssoAdminGroup, claim: settings.ssoGroupClaim }
        : null;
      return { providerId, organizationId, provider, groupRule, planAllowsSso, seatAvailable };
    } catch (err) {
      // The resolver then fails the sign-in rather than guess.
      this.logger.error(`Could not load workspace ${organizationId} for an SSO sign-in`, err);
      return null;
    }
  }

  private async resolveOrThrow(
    input: SSOUserResolutionInput,
    context: SSOUserResolutionContext,
  ): Promise<SSOUserResolution> {
    if (!workspaceIdFromProviderId(input.providerId)) return reject("SSO_NOT_STAFF");
    const workspace: WorkspaceFacts | null | undefined = this.store.getStore()?.workspace;
    if (!workspace || workspace.providerId !== input.providerId) {
      throw new Error(`The workspace for ${input.providerId} was not loaded before its SSO callback`);
    }
    const { organizationId, provider } = workspace;
    if (!provider || provider.organizationId !== organizationId) return reject("SSO_NOT_STAFF");
    const email: string = input.providerUser.email.trim().toLowerCase();

    const user: { id: string; emailVerified: boolean } | null = await context.database.findOne({
      model: "user",
      where: [{ field: "email", value: email }],
    });
    const [membership, account] = user
      ? await Promise.all([
          context.database.findOne<{ id: string; role: string; ssoProvisioned?: boolean | null }>({
            model: "member",
            where: [
              { field: "organizationId", value: organizationId },
              { field: "userId", value: user.id },
            ],
          }),
          context.database.findOne<{ accountId: string }>({
            model: "account",
            where: [
              { field: "userId", value: user.id },
              { field: "providerId", value: input.providerId },
            ],
          }),
        ])
      : [null, null];

    const claims: Record<string, unknown> =
      input.protocol === "oidc" ? { ...input.verifiedIdTokenClaims, ...input.providerClaims } : {};

    const decision: SsoAccessDecision = decideSsoAccess({
      email,
      provider: { domain: provider.domain, domainVerified: provider.domainVerified },
      planAllowsSso: workspace.planAllowsSso,
      claims,
      groupRule: workspace.groupRule,
      user: user ? { id: user.id, emailVerified: user.emailVerified === true } : null,
      membership: membership
        ? { id: membership.id, role: membership.role, ssoProvisioned: membership.ssoProvisioned === true }
        : null,
      subject: input.accountKey.accountId,
      linkedSubject: account?.accountId ?? null,
    });

    switch (decision.kind) {
      case "link":
        return { action: "link", userId: decision.userId, profile: "preserve" };
      case "reject":
        if (decision.removeMembershipId) this.store.getStore()?.removeMemberIds.push(decision.removeMembershipId);
        return reject(decision.code);
      case "add-admin":
      case "create-admin": {
        if (!workspace.seatAvailable) return reject("SSO_SEAT_LIMIT");
        const userId: string =
          decision.kind === "add-admin"
            ? decision.userId
            : await this.createUser(context, email, input.providerUser.name);
        await context.database.create({
          model: "member",
          data: {
            organizationId,
            userId,
            role: ROLES.ADMIN,
            createdAt: new Date(),
            ssoProvisioned: true,
          },
        });
        this.logger.log(`Added ${userId} to workspace ${organizationId} as an admin through the SSO group rule`);
        return { action: "link", userId, profile: "preserve" };
      }
    }
  }

  private async withinSeatLimit(organizationId: string): Promise<boolean> {
    try {
      await this.billing.assertPlanLimit(organizationId, "members");
      return true;
    } catch (err) {
      if (err instanceof ForbiddenException) return false;
      throw err;
    }
  }

  /** The domain is verified and the provider vouched for the address, so it counts as confirmed. */
  private async createUser(context: SSOUserResolutionContext, email: string, name: string): Promise<string> {
    const now: Date = new Date();
    const created: { id: string } = await context.database.create<Record<string, unknown>, { id: string }>({
      model: "user",
      data: {
        email,
        name: name.trim() || email.split("@")[0],
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    });
    return created.id;
  }

  /** Only a membership the group rule added, and still an admin one, is removed. */
  private async removeGroupAdmin(memberId: string): Promise<void> {
    const member: { userId: string; organizationId: string } | null = await this.prisma.member.findFirst({
      where: { id: memberId, ssoProvisioned: true, role: ROLES.ADMIN },
      select: { userId: true, organizationId: true },
    });
    if (!member) return;
    // API keys and MCP grants cascade from the membership.
    await this.prisma.member.deleteMany({ where: { id: memberId, ssoProvisioned: true, role: ROLES.ADMIN } });
    this.sessionCache.deleteUser(member.userId);
    this.logger.log(`Removed ${member.userId} from workspace ${member.organizationId}: no longer in the SSO admin group`);
  }
}

function reject(code: SsoResolveRejectCode): SSOUserResolution {
  return { action: "reject", code };
}
