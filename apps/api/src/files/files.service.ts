import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  PayloadTooLargeException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { SettingsService } from "../settings/settings.service";
import type { StorageProvider } from "./storage/storage.interface";
import { STORAGE_PROVIDER } from "./storage/storage.interface";
import { randomUUID } from "crypto";
import { extname } from "path";
import { createReadStream } from "fs";
import { paginationArgs, paginatedResponse, sanitizeFilename, assertProjectAccess, BLOCKED_EXTENSIONS, assertVisibleToRole } from "../common";

/** A multer upload held in memory (small routes: logos, update attachments, signatures). */
export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
  mimetype: string;
  size: number;
}

/** A multer upload streamed to a temp file by `TempFileInterceptor` (large routes). */
export interface TempUploadedFile {
  originalname: string;
  /** Temp file path; deleted by the interceptor after the request. */
  path: string;
  mimetype: string;
  size: number;
}

/** Hard cap for streamed uploads; the org's own max file size is checked in `FilesService.upload`. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/** Safe MIME types for document uploads (quotes, contracts, NDAs). */
export const DOCUMENT_ALLOWED_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** Safe MIME types for invoice file uploads. */
export const INVOICE_ALLOWED_MIMES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

@Injectable()
export class FilesService {
  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private settingsService: SettingsService,
    @Inject(STORAGE_PROVIDER) private storage: StorageProvider,
  ) {}

  async upload(
    file: TempUploadedFile,
    projectId: string,
    organizationId: string,
    uploadedById: string,
    formUpload: boolean = false,
  ) {
    // Early size check: validate against org-specific limit before any processing
    const maxFileSizeMb = await this.settingsService.getEffectiveMaxFileSize(organizationId);
    const maxFileSize = maxFileSizeMb * 1024 * 1024;

    if (file.size > maxFileSize) {
      throw new PayloadTooLargeException(
        `File size (${Math.round(file.size / 1024 / 1024)}MB) exceeds the maximum allowed size of ${maxFileSizeMb}MB`,
      );
    }

    const ext = extname(file.originalname).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        `File type "${ext}" is not allowed`,
      );
    }

    // Verify project belongs to org
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId },
    });
    if (!project) throw new NotFoundException("Project not found");

    const safeName = sanitizeFilename(file.originalname);
    const storageKey = `${organizationId}/${projectId}/${randomUUID()}-${safeName}`;

    await this.storage.upload(storageKey, createReadStream(file.path), file.size, file.mimetype);

    return this.prisma.file.create({
      data: {
        filename: safeName,
        storageKey,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        projectId,
        organizationId,
        uploadedById,
        formUpload,
      },
    });
  }

  async uploadAsClient(
    file: TempUploadedFile,
    projectId: string,
    organizationId: string,
    userId: string,
    formUpload: boolean = false,
  ) {
    // Verify client is assigned to this project
    const assignment = await this.prisma.projectClient.findFirst({
      where: { projectId, userId },
    });
    if (!assignment) {
      throw new ForbiddenException("You are not assigned to this project");
    }

    // Verify project belongs to org and is not archived
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, archivedAt: null },
    });
    if (!project) throw new NotFoundException("Project not found");

    // Reuse the same upload logic
    return this.upload(file, projectId, organizationId, userId, formUpload);
  }

  async findByProject(
    projectId: string,
    organizationId: string,
    userId: string,
    role: string,
    page = 1,
    limit = 20,
  ) {
    await assertProjectAccess(this.prisma,projectId, userId, role);

    // Internal files (made before a potential contract was won) show in the Internal tab only.
    const where = { projectId, organizationId, internal: false };
    const [data, total] = await Promise.all([
      this.prisma.file.findMany({
        where,
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.file.count({ where }),
    ]);
    return paginatedResponse(data, total, page, limit);
  }

  async createLink(
    projectId: string,
    organizationId: string,
    uploadedById: string,
    params: { url: string; title: string; description?: string },
  ) {
    let parsed: URL;
    try {
      parsed = new URL(params.url);
    } catch {
      throw new BadRequestException("Invalid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new BadRequestException("Only http(s) URLs are allowed");
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId },
    });
    if (!project) throw new NotFoundException("Project not found");

    return this.prisma.file.create({
      data: {
        filename: params.title.trim(),
        type: "LINK",
        url: parsed.toString(),
        description: params.description?.trim() || null,
        projectId,
        organizationId,
        uploadedById,
      },
    });
  }

  async download(id: string, organizationId: string, userId: string, role: string) {
    const file = await this.prisma.file.findFirst({
      where: { id, organizationId },
    });
    if (!file) throw new NotFoundException("File not found");
    assertVisibleToRole(file, role);
    if (file.type === "LINK") {
      throw new BadRequestException("Cannot download a link entry");
    }
    if (!file.storageKey) {
      throw new NotFoundException("File has no storage object");
    }

    await assertProjectAccess(this.prisma, file.projectId, userId, role);

    const { body, contentType } = await this.storage.download(file.storageKey);
    // The stored row's type wins over the backend's (local storage has none); both are
    // uploader-claimed, so the controller still filters them through the allow-list.
    return { body, contentType: file.mimeType ?? contentType, filename: file.filename };
  }

  async getDownloadUrl(id: string, organizationId: string, userId: string, role: string) {
    const file = await this.prisma.file.findFirst({
      where: { id, organizationId },
    });
    if (!file) throw new NotFoundException("File not found");
    assertVisibleToRole(file, role);
    if (file.type === "LINK") {
      throw new BadRequestException("Cannot download a link entry");
    }

    await assertProjectAccess(this.prisma, file.projectId, userId, role);

    return { url: `/api/files/${id}/download` };
  }

  async update(
    id: string,
    dto: { filename?: string; description?: string; url?: string },
    organizationId: string,
    userId: string,
    role: string,
  ) {
    const file = await this.prisma.file.findFirst({
      where: { id, organizationId },
    });
    if (!file) throw new NotFoundException("File not found");

    if (dto.url !== undefined && file.type !== "LINK") {
      throw new BadRequestException("url can only be updated on link-type files");
    }

    if (dto.url !== undefined) {
      const [linkedDocuments, linkedVersions]: [number, number] = await Promise.all([
        this.prisma.document.count({ where: { fileId: id } }),
        this.prisma.documentVersion.count({ where: { fileId: id } }),
      ]);
      if (linkedDocuments > 0 || linkedVersions > 0) {
        throw new BadRequestException("This link is under client review. Upload a new version instead");
      }
    }

    await assertProjectAccess(this.prisma, file.projectId, userId, role, organizationId);

    const data: { filename?: string; description?: string; url?: string } = {};
    if (dto.filename !== undefined) data.filename = dto.filename;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.url !== undefined) {
      let parsed: URL;
      try {
        parsed = new URL(dto.url);
      } catch {
        throw new BadRequestException("Invalid URL");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new BadRequestException("Only http(s) URLs are allowed");
      }
      data.url = parsed.toString();
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException("No fields provided to update");
    }

    return this.prisma.file.update({
      where: { id },
      data,
    });
  }

  async remove(id: string, organizationId: string) {
    const file = await this.prisma.file.findFirst({
      where: { id, organizationId },
    });
    if (!file) throw new NotFoundException("File not found");

    // Block deletion if an invoice references this file
    const invoiceRef = await this.prisma.invoice.findFirst({
      where: { uploadedFileId: id },
      select: { id: true, invoiceNumber: true },
    });
    if (invoiceRef) {
      throw new BadRequestException(
        `Cannot delete: file is attached to invoice ${invoiceRef.invoiceNumber}. Delete the invoice first.`,
      );
    }

    await this.prisma.file.delete({ where: { id } });

    if (file.type === "UPLOAD" && file.storageKey) {
      try {
        await this.storage.delete(file.storageKey);
      } catch {
        // DB record already deleted — orphaned blob is acceptable;
        // a future cleanup job can sweep orphans by comparing storage keys.
      }
    }
  }
}
