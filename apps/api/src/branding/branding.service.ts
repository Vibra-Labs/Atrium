import { Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { UpdateBrandingDto } from "./branding.dto";
import { publicApiUrl } from "../common/helpers/public-api-url";
import { isCustomPrimaryColor } from "./custom-color";

@Injectable()
export class BrandingService {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  async findByOrg(organizationId: string) {
    const branding = await this.prisma.branding.findUnique({
      where: { organizationId },
    });
    if (!branding) {
      return {
        organizationId,
        primaryColor: null,
        logoKey: null,
        logoUrl: null,
        hideLogo: false,
      };
    }
    return branding;
  }

  async findByOrgOrNull(organizationId: string) {
    return this.prisma.branding.findUnique({
      where: { organizationId },
    });
  }

  private async buildBrandingShape(org: { id: string; name: string }, branding: Awaited<ReturnType<typeof this.findByOrg>>) {
    const apiUrl: string = publicApiUrl(this.config);
    // The key versions the URL: a replaced logo gets a new one (and long caching).
    const logoSrc: string | null = branding.logoKey
      ? `${apiUrl}/api/branding/logo/${org.id}?k=${encodeURIComponent(branding.logoKey)}`
      : branding.logoUrl ?? null;
    return { orgName: org.name, orgId: org.id, primaryColor: branding.primaryColor, logoSrc, hideLogo: branding.hideLogo };
  }

  async findBySlug(slug: string) {
    const org = await this.prisma.organization.findUnique({ where: { slug } });
    if (!org) throw new NotFoundException("Organization not found");
    const branding = await this.findByOrg(org.id);
    return this.buildBrandingShape(org, branding);
  }

  /**
   * The single workspace's branding for the whole instance. Branding is opt-in: nothing,
   * not even the name, is shown to signed-out visitors until the workspace sets some.
   * The login page needs a logo; the installed app (manifest, icon, page title) passes
   * requireLogo: false and also takes a brand color alone, if it isn't the default one
   * every workspace is created with.
   */
  async findInstanceBranding(options: { requireLogo: boolean } = { requireLogo: true }) {
    // Take 2 so we can determine "exactly one org" in a single query
    const orgs = await this.prisma.organization.findMany({ take: 2 });
    if (orgs.length !== 1) return null;

    const org = orgs[0];
    const branding = await this.findByOrg(org.id);
    const hasLogo: boolean = Boolean(branding.logoKey || branding.logoUrl);
    if (!hasLogo && (options.requireLogo || !isCustomPrimaryColor(branding.primaryColor))) return null;
    return this.buildBrandingShape(org, branding);
  }

  async findByDomain(host: string) {
    // Only a domain whose owner proved control of it (TXT record) is served.
    const org = await this.prisma.organization.findUnique({
      where: { customDomain: host, customDomainVerifiedAt: { not: null } },
    });
    if (!org) return null;
    const branding = await this.findByOrg(org.id);
    return this.buildBrandingShape(org, branding);
  }

  async update(organizationId: string, data: UpdateBrandingDto | { logoKey?: string | null; logoUrl?: string | null }) {
    return this.prisma.branding.upsert({
      where: { organizationId },
      update: data,
      create: {
        organizationId,
        ...data,
      },
    });
  }
}
