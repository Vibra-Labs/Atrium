import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Body,
  Res,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Inject,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import { BrandingService } from "./branding.service";
import { UpdateBrandingDto } from "./branding.dto";
import { AuthGuard, RolesGuard, Roles, CurrentOrg, Public, setUserContentHeaders } from "../common";
import type { StorageProvider } from "../files/storage/storage.interface";
import { STORAGE_PROVIDER } from "../files/storage/storage.interface";
import { randomUUID } from "crypto";
import { Readable } from "stream";
import { BillingService } from "../billing/billing.service";
import { logoCacheControl } from "../common/helpers/http-cache";

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const MAX_LOGO_SIZE = 5 * 1024 * 1024; // 5MB

@Controller("branding")
@UseGuards(AuthGuard, RolesGuard)
export class BrandingController {
  constructor(
    private brandingService: BrandingService,
    @Inject(STORAGE_PROVIDER) private storage: StorageProvider,
    private billingService: BillingService,
  ) {}

  @Get()
  async findByOrg(@CurrentOrg("id") orgId: string) {
    const [branding, whiteLabel] = await Promise.all([
      this.brandingService.findByOrg(orgId),
      this.billingService.hasFeature(orgId, "white_label"),
    ]);
    return { ...branding, poweredBy: !whiteLabel };
  }

  @Put()
  @Roles("owner", "admin")
  update(@CurrentOrg("id") orgId: string, @Body() dto: UpdateBrandingDto) {
    // Tolerated on input for one release (see the DTO); never persisted.
    const data = { ...dto };
    delete data.accentColor;
    return this.brandingService.update(orgId, data);
  }

  @Post("logo")
  @Roles("owner", "admin")
  @UseInterceptors(FileInterceptor("logo", { limits: { fileSize: MAX_LOGO_SIZE } }))
  async uploadLogo(
    @UploadedFile() file: { originalname: string; buffer: Buffer; mimetype: string; size: number },
    @CurrentOrg("id") orgId: string,
  ) {
    if (!file) throw new BadRequestException("No file provided");

    if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        "Invalid file type. Allowed: PNG, JPEG, GIF, WebP",
      );
    }

    if (file.size > MAX_LOGO_SIZE) {
      throw new BadRequestException("Logo must be under 5MB");
    }

    // Delete old logo if one exists
    const existing = await this.brandingService.findByOrgOrNull(orgId);
    if (existing?.logoKey) {
      await this.storage.delete(existing.logoKey).catch(() => {});
    }

    const MIME_TO_EXT: Record<string, string> = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/gif": ".gif",
      "image/webp": ".webp",
    };
    const ext = MIME_TO_EXT[file.mimetype] || ".png";
    const storageKey = `branding/${orgId}/logo-${randomUUID()}${ext}`;

    await this.storage.upload(storageKey, Readable.from(file.buffer), file.buffer.length, file.mimetype);

    const branding = await this.brandingService.update(orgId, {
      logoKey: storageKey,
      logoUrl: null,
    });

    return branding;
  }

  @Delete("logo")
  @Roles("owner", "admin")
  async deleteLogo(@CurrentOrg("id") orgId: string) {
    const existing = await this.brandingService.findByOrgOrNull(orgId);
    if (existing?.logoKey) {
      await this.storage.delete(existing.logoKey).catch(() => {});
    }

    return this.brandingService.update(orgId, {
      logoKey: null,
      logoUrl: null,
    });
  }

  @Public()
  @Get("public/:slug")
  async findBySlug(@Param("slug") slug: string, @Res() res: Response) {
    const data = await this.brandingService.findBySlug(slug);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(data);
  }

  @Public()
  @Get("domain")
  async findByDomain(@Query("host") host: string, @Res() res: Response) {
    if (!host) { res.status(400).send(); return; }
    const data = await this.brandingService.findByDomain(host);
    const entitled: boolean = data ? await this.billingService.hasFeature(data.orgId, "custom_domain") : false;
    if (!data || !entitled) { res.status(204).send(); return; }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json(data);
  }

  @Public()
  @Get("instance")
  async findInstanceBranding(@Query("for") purpose: string | undefined, @Res() res: Response) {
    // ?for=app: the installed app's name and color, even without a logo (but not with no branding)
    const data = await this.brandingService.findInstanceBranding({ requireLogo: purpose !== "app" });
    if (!data) { res.status(204).send(); return; }
    res.setHeader("Cache-Control", "public, max-age=60");
    res.json(data);
  }

  @Public()
  @Get("logo/:orgId")
  async serveLogo(
    @Param("orgId") orgId: string,
    @Query("k") key: string | undefined,
    @Res() res: Response,
  ) {
    const branding = await this.brandingService.findByOrgOrNull(orgId);

    if (!branding?.logoKey) {
      res.status(404).json({ message: "No logo found" });
      return;
    }

    const { body, contentType } = await this.storage.download(branding.logoKey);
    // The key's extension is set from the validated upload type.
    setUserContentHeaders(res, contentType, branding.logoKey, true);
    res.setHeader("Cache-Control", logoCacheControl(key, branding.logoKey));
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    body.pipe(res);
  }
}
