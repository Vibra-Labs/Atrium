import { describe, expect, it, mock, beforeEach } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import { BrandingService } from "./branding.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import { DEFAULT_BRANDING } from "@atrium/shared";

const mockPrisma = {
  branding: {
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
    upsert: mock((args: { create: Record<string, unknown>; update: Record<string, unknown> }): Promise<unknown> => Promise.resolve({ id: "b1", ...args.create, ...args.update }),
    ),
  },
  organization: {
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
    findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
    findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
  },
};

const mockConfig = {
  get: mock((_key: string, fallback?: string) => fallback ?? "http://localhost:3001"),
} as unknown as ConfigService;

describe("BrandingService", () => {
  let service: BrandingService;

  beforeEach(() => {
    service = new BrandingService(mockPrisma as unknown as PrismaService, mockConfig);
  });

  it("findByOrg returns defaults when not found", async () => {
    mockPrisma.branding.findUnique.mockReturnValue(Promise.resolve(null));

    const result = await service.findByOrg("org-1");
    expect(result).toEqual({
      organizationId: "org-1",
      primaryColor: null,
      logoKey: null,
      logoUrl: null,
      hideLogo: false,
    });
  });

  it("findByOrg returns branding", async () => {
    const branding = {
      id: "b1",
      organizationId: "org-1",
      primaryColor: "#006b68",
    };
    mockPrisma.branding.findUnique.mockReturnValue(
      Promise.resolve(branding),
    );

    const result = await service.findByOrg("org-1");
    expect<unknown>(result).toEqual(branding);
  });

  it("update upserts branding", async () => {
    await service.update("org-1", { primaryColor: "#000000" });

    expect(mockPrisma.branding.upsert).toHaveBeenCalled();
  });

  describe("findBySlug", () => {
    it("throws NotFoundException for unknown slug", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(Promise.resolve(null));
      await expect(service.findBySlug("nonexistent")).rejects.toBeInstanceOf(NotFoundException);
    });

    it("returns branding with logoSrc from logoKey", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(
        Promise.resolve({ id: "org-1", name: "Acme Corp", slug: "acme" }),
      );
      mockPrisma.branding.findUnique.mockReturnValue(
        Promise.resolve({
          organizationId: "org-1",
          primaryColor: "#ff0000",
          logoKey: "branding/org-1/logo.png",
          logoUrl: null,
          hideLogo: false,
        }),
      );

      const result = await service.findBySlug("acme");
      expect(result.orgName).toBe("Acme Corp");
      // The key versions the URL, so a replaced logo is a new URL everywhere it's used.
      expect(result.logoSrc).toEndWith("/api/branding/logo/org-1?k=branding%2Forg-1%2Flogo.png");
      expect(result.primaryColor).toBe("#ff0000");
    });

    it("returns null logoSrc when no logo configured", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(
        Promise.resolve({ id: "org-2", name: "No Logo Corp", slug: "nologocorp" }),
      );
      mockPrisma.branding.findUnique.mockReturnValue(Promise.resolve(null));

      const result = await service.findBySlug("nologocorp");
      expect(result.logoSrc).toBeNull();
    });
  });

  describe("findByDomain", () => {
    it("returns null when domain not registered", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(Promise.resolve(null));
      const result = await service.findByDomain("unknown.example.com");
      expect(result).toBeNull();
    });

    it("returns branding for a registered custom domain", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(
        Promise.resolve({ id: "org-1", name: "Acme Corp" }),
      );
      mockPrisma.branding.findUnique.mockReturnValue(
        Promise.resolve({
          organizationId: "org-1",
          primaryColor: "#ff0000",
          logoKey: "branding/org-1/logo.png",
          logoUrl: null,
          hideLogo: false,
        }),
      );

      const result = await service.findByDomain("portal.acme.com");
      expect(result).not.toBeNull();
      expect(result!.orgName).toBe("Acme Corp");
      expect(result!.logoSrc).toContain("/api/branding/logo/org-1");
    });

    it("only serves a domain whose ownership was verified", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(Promise.resolve(null));
      await service.findByDomain("portal.acme.com");
      expect(mockPrisma.organization.findUnique).toHaveBeenCalledWith({
        where: { customDomain: "portal.acme.com", customDomainVerifiedAt: { not: null } },
      });
    });

    it("returns null logoSrc when org has no logo", async () => {
      mockPrisma.organization.findUnique.mockReturnValue(
        Promise.resolve({ id: "org-2", name: "No Logo" }),
      );
      mockPrisma.branding.findUnique.mockReturnValue(Promise.resolve(null));

      const result = await service.findByDomain("portal.nologocorp.com");
      expect(result!.logoSrc).toBeNull();
    });
  });

  describe("findInstanceBranding", () => {
    it("returns null when multiple orgs exist (hosted)", async () => {
      mockPrisma.organization.findMany.mockReturnValue(
        Promise.resolve([{ id: "org-1", name: "A" }, { id: "org-2", name: "B" }]),
      );
      const result = await service.findInstanceBranding();
      expect(result).toBeNull();
    });

    it("returns null when single org has no logo, so the login page stays unbranded", async () => {
      mockPrisma.organization.findMany.mockReturnValue(
        Promise.resolve([{ id: "org-1", name: "Solo Corp" }]),
      );
      mockPrisma.branding.findUnique.mockReturnValue(Promise.resolve(null));

      expect(await service.findInstanceBranding()).toBeNull();
    });

    it("returns the name and color for the installed app when single org has no logo", async () => {
      mockPrisma.organization.findMany.mockReturnValue(
        Promise.resolve([{ id: "org-1", name: "Solo Corp" }]),
      );
      mockPrisma.branding.findUnique.mockReturnValue(
        Promise.resolve({
          organizationId: "org-1",
          primaryColor: "#ff5500",
          logoKey: null,
          logoUrl: null,
          hideLogo: false,
        }),
      );

      const result = await service.findInstanceBranding({ requireLogo: false });
      expect(result).not.toBeNull();
      expect(result!.orgName).toBe("Solo Corp");
      expect(result!.primaryColor).toBe("#ff5500");
      expect(result!.logoSrc).toBeNull();
    });

    it("returns nothing for the installed app when single org never set branding, so its name stays private", async () => {
      mockPrisma.organization.findMany.mockReturnValue(
        Promise.resolve([{ id: "org-1", name: "Solo Corp" }]),
      );
      mockPrisma.branding.findUnique.mockReturnValue(Promise.resolve(null));

      expect(await service.findInstanceBranding({ requireLogo: false })).toBeNull();
    });

    // Every workspace is created with a branding row holding the default color, so a row
    // with only a default color is still "never set branding".
    for (const defaultColor of [DEFAULT_BRANDING.primaryColor, "#2563EB"]) {
      it(`returns nothing for the installed app when the only color is the default ${defaultColor}`, async () => {
        mockPrisma.organization.findMany.mockReturnValue(
          Promise.resolve([{ id: "org-1", name: "Solo Corp" }]),
        );
        mockPrisma.branding.findUnique.mockReturnValue(
          Promise.resolve({
            organizationId: "org-1",
            primaryColor: defaultColor,
            logoKey: null,
            logoUrl: null,
            hideLogo: false,
          }),
        );

        expect(await service.findInstanceBranding({ requireLogo: false })).toBeNull();
      });
    }

    it("returns branding when single org has a logo", async () => {
      mockPrisma.organization.findMany.mockReturnValue(
        Promise.resolve([{ id: "org-1", name: "Solo Corp" }]),
      );
      mockPrisma.branding.findUnique.mockReturnValue(
        Promise.resolve({
          organizationId: "org-1",
          primaryColor: "#ff0000",
          logoKey: "branding/org-1/logo.png",
          logoUrl: null,
          hideLogo: false,
        }),
      );

      const result = await service.findInstanceBranding();
      expect(result).not.toBeNull();
      expect(result!.orgName).toBe("Solo Corp");
      expect(result!.logoSrc).toContain("/api/branding/logo/org-1");
    });
  });
});
