import { randomUUID, hkdfSync } from "node:crypto";
import dns from "node:dns/promises";
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DiscoveryError } from "@better-auth/sso";
import type { HydratedOIDCConfig } from "@better-auth/sso";
import { PrismaService } from "../prisma/prisma.service";
import { assertHostnameIsPublic } from "../embeds/safe-fetch";
import { publicApiUrl } from "../common/helpers/public-api-url";
import { domainVerificationRecord, txtRecordsContain } from "../settings/custom-domain-verification";
import type { DomainVerificationRecord } from "../settings/custom-domain-verification";
import { providerIdForWorkspace } from "./sso-session";
import { discoverProvider } from "./sso-discovery";

/** What the owner's settings page shows. The client secret is never sent back. */
export interface SsoState {
  /** The redirect URI to register at the identity provider. Shown before setup too. */
  redirectUri: string;
  provider: {
    issuer: string;
    clientId: string;
    domain: string;
    domainVerified: boolean;
    /** The TXT record to add, while the domain is unverified. */
    verification: DomainVerificationRecord | null;
  } | null;
  requireSso: boolean;
  adminGroup: string | null;
  groupClaim: string;
}

export interface SaveProviderInput {
  issuer: string;
  clientId: string;
  /** Required when creating; left out to keep the saved one. */
  clientSecret?: string;
  domain: string;
}

/** The parts of an OIDC provider row's `oidcConfig` this service reads back. */
interface StoredOidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
}

/** The lookups the service makes outside the database; replaced in tests. */
export interface SsoNetwork {
  discover(issuer: string): Promise<HydratedOIDCConfig>;
  assertPublicHost(hostname: string): Promise<void>;
  resolveTxt(name: string): Promise<string[][]>;
}

const DOMAIN_PATTERN: RegExp = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** A DNS lookup that found no such record (as opposed to a resolver failure). */
function isDnsNotFound(err: unknown): boolean {
  const code: string | undefined = (err as { code?: string }).code;
  return code === "ENODATA" || code === "ENOTFOUND" || code === "ESERVFAIL";
}

/**
 * A workspace's single sign-on provider: one OIDC provider per workspace,
 * stored in the SSO plugin's own table so the plugin signs people in with it.
 * Owners manage it here; the plugin's own management routes are closed.
 */
@Injectable()
export class SsoService {
  private readonly logger = new Logger(SsoService.name);
  private readonly domainVerificationKey: Buffer;

  network: SsoNetwork = {
    // Pinned to the address checked to be public; endpoints must be https.
    discover: (issuer: string): Promise<HydratedOIDCConfig> => discoverProvider(issuer),
    assertPublicHost: assertHostnameIsPublic,
    resolveTxt: (name: string): Promise<string[][]> => dns.resolveTxt(name),
  };

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {
    // Same derivation as custom domains, so one _atrium-verify record proves a domain for both.
    this.domainVerificationKey = Buffer.from(
      hkdfSync(
        "sha256",
        this.config.getOrThrow<string>("BETTER_AUTH_SECRET"),
        "atrium-domain-verification",
        "hmac-sha256-key",
        32,
      ),
    );
  }

  redirectUri(organizationId: string): string {
    return `${publicApiUrl(this.config)}/api/auth/sso/callback/${providerIdForWorkspace(organizationId)}`;
  }

  async getState(organizationId: string): Promise<SsoState> {
    const [provider, settings] = await Promise.all([
      this.prisma.ssoProvider.findUnique({
        where: { organizationId },
        select: { issuer: true, oidcConfig: true, domain: true, domainVerified: true },
      }),
      this.prisma.systemSettings.findUnique({
        where: { organizationId },
        select: { requireSso: true, ssoAdminGroup: true, ssoGroupClaim: true },
      }),
    ]);
    return {
      redirectUri: this.redirectUri(organizationId),
      provider: provider
        ? {
            issuer: provider.issuer,
            clientId: parseConfig(provider.oidcConfig)?.clientId ?? "",
            domain: provider.domain,
            domainVerified: provider.domainVerified,
            verification: provider.domainVerified
              ? null
              : domainVerificationRecord(this.domainVerificationKey, organizationId, provider.domain),
          }
        : null,
      requireSso: settings?.requireSso === true,
      adminGroup: settings?.ssoAdminGroup ?? null,
      groupClaim: settings?.ssoGroupClaim ?? "groups",
    };
  }

  /** Creates or replaces the workspace's provider, after checking the issuer answers as an OIDC provider. */
  async saveProvider(organizationId: string, ownerId: string, input: SaveProviderInput): Promise<SsoState> {
    const domain: string = input.domain.trim().toLowerCase().replace(/^@/, "");
    if (!DOMAIN_PATTERN.test(domain)) throw new BadRequestException("Enter an email domain such as example.com");
    const clientId: string = input.clientId.trim();
    const clientSecret: string | undefined = input.clientSecret?.trim() || undefined;

    const existing = await this.prisma.ssoProvider.findUnique({
      where: { organizationId },
      select: { id: true, issuer: true, oidcConfig: true, domain: true, domainVerified: true },
    });
    const saved: StoredOidcConfig | null = existing ? parseConfig(existing.oidcConfig) : null;
    const secret: string | undefined = clientSecret ?? saved?.clientSecret;
    if (!secret) throw new BadRequestException("Enter the client secret from your identity provider");

    // Whoever proves the domain in DNS now gets it, so no workspace can hold another's domain hostage.
    const holder = await this.prisma.ssoProvider.findFirst({
      where: { domain, organizationId: { not: organizationId } },
      select: { id: true, providerId: true, organizationId: true },
    });
    if (holder && !(await this.dnsProves(organizationId, domain))) {
      const record: DomainVerificationRecord = domainVerificationRecord(this.domainVerificationKey, organizationId, domain);
      throw new ConflictException(
        `Another workspace uses ${domain} for single sign-on. To prove it's yours, add a TXT record ` +
          `${record.name} with the value ${record.value}, then save again.`,
      );
    }

    const hydrated: HydratedOIDCConfig = await this.discover(input.issuer.trim());
    const oidcConfig: string = JSON.stringify({
      issuer: hydrated.issuer,
      clientId,
      clientSecret: secret,
      pkce: true,
      discoveryEndpoint: hydrated.discoveryEndpoint,
      authorizationEndpoint: hydrated.authorizationEndpoint,
      tokenEndpoint: hydrated.tokenEndpoint,
      jwksEndpoint: hydrated.jwksEndpoint,
      userInfoEndpoint: hydrated.userInfoEndpoint,
      tokenEndpointAuthentication: hydrated.tokenEndpointAuthentication,
      scopes: ["openid", "email", "profile"],
    });
    const providerId: string = providerIdForWorkspace(organizationId);
    const domainChanged: boolean = existing?.domain !== domain;
    // Proven just now, while taking the domain over.
    const domainVerified: boolean = holder !== null || (!domainChanged && existing?.domainVerified === true);
    // People's provider accounts are keyed by the old provider's subject ids.
    const identityChanged: boolean =
      existing !== null && (existing.issuer !== hydrated.issuer || saved?.clientId !== clientId);

    try {
      await this.prisma.$transaction([
        ...(holder
          ? [
              this.prisma.ssoProvider.deleteMany({ where: { id: holder.id } }),
              this.prisma.account.deleteMany({ where: { providerId: holder.providerId } }),
              ...(holder.organizationId
                ? [
                    this.prisma.systemSettings.updateMany({
                      where: { organizationId: holder.organizationId },
                      data: { requireSso: false },
                    }),
                  ]
                : []),
            ]
          : []),
        this.prisma.ssoProvider.upsert({
          where: { organizationId },
          create: {
            id: randomUUID(),
            providerId,
            organizationId,
            userId: ownerId,
            issuer: hydrated.issuer,
            oidcConfig,
            domain,
            domainVerified,
          },
          update: {
            issuer: hydrated.issuer,
            oidcConfig,
            domain,
            domainVerified,
          },
        }),
        ...(identityChanged ? [this.prisma.account.deleteMany({ where: { providerId } })] : []),
        // A requirement admins can no longer meet would lock them out.
        ...(domainChanged || identityChanged
          ? [this.prisma.systemSettings.updateMany({ where: { organizationId }, data: { requireSso: false } })]
          : []),
      ]);
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") {
        throw new ConflictException("Another workspace already uses that email domain for single sign-on.");
      }
      throw err;
    }
    if (holder) {
      this.logger.warn(
        JSON.stringify({ event: "sso.domain_taken_over", organizationId, from: holder.organizationId, userId: ownerId, domain }),
      );
    }
    this.logger.log(JSON.stringify({ event: "sso.provider_saved", organizationId, userId: ownerId, domain }));
    return this.getState(organizationId);
  }

  /** Proves control of the provider's email domain by its _atrium-verify TXT record. */
  async verifyDomain(organizationId: string): Promise<SsoState & { reason?: string }> {
    const provider = await this.prisma.ssoProvider.findUnique({
      where: { organizationId },
      select: { domain: true, domainVerified: true },
    });
    if (!provider) throw new NotFoundException("Set up a single sign-on provider first");
    if (!provider.domainVerified) {
      if (!(await this.dnsProves(organizationId, provider.domain))) {
        const record: DomainVerificationRecord = domainVerificationRecord(
          this.domainVerificationKey,
          organizationId,
          provider.domain,
        );
        return {
          ...(await this.getState(organizationId)),
          reason: `No TXT record ${record.name} with value ${record.value} found. DNS may still be propagating.`,
        };
      }
      // Only mark it if the provider still has that domain.
      await this.prisma.ssoProvider.updateMany({
        where: { organizationId, domain: provider.domain },
        data: { domainVerified: true },
      });
    }
    return this.getState(organizationId);
  }

  /** Whether the workspace's _atrium-verify TXT record for `domain` is in DNS. */
  private async dnsProves(organizationId: string, domain: string): Promise<boolean> {
    const record: DomainVerificationRecord = domainVerificationRecord(this.domainVerificationKey, organizationId, domain);
    try {
      return txtRecordsContain(await this.network.resolveTxt(record.name), record.value);
    } catch (err: unknown) {
      if (!isDnsNotFound(err)) throw err;
      this.logger.log(`SSO domain record not found for ${domain}`);
      return false;
    }
  }

  async removeProvider(organizationId: string, ownerId: string): Promise<SsoState> {
    const providerId: string = providerIdForWorkspace(organizationId);
    await this.prisma.$transaction([
      this.prisma.ssoProvider.deleteMany({ where: { organizationId } }),
      this.prisma.account.deleteMany({ where: { providerId } }),
      this.prisma.systemSettings.updateMany({ where: { organizationId }, data: { requireSso: false } }),
    ]);
    this.logger.log(JSON.stringify({ event: "sso.provider_removed", organizationId, userId: ownerId }));
    return this.getState(organizationId);
  }

  /** Admins must then sign in with SSO. Owners never have to, so this cannot lock the workspace out. */
  async setRequirement(organizationId: string, ownerId: string, required: boolean): Promise<SsoState> {
    if (required) {
      const provider = await this.prisma.ssoProvider.findUnique({
        where: { organizationId },
        select: { domainVerified: true },
      });
      if (!provider?.domainVerified) {
        throw new BadRequestException("Set up single sign-on and verify your domain first.");
      }
    }
    await this.prisma.systemSettings.upsert({
      where: { organizationId },
      update: { requireSso: required },
      create: { organizationId, requireSso: required },
    });
    this.logger.log(JSON.stringify({ event: "sso.requirement_changed", organizationId, userId: ownerId, required }));
    return this.getState(organizationId);
  }

  /** People in `group` become admins on their first SSO sign-in; null turns that off. */
  async setGroupRule(organizationId: string, ownerId: string, group: string | null, claim: string): Promise<SsoState> {
    const ssoAdminGroup: string | null = group?.trim() || null;
    const ssoGroupClaim: string = claim.trim() || "groups";
    await this.prisma.systemSettings.upsert({
      where: { organizationId },
      update: { ssoAdminGroup, ssoGroupClaim },
      create: { organizationId, ssoAdminGroup, ssoGroupClaim },
    });
    this.logger.log(
      JSON.stringify({ event: "sso.group_rule_changed", organizationId, userId: ownerId, enabled: ssoAdminGroup !== null }),
    );
    return this.getState(organizationId);
  }

  /** Discovery, refusing private hosts: the owner must not be able to make the server probe its network. */
  private async discover(issuer: string): Promise<HydratedOIDCConfig> {
    let url: URL;
    try {
      url = new URL(issuer);
    } catch {
      throw new BadRequestException("Enter the issuer URL from your identity provider, starting with https://");
    }
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new BadRequestException("The issuer URL must start with https://");
    }
    await this.assertPublic(url.hostname, "issuer");
    let hydrated: HydratedOIDCConfig;
    try {
      hydrated = await this.network.discover(url.toString().replace(/\/$/, ""));
    } catch (err) {
      if (err instanceof DiscoveryError) {
        this.logger.warn(`SSO discovery failed for ${url.origin}: ${err.message}`);
        throw new BadRequestException(`Could not read the provider's OpenID configuration: ${err.message}`);
      }
      throw err;
    }
    for (const endpoint of [hydrated.tokenEndpoint, hydrated.jwksEndpoint, hydrated.userInfoEndpoint]) {
      if (endpoint) await this.assertPublic(new URL(endpoint).hostname, "provider");
    }
    return hydrated;
  }

  private async assertPublic(hostname: string, what: string): Promise<void> {
    try {
      await this.network.assertPublicHost(hostname.replace(/^\[|\]$/g, ""));
    } catch (err) {
      this.logger.warn(`Refused SSO ${what} host ${hostname}: ${err instanceof Error ? err.message : String(err)}`);
      throw new BadRequestException(
        `The ${what} address must be reachable on the public internet (${hostname} is not).`,
      );
    }
  }
}

function parseConfig(raw: string | null): StoredOidcConfig | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredOidcConfig;
  } catch (err) {
    Logger.warn(`Unreadable SSO provider config: ${err instanceof Error ? err.message : String(err)}`, SsoService.name);
    return null;
  }
}
