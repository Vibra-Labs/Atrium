import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";
import { DocumentsService, type PendingApproval } from "./documents.service";
import { DocumentAuditService } from "./document-audit.service";
import { FilesService, DOCUMENT_ALLOWED_MIMES, MAX_UPLOAD_BYTES, type TempUploadedFile } from "../files/files.service";
import type { UploadedFile as UploadedFileType } from "../files/files.service";
import { TempFileInterceptor } from "../files/temp-file.interceptor";
import {
  CreateDocumentDto,
  CreateDeliverableLinkDto,
  SendDocumentDto,
  RespondDocumentDto,
  SetSignatureFieldsDto,
  SignDocumentDto,
  VoidDocumentDto,
  UploadVersionDto,
  LinkVersionDto,
} from "./documents.dto";
import { Throttle } from "@nestjs/throttler";
import {
  AuthGuard,
  RolesGuard,
  Roles,
  CurrentUser,
  CurrentOrg,
  CurrentMember,
  isPrivilegedRole,
  PaginationQueryDto,
  PlanLimit,
  RequiresFeature,
  contentDisposition,
  setUserContentHeaders,
  Public,
} from "../common";
import { loginIpOf } from "../auth/client-ip";

@Controller("documents")
@UseGuards(AuthGuard, RolesGuard)
export class DocumentsController {
  constructor(
    private documentsService: DocumentsService,
    private filesService: FilesService,
    private auditService: DocumentAuditService,
  ) {}

  @Post()
  @Roles("owner", "admin")
  @PlanLimit("storage")
  @UseInterceptors(TempFileInterceptor("file", MAX_UPLOAD_BYTES))
  async create(
    @UploadedFile() file: TempUploadedFile,
    @Body() dto: CreateDocumentDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    if (!file) throw new BadRequestException("No file provided");
    if (!DOCUMENT_ALLOWED_MIMES.has(file.mimetype)) {
      throw new BadRequestException(
        "Only PDF, Word, OpenDocument, and image files are allowed for documents",
      );
    }
    if (dto.type !== "deliverable" && dto.requiresSignature && file.mimetype !== "application/pdf") {
      throw new BadRequestException("Signature collection is only supported for PDF files");
    }

    // Upload the file first using the files service
    const fileRecord = await this.filesService.upload(
      file,
      dto.projectId,
      orgId,
      userId,
    );

    const created = await this.documentsService.create(dto, fileRecord.id, orgId, userId);
    if (dto.sendNow) return this.documentsService.send(created.id, orgId, userId);
    return created;
  }

  @Post("link")
  @Roles("owner", "admin")
  async createLink(
    @Body() dto: CreateDeliverableLinkDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    const file = await this.filesService.createLink(dto.projectId, orgId, userId, { url: dto.url, title: dto.title });
    const created = await this.documentsService.create(
      { projectId: dto.projectId, type: "deliverable", title: dto.title, note: dto.note, reminderEnabled: dto.reminderEnabled },
      file.id, orgId, userId,
    );
    if (dto.sendNow) return this.documentsService.send(created.id, orgId, userId);
    return created;
  }

  @Post(":id/send")
  @Roles("owner", "admin")
  send(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
    @Body() dto: SendDocumentDto,
  ) {
    return this.documentsService.send(id, orgId, userId, dto.expiresInDays);
  }

  @Post(":id/void")
  @Roles("owner", "admin")
  voidDocument(
    @Param("id") id: string,
    @Body() dto: VoidDocumentDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    return this.documentsService.voidDocument(id, orgId, userId, dto.reason);
  }

  @Post(":id/track-view")
  trackView(
    @Param("id") id: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentMember("role") role: string,
    @Req() req: Request,
  ) {
    return this.documentsService.trackView(
      id,
      userId,
      orgId,
      role,
      req.ip,
      req.headers["user-agent"],
    );
  }

  @Get("approvals/pending")
  @Roles("owner", "admin")
  findPendingApprovals(
    @CurrentOrg("id") orgId: string,
    @Query("projectId") projectId?: string,
  ): Promise<PendingApproval[]> {
    return this.documentsService.findPendingApprovals(orgId, projectId);
  }

  @Get(":id/audit-trail")
  @Roles("owner", "admin")
  async getAuditTrail(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
    @Query() pagination: PaginationQueryDto,
  ) {
    // Lightweight org ownership check
    await this.documentsService.assertDocumentAccess(id, orgId);
    return this.auditService.getAuditTrail(id, pagination.page, pagination.limit);
  }

  @Get("project/:projectId")
  @Roles("owner", "admin")
  findByProject(
    @Param("projectId") projectId: string,
    @CurrentOrg("id") orgId: string,
    @Query() pagination: PaginationQueryDto,
  ) {
    return this.documentsService.findByProject(
      projectId,
      orgId,
      pagination.page,
      pagination.limit,
    );
  }

  @Get("mine/:projectId")
  findByProjectForClient(
    @Param("projectId") projectId: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @Query() pagination: PaginationQueryDto,
    @CurrentMember("role") role?: string,
  ) {
    const isPrivileged = isPrivilegedRole(role);
    return this.documentsService.findByProjectForClient(
      projectId,
      userId,
      orgId,
      pagination.page,
      pagination.limit,
      isPrivileged,
    );
  }

  @Get(":id/view")
  async viewDocument(
    @Param("id") id: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentMember("role") role: string,
    @Res() res: Response,
  ) {
    const result = await this.documentsService.getViewStream(id, userId, orgId, role);
    if (result.kind === "link") {
      res.json({ url: result.url });
      return;
    }
    setUserContentHeaders(res, result.contentType, result.filename, true);
    result.body.pipe(res);
  }

  @Get(":id/signing-info")
  getSigningInfo(
    @Param("id") id: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentMember("role") role: string,
  ) {
    return this.documentsService.getSigningInfo(id, userId, orgId, role);
  }

  @Get(":id/certificate")
  async getCertificate(
    @Param("id") id: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentMember("role") role: string,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.documentsService.generateCertificate(id, userId, orgId, role);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", contentDisposition(filename, "attachment"));
    res.end(buffer);
  }

  @Get(":id")
  @Roles("owner", "admin")
  findOne(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.findOne(id, orgId);
  }

  @Get(":id/signers")
  @Roles("owner", "admin")
  @RequiresFeature("e_signatures")
  listAssignableSigners(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.listAssignableSigners(id, orgId);
  }

  @Put(":id/signature-fields")
  @Roles("owner", "admin")
  @RequiresFeature("e_signatures")
  setSignatureFields(
    @Param("id") id: string,
    @Body() dto: SetSignatureFieldsDto,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.setSignatureFields(id, orgId, dto.fields);
  }

  @Post(":id/link-version")
  @Roles("owner", "admin")
  linkVersion(
    @Param("id") id: string,
    @Body() dto: LinkVersionDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    return this.documentsService.linkVersion(id, orgId, userId, dto.url, dto.note);
  }

  @Post(":id/upload-version")
  @Roles("owner", "admin")
  @PlanLimit("storage")
  @UseInterceptors(TempFileInterceptor("file", MAX_UPLOAD_BYTES))
  async uploadVersion(
    @Param("id") id: string,
    @UploadedFile() file: TempUploadedFile,
    @Body() dto: UploadVersionDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    if (!file) throw new BadRequestException("No file provided");
    if (!DOCUMENT_ALLOWED_MIMES.has(file.mimetype)) {
      throw new BadRequestException("Only PDF, Word, OpenDocument, and image files are allowed");
    }
    return this.documentsService.uploadVersion(id, orgId, userId, file, dto.note);
  }

  @Get(":id/versions")
  @Roles("owner", "admin")
  getVersions(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.getVersions(id, orgId);
  }

  @Post(":id/restore-version/:versionId")
  @Roles("owner", "admin")
  restoreVersion(
    @Param("id") id: string,
    @Param("versionId") versionId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    return this.documentsService.restoreVersion(id, versionId, orgId, userId);
  }

  @Post(":id/sign")
  @UseInterceptors(FileInterceptor("signature", { limits: { fileSize: 5 * 1024 * 1024 } }))
  async signDocument(
    @Param("id") id: string,
    @UploadedFile() file: UploadedFileType | undefined,
    @Body() dto: SignDocumentDto,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentMember("role") role: string,
    @Req() req: Request,
  ) {
    return this.documentsService.sign(
      id,
      userId,
      orgId,
      role,
      { method: dto.method, fieldId: dto.fieldId, timezone: dto.timezone, textValue: dto.textValue },
      file || null,
      req.ip,
      req.headers["user-agent"],
    );
  }

  @Post(":id/respond")
  respond(
    @Param("id") id: string,
    @Body() dto: RespondDocumentDto,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @Req() req: Request,
  ) {
    return this.documentsService.respond(
      id,
      userId,
      orgId,
      dto.action,
      req.ip,
      String(req.headers["user-agent"] || ""),
      dto.reason,
      dto.version,
    );
  }

  @Delete(":id")
  @Roles("owner", "admin")
  remove(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.remove(id, orgId);
  }

  // --- Public: Direct Signing Link ---
  @Get("sign-via-token/:token")
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async signViaToken(
    @Param("token") token: string,
    @CurrentUser("id") viewerUserId: string | undefined,
  ) {
    const { document, userId } = await this.documentsService.validateAccessToken(token, viewerUserId);
    // Only expose fields needed by the signing UI — no internal IDs
    return {
      documentId: document.id,
      userId,
      document: {
        id: document.id,
        title: document.title,
        type: document.type,
        status: document.status,
        requiresSignature: document.requiresSignature,
        requiresApproval: document.requiresApproval,
        signatureFields: document.signatureFields?.map((f) => ({ id: f.id })),
      },
    };
  }

  @Post("sign-via-token/:token/sign")
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @UseInterceptors(FileInterceptor("signature", { limits: { fileSize: 5 * 1024 * 1024 } }))
  async signViaTokenSubmit(
    @Param("token") token: string,
    @UploadedFile() file: UploadedFileType | undefined,
    @Body() dto: SignDocumentDto,
    @Req() req: Request,
    @CurrentUser("id") viewerUserId: string | undefined,
  ) {
    const { userId, document, signingLink, signerRole } = await this.documentsService.validateAccessToken(token, viewerUserId);
    return this.documentsService.sign(
      document.id,
      userId,
      document.organizationId,
      signerRole,
      { method: dto.method, fieldId: dto.fieldId, timezone: dto.timezone, textValue: dto.textValue },
      file || null,
      req.ip,
      req.headers["user-agent"],
      { ...signingLink, loginIp: loginIpOf(req.headers) },
    );
  }

  @Get("sign-via-token/:token/signing-info")
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async signingInfoViaToken(
    @Param("token") token: string,
    @CurrentUser("id") viewerUserId: string | undefined,
  ) {
    const { userId, document, signerRole } = await this.documentsService.validateAccessToken(token, viewerUserId);
    // Track view for token-based access
    this.documentsService.trackView(document.id, userId, document.organizationId, signerRole).catch(() => {});
    return this.documentsService.getSigningInfo(document.id, userId, document.organizationId, signerRole);
  }

  @Get("sign-via-token/:token/view")
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async viewViaToken(
    @Param("token") token: string,
    @Res() res: Response,
    @CurrentUser("id") viewerUserId: string | undefined,
  ) {
    const { userId, document } = await this.documentsService.validateAccessToken(token, viewerUserId);
    const result = await this.documentsService.getViewStream(document.id, userId, document.organizationId, "member");
    if (result.kind === "link") {
      res.json({ url: result.url });
      return;
    }
    setUserContentHeaders(res, result.contentType, result.filename, true);
    result.body.pipe(res);
  }

  @Delete(":id/access-tokens/:tokenId")
  @Roles("owner", "admin")
  revokeAccessToken(
    @Param("id") id: string,
    @Param("tokenId") tokenId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    return this.documentsService.revokeAccessToken(id, tokenId, orgId, userId);
  }

  @Get(":id/access-tokens")
  @Roles("owner", "admin")
  getAccessTokens(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.documentsService.getAccessTokens(id, orgId);
  }

  @Post(":id/generate-access-token")
  @Roles("owner", "admin")
  // Each call emails the client: cap it so a client's inbox can't be flooded.
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  generateAccessToken(
    @Param("id") id: string,
    @Body() body: { userId: string },
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") issuedById: string,
  ) {
    return this.documentsService.generateAccessToken(id, body.userId, orgId, issuedById);
  }
}
