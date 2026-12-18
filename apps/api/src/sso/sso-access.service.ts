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

/** What one SSO callback leaves to do once Better Auth's transaction is over. */
interface Aftermath {
  removeMemberIds: string[];
}

/**
 * Better Auth's `resolveUser` for the SSO plugin: applies decideSsoAccess to a
 * verified sign-in. Runs inside the plugin's transaction, so writes go through
 * `context.database`; a refusal rolls them all back. Removing a member who left
 * the admin group must survive that rollback, so it is queued and applied by
 * `around` after the request.
 */
export class SsoAccessResolver {
  private readonly logger = new Logger(SsoAccessResolver.name);
  private readonly aftermath = new AsyncLocalStorage<Aftermath>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: Billing,
    private readonly sessionCache: Pick<SessionCache, "deleteUser">,
  ) {}

  /** Runs one auth request, then applies what its SSO callback queued. */
  async around<T>(fn: () => Promise<T>): Promise<T> {
    const store: Aftermath = { removeMemberIds: [] };
    const result: T = await this.aftermath.run(store, fn);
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

  private async resolveOrThrow(
    input: SSOUserResolutionInput,
    context: SSOUserResolutionContext,
  ): Promise<SSOUserResolution> {
    const organizationId: string | null = workspaceIdFromProviderId(input.providerId);
    if (!organizationId) return reject("SSO_NOT_STAFF");
    const email: string = input.providerUser.email.trim().toLowerCase();

    const [provider, settings, planAllowsSso, user] = await Promise.all([
      this.prisma.ssoProvider.findUnique({
        where: { providerId: input.providerId },
        select: { domain: true, domainVerified: true, organizationId: true },
      }),
      this.prisma.systemSettings.findUnique({
        where: { organizationId },
        select: { ssoAdminGroup: true, ssoGroupClaim: true },
      }),
      this.billing.hasFeature(organizationId, "sso"),
      this.prisma.user.findUnique({ where: { email }, select: { id: true } }),
    ]);
    if (!provider || provider.organizationId !== organizationId) return reject("SSO_NOT_STAFF");
    const membership = user
      ? await this.prisma.member.findFirst({
          where: { organizationId, userId: user.id },
          select: { id: true, role: true, ssoProvisioned: true },
        })
      : null;

    const groupRule: SsoGroupRule | null = settings?.ssoAdminGroup
      ? { group: settings.ssoAdminGroup, claim: settings.ssoGroupClaim }
      : null;
    const claims: Record<string, unknown> =
      input.protocol === "oidc" ? { ...input.verifiedIdTokenClaims, ...input.providerClaims } : {};

    const decision: SsoAccessDecision = decideSsoAccess({
      email,
      provider,
      planAllowsSso,
      claims,
      groupRule,
      user,
      membership,
    });

    switch (decision.kind) {
      case "link":
        return { action: "link", userId: decision.userId, profile: "preserve" };
      case "reject":
        if (decision.removeMembershipId) this.aftermath.getStore()?.removeMemberIds.push(decision.removeMembershipId);
        return reject(decision.code);
      case "add-admin":
      case "create-admin": {
        if (!(await this.withinSeatLimit(organizationId))) return reject("SSO_SEAT_LIMIT");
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
