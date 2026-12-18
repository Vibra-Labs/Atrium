import {
  Injectable,
  Inject,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from "@nestjs/common";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { randomBytes, createHash } from "crypto";
import { Readable } from "stream";
import { createReadStream } from "fs";
import type { DocumentResponse } from "@atrium/database";
import { ROLES } from "@atrium/shared";
import { PrismaService } from "../prisma/prisma.service";
import {
  paginationArgs,
  paginatedResponse,
  assertProjectAccess,
  sanitizeFilename,
  isPrivilegedRole,
  SIGNED_PROJECT,
  assertVisibleToRole,
} from "../common";
import type { StorageProvider } from "../files/storage/storage.interface";
import { STORAGE_PROVIDER } from "../files/storage/storage.interface";
import type { TempUploadedFile } from "../files/files.service";
import { CreateDocumentDto, DOCUMENT_RESPONSE_ACTIONS, type DocumentResponseAction } from "./documents.dto";
import { NotificationsService } from "../notifications/notifications.service";
import { ActivityService } from "../activity/activity.service";
import { DocumentAuditService } from "./document-audit.service";
import {
  auditMetadataUserIds,
  parseAuditMetadata,
  signingLinkDetail,
  SIGNING_LINK_GENERATED,
  SIGNING_LINK_REVOKED,
  VIA_SIGNING_LINK,
} from "./signing-link-audit";
import type { SigningLinkContext } from "./signing-link-audit";
import { auditSignerRole, canSignField, signatureCaption, signerRoleLabel, type AssignableSigners } from "./signing-rules";
import { BillingService } from "../billing/billing.service";
import { planFeatureMessage } from "../common/helpers/plan-feature";

export interface PendingApproval {
  id: string;
  title: string;
  type: string;
  status: string;
  version: number;
  sentAt: Date | null;
  projectId: string;
  projectName: string;
  latestReason: string | null;
  decidedBy: string | null;
}

/** Max PDF size allowed for signing (50MB) to prevent OOM. */
const MAX_SIGNABLE_PDF_BYTES = 50 * 1024 * 1024;
const ALLOWED_SIGNATURE_MIMES = new Set(["image/png", "image/jpeg"]);

const ALLOWED_ACTIONS: Record<string, readonly DocumentResponseAction[]> = {
  quote: ["accepted", "declined"],
  contract: ["accepted", "declined"],
  proposal: ["accepted", "declined"],
  nda: ["accepted", "declined"],
  other: ["accepted", "declined"],
  deliverable: ["accepted", "declined"],
};

/** Statuses that block respond/sign actions. */
const RESPOND_BLOCKED_STATUSES = new Set(["draft", "voided", "expired", "accepted", "declined", "signed"]);
/** Deliverables can be re-decided; only these block a decision. */
const DELIVERABLE_RESPOND_BLOCKED_STATUSES = new Set(["draft", "voided", "expired"]);
const SIGN_BLOCKED_STATUSES = new Set(["draft", "voided", "expired", "signed"]);
/** How far back a staff login counts when flagging a link signature made from the same IP. */
const STAFF_IP_MATCH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** Shared include shape for document queries that need full details. */
const DOCUMENT_FULL_INCLUDE = {
  file: true,
  signedFile: true,
  signatureFields: true,
  responses: {
    include: { user: { select: { id: true, name: true } } },
  },
  versions: {
    include: {
      file: { select: { id: true, filename: true, sizeBytes: true } },
      uploadedBy: { select: { id: true, name: true } },
    },
    orderBy: { version: "desc" as const },
  },
} as const;

/** Throws unless a new version may be uploaded to this document. */
function assertCanTakeVersion<T extends { status: string; requiresSignature: boolean }>(
  doc: T | null,
  mimetype: string,
): asserts doc is T {
  if (!doc) throw new NotFoundException("Document not found");
  if (doc.status === "voided" || doc.status === "expired") {
    throw new BadRequestException(`Cannot upload new versions to ${doc.status} documents`);
  }
  // Enforce PDF-only for signature-required documents
  if (doc.requiresSignature && mimetype !== "application/pdf") {
    throw new BadRequestException("Signature documents require PDF files");
  }
}

@Injectable()
export class DocumentsService {
  constructor(
    private prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private storage: StorageProvider,
    @InjectPinoLogger(DocumentsService.name) private readonly logger: PinoLogger,
    private notifications: NotificationsService,
    private activityService: ActivityService,
    private auditService: DocumentAuditService,
    private billingService: BillingService,
  ) {}

  async create(
    dto: CreateDocumentDto,
    fileId: string,
    orgId: string,
    uploadedById: string,
  ) {
    const project = await this.prisma.project.findFirst({
      where: { id: dto.projectId, organizationId: orgId },
    });
    if (!project) throw new NotFoundException("Project not found");

    const isDeliverable: boolean = dto.type === "deliverable";

    const document = await this.prisma.document.create({
      data: {
        type: dto.type,
        title: dto.title,
        fileId,
        projectId: dto.projectId,
        organizationId: orgId,
        uploadedById,
        status: "draft",
        requiresSignature: isDeliverable ? false : (dto.requiresSignature ?? false),
        requiresApproval: isDeliverable ? true : (dto.requiresApproval ?? false),
        options: dto.options || null,
        signingOrderEnabled: dto.signingOrderEnabled ?? false,
        reminderEnabled: dto.reminderEnabled ?? isDeliverable,
        reminderIntervalDays: dto.reminderIntervalDays ?? 3,
        requestNote: dto.note?.trim() || null,
      },
      include: DOCUMENT_FULL_INCLUDE,
    });

    this.auditService.log(document.id, "created", { userId: uploadedById });

    return document;
  }

  async send(
    id: string,
    orgId: string,
    userId: string,
    expiresInDays?: number,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: { signatureFields: true },
    });
    if (!doc) throw new NotFoundException("Document not found");
    if (doc.status !== "draft") {
      throw new BadRequestException("Only draft documents can be sent");
    }

    if (doc.requiresSignature && !(await this.billingService.hasFeature(orgId, "e_signatures"))) {
      throw new ForbiddenException(planFeatureMessage("e_signatures"));
    }

    // Prevent sending signature docs with no fields placed
    if (doc.requiresSignature && doc.signatureFields.length === 0) {
      throw new BadRequestException(
        "Please place signature fields before sending this document",
      );
    }

    const sentAt = new Date();
    const expiresAt = expiresInDays
      ? new Date(sentAt.getTime() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;

    const updated = await this.prisma.document.update({
      where: { id },
      data: {
        status: "pending",
        sentAt,
        ...(expiresAt ? { expiresAt } : {}),
      },
      include: DOCUMENT_FULL_INCLUDE,
    });

    this.auditService.log(id, "sent", { userId });
    if (!updated.internal) this.notifications.notifyDocumentUploaded(id);

    return updated;
  }

  async voidDocument(
    id: string,
    orgId: string,
    userId: string,
    reason?: string,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!doc) throw new NotFoundException("Document not found");

    const voidableStatuses = new Set(["draft", "pending"]);
    // A declined deliverable is not final: the agency can void it to clear it.
    if (doc.type === "deliverable") voidableStatuses.add("declined");
    if (!voidableStatuses.has(doc.status)) {
      throw new BadRequestException(
        `Cannot void a document with status "${doc.status}"`,
      );
    }

    const updated = await this.prisma.document.update({
      where: { id },
      data: {
        status: "voided",
        voidedAt: new Date(),
        voidedById: userId,
        voidReason: reason || null,
      },
      include: DOCUMENT_FULL_INCLUDE,
    });

    this.auditService.log(id, "voided", {
      userId,
      metadata: reason ? { reason } : undefined,
    });

    return updated;
  }

  async trackView(
    id: string,
    userId: string,
    orgId: string,
    role: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!doc) throw new NotFoundException("Document not found");
    assertVisibleToRole(doc, role);

    // The audit trail is printed on the signing certificate as evidence, so
    // only people who can see the document may add to it.
    await assertProjectAccess(this.prisma, doc.projectId, userId, role);

    // Log view event (idempotent check — only log first view per user)
    const existingView = await this.prisma.documentAuditEvent.findFirst({
      where: { documentId: id, userId, action: "viewed" },
    });

    if (!existingView) {
      this.auditService.log(id, "viewed", { userId, ipAddress, userAgent });
    }

    return { viewed: true };
  }

  async findByProject(
    projectId: string,
    orgId: string,
    page = 1,
    limit = 20,
  ) {
    // Internal documents (from before a potential contract was won) show in the Internal tab only.
    const where = { projectId, organizationId: orgId, internal: false };
    const [data, total] = await Promise.all([
      this.prisma.document.findMany({
        where,
        include: DOCUMENT_FULL_INCLUDE,
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.document.count({ where }),
    ]);
    return paginatedResponse(data, total, page, limit);
  }

  async findByProjectForClient(
    projectId: string,
    userId: string,
    orgId: string,
    page = 1,
    limit = 20,
    isPrivileged = false,
  ) {
    if (!isPrivileged) {
      const assignment = await this.prisma.projectClient.findFirst({
        where: { projectId, userId, project: { organizationId: orgId } },
      });
      if (!assignment) {
        throw new ForbiddenException("Not assigned to this project");
      }
    }

    // Filter out drafts for clients
    const where = {
      projectId,
      organizationId: orgId,
      status: { not: "draft" },
      internal: false,
    };
    const [data, total] = await Promise.all([
      this.prisma.document.findMany({
        where,
        include: {
          file: true,
          signedFile: true,
          signatureFields: true,
          responses: {
            where: { userId },
            select: {
              id: true,
              documentId: true,
              userId: true,
              action: true,
              reason: true,
              signatureMethod: true,
              signedAt: true,
              fieldId: true,
              createdAt: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.document.count({ where }),
    ]);

    const deliverableIds: string[] = data.filter((d) => d.type === "deliverable").map((d) => d.id);
    const decisions = deliverableIds.length
      ? await this.prisma.documentResponse.findMany({
          where: { documentId: { in: deliverableIds }, fieldId: null },
          select: { documentId: true, action: true, reason: true, createdAt: true, user: { select: { name: true } } },
        })
      : [];
    const byDoc = new Map(decisions.map((r) => [r.documentId, r]));
    const rows = data.map((d) => ({ ...d, decision: byDoc.get(d.id) ?? null }));
    return paginatedResponse(rows, total, page, limit);
  }

  async findPendingApprovals(orgId: string, projectId?: string): Promise<PendingApproval[]> {
    const docs = await this.prisma.document.findMany({
      where: {
        organizationId: orgId,
        requiresApproval: true,
        internal: false,
        project: { archivedAt: null, ...SIGNED_PROJECT },
        OR: [
          { type: "deliverable", status: { in: ["pending", "declined"] } },
          { type: { not: "deliverable" }, status: "pending" },
        ],
        ...(projectId ? { projectId } : {}),
      },
      select: {
        id: true, title: true, type: true, status: true, currentVersion: true, sentAt: true, projectId: true,
        project: { select: { name: true } },
        responses: {
          where: { fieldId: null },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { reason: true, user: { select: { name: true } } },
        },
      },
      // "declined" sorts before "pending", so changes-requested items come first.
      orderBy: [{ status: "asc" }, { sentAt: "asc" }],
      take: 50,
    });

    return docs
      .map((d) => ({
        id: d.id,
        title: d.title,
        type: d.type,
        status: d.status,
        version: d.currentVersion,
        sentAt: d.sentAt,
        projectId: d.projectId,
        projectName: d.project.name,
        latestReason: d.responses[0]?.reason ?? null,
        decidedBy: d.responses[0]?.user.name ?? null,
      }));
  }

  async assertDocumentAccess(id: string, orgId: string) {
    const exists = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException("Document not found");
  }

  async findOne(id: string, orgId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: DOCUMENT_FULL_INCLUDE,
    });
    if (!doc) throw new NotFoundException("Document not found");
    return doc;
  }

  async respond(
    id: string,
    userId: string,
    orgId: string,
    action: DocumentResponseAction,
    ipAddress?: string,
    userAgent?: string,
    reason?: string,
    version?: number,
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!doc) throw new NotFoundException("Document not found");
    assertVisibleToRole(doc, "member");

    const isDeliverable: boolean = doc.type === "deliverable";
    const blocked: Set<string> = isDeliverable ? DELIVERABLE_RESPOND_BLOCKED_STATUSES : RESPOND_BLOCKED_STATUSES;
    if (blocked.has(doc.status)) {
      throw new BadRequestException(
        `Cannot respond to a document with status "${doc.status}"`,
      );
    }

    // Check expiry
    if (doc.expiresAt && new Date() > doc.expiresAt) {
      throw new BadRequestException("This document has expired");
    }

    // Verify client is assigned to the project
    const assignment = await this.prisma.projectClient.findFirst({
      where: { projectId: doc.projectId, userId },
    });
    if (!assignment) {
      throw new ForbiddenException("Not assigned to this project");
    }

    if (!doc.requiresApproval) {
      throw new BadRequestException("This document does not require approval");
    }

    // Validate action for document type
    const allowed: readonly DocumentResponseAction[] = ALLOWED_ACTIONS[doc.type] || DOCUMENT_RESPONSE_ACTIONS;
    if (!allowed.includes(action)) {
      throw new BadRequestException(
        `Action "${action}" is not allowed for document type "${doc.type}"`,
      );
    }

    const trimmedReason: string | null = reason?.trim() || null;
    if (isDeliverable && action === "declined" && !trimmedReason) {
      throw new BadRequestException("Tell the agency what to change");
    }

    if (isDeliverable && version === undefined) {
      throw new BadRequestException("version is required");
    }

    let response: DocumentResponse;
    let decidedVersion: number = doc.currentVersion;
    if (isDeliverable) {
      const decision = await this.decideDeliverable(id, userId, action, trimmedReason, version as number, ipAddress, userAgent);
      response = decision.response;
      decidedVersion = decision.currentVersion;
    } else {
      response = await this.upsertResponse(id, userId, action, trimmedReason, ipAddress, userAgent);
    }

    // Update document status based on all responses
    if (!isDeliverable) await this.updateDocumentStatus(id);

    this.auditService.log(id, action, {
      userId,
      ipAddress,
      userAgent,
      metadata: { reason: trimmedReason, version: decidedVersion },
    });
    this.notifications.notifyDocumentResponded(id, userId, action);

    this.activityService
      .create({
        type: "document_response",
        action,
        actorId: userId,
        targetId: id,
        targetTitle: doc.title,
        projectId: doc.projectId,
        organizationId: orgId,
      })
      .catch((err) => this.logger.warn({ err }, "Failed to log document response activity"));

    return response;
  }

  private async upsertResponse(
    id: string,
    userId: string,
    action: string,
    reason: string | null,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<DocumentResponse> {
    // For non-signing responses, find existing response without a fieldId
    const existing = await this.prisma.documentResponse.findFirst({
      where: { documentId: id, userId, fieldId: null },
    });

    let response: DocumentResponse;
    if (existing) {
      response = await this.prisma.documentResponse.update({
        where: { id: existing.id },
        data: { action, reason, ipAddress, userAgent },
      });
    } else {
      response = await this.prisma.documentResponse.create({
        data: {
          documentId: id,
          userId,
          action,
          reason,
          ipAddress,
          userAgent,
        },
      });
    }

    return response;
  }

  /** Any one client decides a deliverable: the latest decision replaces all others for the current version. */
  private async decideDeliverable(
    id: string,
    userId: string,
    action: string,
    reason: string | null,
    version: number,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<{ response: DocumentResponse; currentVersion: number }> {
    return this.prisma.$transaction(async (tx) => {
      // Same lock uploadVersion takes, so a decision and a new version can't interleave.
      await tx.$queryRawUnsafe(`SELECT id FROM "document" WHERE id = $1 FOR UPDATE`, id);
      const current = await tx.document.findUnique({ where: { id }, select: { currentVersion: true, status: true } });
      if (!current) throw new NotFoundException("Document not found");
      if (DELIVERABLE_RESPOND_BLOCKED_STATUSES.has(current.status)) {
        throw new BadRequestException(`Cannot respond to a document with status "${current.status}"`);
      }
      if (version !== current.currentVersion) {
        throw new ConflictException("A newer version was uploaded. Please review it first.");
      }
      await tx.documentResponse.deleteMany({ where: { documentId: id, fieldId: null } });
      const created = await tx.documentResponse.create({
        data: { documentId: id, userId, action, reason, ipAddress, userAgent },
      });
      await tx.document.update({ where: { id }, data: { status: action } });
      return { response: created, currentVersion: current.currentVersion };
    });
  }

  private async updateDocumentStatus(documentId: string) {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: { responses: true, signatureFields: true },
    });
    if (!doc) return;

    if (doc.responses.length === 0) return;

    // If any client declined, status is declined
    if (doc.responses.some((r) => r.action === "declined")) {
      await this.prisma.document.update({
        where: { id: documentId },
        data: { status: "declined" },
      });
      return;
    }

    // Handle signature-based documents
    if (doc.requiresSignature && doc.signatureFields.length > 0) {
      const signedResponses = doc.responses.filter((r) => r.action === "signed");
      const signedFieldIds = new Set(signedResponses.map((r) => r.fieldId));
      const allFieldsSigned = doc.signatureFields.every((f) => signedFieldIds.has(f.id));
      if (allFieldsSigned) {
        await this.prisma.document.update({
          where: { id: documentId },
          data: { status: "signed" },
        });
        this.notifications.notifyDocumentResponded(documentId, "", "signed");
      }
      return;
    }

    // If all assigned clients have responded positively
    const clientCount = await this.prisma.projectClient.count({
      where: { projectId: doc.projectId },
    });
    if (doc.responses.length >= clientCount) {
      await this.prisma.document.update({
        where: { id: documentId },
        data: { status: "accepted" },
      });
      this.notifications.notifyDocumentResponded(documentId, "", "accepted");
      return;
    }
  }

  async getViewStream(
    id: string,
    userId: string,
    orgId: string,
    role: string,
  ): Promise<
    | { kind: "stream"; body: Readable; contentType: string; filename: string }
    | { kind: "link"; url: string }
  > {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: { file: true, signedFile: true },
    });
    if (!doc) throw new NotFoundException("Document not found");
    assertVisibleToRole(doc, role);

    await assertProjectAccess(this.prisma, doc.projectId, userId, role);

    const fileToView = doc.signedFile ?? doc.file;
    if (fileToView.type === "LINK" && fileToView.url) {
      this.auditService.log(id, "viewed", { userId });
      return { kind: "link" as const, url: fileToView.url };
    }
    if (!fileToView.storageKey) throw new NotFoundException("Document file has no storage object");
    const { body, contentType } = await this.storage.download(fileToView.storageKey);

    this.auditService.log(id, "downloaded", { userId });

    return { kind: "stream" as const, body, contentType, filename: fileToView.filename };
  }

  async setSignatureFields(
    docId: string,
    orgId: string,
    fields: {
      pageNumber: number;
      x: number;
      y: number;
      width: number;
      height: number;
      type?: string;
      label?: string;
      required?: boolean;
      signerOrder?: number;
      assignedTo?: string;
    }[],
  ) {
    const doc = await this.prisma.document.findFirst({
      where: { id: docId, organizationId: orgId },
    });
    if (!doc) throw new NotFoundException("Document not found");
    if (doc.status !== "draft") {
      throw new BadRequestException("Signature fields can only be edited on draft documents");
    }

    const assignees = fields.map((f) => f.assignedTo).filter((a): a is string => !!a);
    if (assignees.length > 0) {
      const { clients, staff } = await this.findAssignableSigners(doc);
      const allowed = new Set([...clients, ...staff].map((s) => s.userId));
      if (assignees.some((a) => !allowed.has(a))) {
        throw new BadRequestException("A field is assigned to someone who is not a signer on this project");
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.signatureField.deleteMany({ where: { documentId: docId } });
      if (fields.length > 0) {
        await tx.signatureField.createMany({
          data: fields.map((f) => ({
            documentId: docId,
            pageNumber: f.pageNumber,
            x: f.x,
            y: f.y,
            width: f.width,
            height: f.height,
            type: f.type || "signature",
            label: f.label || null,
            required: f.required ?? true,
            signerOrder: f.signerOrder ?? 0,
            assignedTo: f.assignedTo || null,
          })),
        });
      }
    });

    return this.prisma.document.findUnique({
      where: { id: docId },
      include: DOCUMENT_FULL_INCLUDE,
    });
  }

  /**
   * Staff of the workspace who signed in from this IP in the last 30 days. A link
   * signature from one of their addresses may have been made by them, not the client.
   */
  private async findStaffLoginsFromIp(orgId: string, loginIp: string): Promise<string[]> {
    try {
      const staff = await this.prisma.member.findMany({
        where: { organizationId: orgId, role: { in: [ROLES.OWNER, ROLES.ADMIN] } },
        select: { userId: true },
      });
      if (staff.length === 0) return [];
      const since = new Date(Date.now() - STAFF_IP_MATCH_WINDOW_MS);
      const sessions = await this.prisma.session.findMany({
        // createdAt: logins record their IP only when the session starts.
        where: { ipAddress: loginIp, userId: { in: staff.map((m) => m.userId) }, createdAt: { gte: since } },
        select: { userId: true },
      });
      return [...new Set(sessions.map((sess) => sess.userId))];
    } catch (err) {
      this.logger.error({ err }, "Failed to compare a link signature's IP with staff logins");
      return [];
    }
  }

  /** Who a signature field can be assigned to: the project's clients, or staff to countersign. */
  async listAssignableSigners(docId: string, orgId: string): Promise<AssignableSigners> {
    const doc = await this.prisma.document.findFirst({
      where: { id: docId, organizationId: orgId },
      select: { projectId: true, organizationId: true },
    });
    if (!doc) throw new NotFoundException("Document not found");
    return this.findAssignableSigners(doc);
  }

  private async findAssignableSigners(doc: { projectId: string; organizationId: string }): Promise<AssignableSigners> {
    const userSelect = { id: true, name: true, email: true } as const;
    const [projectClients, staffMembers] = await Promise.all([
      this.prisma.projectClient.findMany({
        where: { projectId: doc.projectId },
        select: { userId: true, user: { select: userSelect } },
      }),
      this.prisma.member.findMany({
        where: { organizationId: doc.organizationId, role: { in: [ROLES.OWNER, ROLES.ADMIN] } },
        select: { userId: true, role: true, user: { select: userSelect } },
      }),
    ]);
    // Staff who were also added to the project as a client sign as staff.
    const staffIds = new Set(staffMembers.map((m) => m.userId));
    return {
      clients: projectClients
        .filter((c) => !staffIds.has(c.userId))
        .map((c) => ({ userId: c.userId, name: c.user.name, email: c.user.email, role: ROLES.MEMBER })),
      staff: staffMembers.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role })),
    };
  }

  async sign(
    id: string,
    userId: string,
    orgId: string,
    role: string,
    dto: { method: string; fieldId: string; timezone?: string; textValue?: string },
    signatureFile: { buffer: Buffer; originalname: string; mimetype: string; size: number } | null,
    ipAddress?: string,
    userAgent?: string,
    /** Set when the signature came through a staff-generated direct signing link. */
    signingLink?: SigningLinkContext,
  ) {
    // Use a single serialized transaction with FOR UPDATE to prevent concurrent
    // signers from overwriting each other's signatures in the PDF.
    const response = await this.prisma.$transaction(async (tx) => {
      // Lock the document row to serialize concurrent signing operations
      await tx.$queryRawUnsafe(
        `SELECT id FROM "document" WHERE id = $1 FOR UPDATE`,
        id,
      );

      const doc = await tx.document.findFirst({
        where: { id, organizationId: orgId },
        include: { signatureFields: true, file: true, signedFile: true },
      });
      if (!doc) throw new NotFoundException("Document not found");
      assertVisibleToRole(doc, role);
      if (!doc.requiresSignature) {
        throw new BadRequestException("This document does not require a signature");
      }

      if (SIGN_BLOCKED_STATUSES.has(doc.status)) {
        throw new BadRequestException(
          doc.status === "signed"
            ? "This document has already been fully signed"
            : `Cannot sign a document with status "${doc.status}"`,
        );
      }

      // Check expiry
      if (doc.expiresAt && new Date() > doc.expiresAt) {
        throw new BadRequestException("This document has expired");
      }

      const field = doc.signatureFields.find((f) => f.id === dto.fieldId);
      if (!field) {
        throw new BadRequestException("Signature field not found on this document");
      }

      const isStaff = isPrivilegedRole(role);
      const [assignment, existingResponse, signer] = await Promise.all([
        tx.projectClient.findFirst({ where: { projectId: doc.projectId, userId } }),
        // A field is signed once, by anyone: a second signature would be drawn over the first.
        tx.documentResponse.findFirst({ where: { documentId: id, fieldId: dto.fieldId, action: "signed" } }),
        tx.user.findUnique({ where: { id: userId }, select: { name: true } }),
      ]);
      if (!isStaff && !assignment) throw new ForbiddenException("Not assigned to this project");
      if (field.assignedTo && field.assignedTo !== userId) {
        throw new ForbiddenException("This field is assigned to another signer");
      }
      if (!canSignField(field, { userId, isStaff, isProjectClient: !!assignment })) {
        throw new ForbiddenException("This field is for a client to sign");
      }
      if (existingResponse) throw new BadRequestException("This field has already been signed");

      // Check signing order if enabled
      if (doc.signingOrderEnabled && field.signerOrder > 0) {
        const priorFields = doc.signatureFields.filter(
          (f) => f.signerOrder > 0 && f.signerOrder < field.signerOrder,
        );
        if (priorFields.length > 0) {
          const priorFieldIds = priorFields.map((f) => f.id);
          const priorResponses = await tx.documentResponse.findMany({
            where: { documentId: id, fieldId: { in: priorFieldIds }, action: "signed" },
          });
          const signedPriorIds = new Set(priorResponses.map((r) => r.fieldId));
          const allPriorSigned = priorFieldIds.every((fid) => signedPriorIds.has(fid));
          if (!allPriorSigned) {
            throw new BadRequestException("Previous signers must complete their fields first");
          }
        }
      }

      const signerName = signer?.name || "Unknown";
      const signedDate = new Date();

      // Handle different field types
      if (field.type === "date") {
        // Date field — auto-fill with current date, embed as text
        const dateOpts: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" };
        if (dto.timezone) {
          try { dateOpts.timeZone = dto.timezone; } catch { /* ignore invalid tz */ }
        }
        const formattedDate = signedDate.toLocaleDateString("en-US", dateOpts);

        return await this.embedTextInPdf(tx, doc, field, formattedDate, {
          id, userId, orgId, signerName, signedDate, ipAddress, userAgent,
          dto: { method: dto.method, fieldId: dto.fieldId },
          textValue: formattedDate,
        });
      }

      if (field.type === "text" || field.type === "select") {
        // Text/select field — accept textValue, embed as text
        if (!dto.textValue) {
          throw new BadRequestException(`A value is required for ${field.type} fields`);
        }
        return await this.embedTextInPdf(tx, doc, field, dto.textValue, {
          id, userId, orgId, signerName, signedDate, ipAddress, userAgent,
          dto: { method: dto.method, fieldId: dto.fieldId },
          textValue: dto.textValue,
        });
      }

      // Signature and initials fields — require image upload
      if (!signatureFile) {
        throw new BadRequestException("No signature file provided");
      }
      if (!ALLOWED_SIGNATURE_MIMES.has(signatureFile.mimetype)) {
        throw new BadRequestException("Signature must be a PNG or JPEG image");
      }

      // Upload signature image to storage
      const sigKey = `${orgId}/${doc.projectId}/signatures/${id}-${userId}-${dto.fieldId}.png`;
      await this.storage.upload(sigKey, Readable.from(signatureFile.buffer), signatureFile.buffer.length, signatureFile.mimetype);

      // Download the latest signed PDF (or original)
      const sourceFile = doc.signedFileId ? doc.signedFile! : doc.file;
      if (!sourceFile.storageKey) throw new BadRequestException("Document source file has no storage object");
      const { body: pdfStream } = await this.storage.download(sourceFile.storageKey);

      const pdfChunks: Buffer[] = [];
      let totalSize = 0;
      for await (const chunk of pdfStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalSize += buf.length;
        if (totalSize > MAX_SIGNABLE_PDF_BYTES) {
          throw new BadRequestException(
            `PDF is too large for signing (max ${MAX_SIGNABLE_PDF_BYTES / 1024 / 1024}MB)`,
          );
        }
        pdfChunks.push(buf);
      }
      const pdfBuffer = Buffer.concat(pdfChunks);

      const pdfDoc = await PDFDocument.load(pdfBuffer);

      if (field.pageNumber >= pdfDoc.getPageCount()) {
        throw new BadRequestException(
          `Signature field references page ${field.pageNumber} but the PDF only has ${pdfDoc.getPageCount()} page(s)`,
        );
      }

      const embedImage = signatureFile.mimetype === "image/jpeg"
        ? await pdfDoc.embedJpg(signatureFile.buffer)
        : await pdfDoc.embedPng(signatureFile.buffer);
      const page = pdfDoc.getPages()[field.pageNumber];
      const { width: pageW, height: pageH } = page.getSize();

      const drawX = field.x * pageW;
      const drawY = pageH - (field.y * pageH) - (field.height * pageH);
      const drawW = field.width * pageW;
      const drawH = field.height * pageH;

      page.drawImage(embedImage, { x: drawX, y: drawY, width: drawW, height: drawH });

      const fontSize = Math.max(6, drawH * 0.15);
      const annotY = drawY - fontSize - 2 > 0
        ? drawY - fontSize - 2
        : drawY + drawH + 2;
      const dateOpts: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" };
      if (dto.timezone) {
        try { dateOpts.timeZone = dto.timezone; } catch { /* ignore invalid tz */ }
      }
      const formattedDate = signedDate.toLocaleDateString("en-US", dateOpts);
      const annotText: string = signatureCaption(field.type, signerName, role, formattedDate);
      page.drawText(annotText, {
        x: drawX,
        y: annotY,
        size: fontSize,
      });

      const pdfBytes = await pdfDoc.save();

      const signedPdfKey = `${orgId}/${doc.projectId}/documents/${id}-signed.pdf`;
      await this.storage.upload(signedPdfKey, Readable.from(Buffer.from(pdfBytes)), pdfBytes.length, "application/pdf");

      // Clean up old signed File record
      const oldSignedFileId = doc.signedFileId;

      const signedFileRecord = await tx.file.create({
        data: {
          filename: sanitizeFilename(`${doc.title}-signed.pdf`),
          storageKey: signedPdfKey,
          mimeType: "application/pdf",
          sizeBytes: pdfBytes.length,
          projectId: doc.projectId,
          organizationId: orgId,
          uploadedById: userId,
        },
      });

      await tx.document.update({
        where: { id },
        data: { signedFileId: signedFileRecord.id },
      });

      if (oldSignedFileId) {
        await tx.file.deleteMany({ where: { id: oldSignedFileId } });
      }

      return tx.documentResponse.create({
        data: {
          documentId: id,
          userId,
          action: "signed",
          signatureImageKey: sigKey,
          signatureMethod: dto.method,
          signedAt: signedDate,
          fieldId: dto.fieldId,
          ipAddress,
          userAgent,
        },
      });
    }, {
      timeout: 30000,
    });

    await this.updateDocumentStatus(id);

    const staffIpMatchIds: string[] = signingLink?.loginIp
      ? await this.findStaffLoginsFromIp(orgId, signingLink.loginIp)
      : [];

    // Signing audit is critical for compliance — log synchronously (not fire-and-forget)
    await this.prisma.documentAuditEvent.create({
      data: {
        documentId: id,
        action: "signed",
        userId,
        ipAddress,
        userAgent,
        metadata: JSON.stringify({
          fieldId: dto.fieldId,
          signerRole: auditSignerRole(role),
          ...(signingLink
            ? { via: VIA_SIGNING_LINK, accessTokenId: signingLink.accessTokenId, linkIssuedById: signingLink.issuedById }
            : {}),
          ...(staffIpMatchIds.length > 0 ? { staffIpMatchIds } : {}),
        }),
      },
    }).catch((err) => this.logger.error({ err }, "Failed to log signing audit event"));

    // Check if signing order is enabled and notify next signer
    this.notifyNextSignerIfNeeded(id).catch((err) =>
      this.logger.warn({ err }, "Failed to notify next signer"),
    );

    return response;
  }

  /**
   * Embed text into a PDF field (for date and text field types).
   */
  private async embedTextInPdf(
    tx: Parameters<Parameters<PrismaService["$transaction"]>[0]>[0],
    doc: {
      id: string;
      title: string;
      projectId: string;
      signedFileId: string | null;
      signedFile: { storageKey: string | null } | null;
      file: { storageKey: string | null };
    },
    field: { pageNumber: number; x: number; y: number; width: number; height: number },
    text: string,
    ctx: {
      id: string;
      userId: string;
      orgId: string;
      signerName: string;
      signedDate: Date;
      ipAddress?: string;
      userAgent?: string;
      dto: { method: string; fieldId: string };
      textValue: string;
    },
  ) {
    const sourceFile = doc.signedFileId ? doc.signedFile! : doc.file;
    if (!sourceFile.storageKey) throw new BadRequestException("Document source file has no storage object");
    const { body: pdfStream } = await this.storage.download(sourceFile.storageKey);

    const pdfChunks: Buffer[] = [];
    let totalSize = 0;
    for await (const chunk of pdfStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalSize += buf.length;
      if (totalSize > MAX_SIGNABLE_PDF_BYTES) {
        throw new BadRequestException("PDF is too large for signing");
      }
      pdfChunks.push(buf);
    }
    const pdfBuffer = Buffer.concat(pdfChunks);
    const pdfDoc = await PDFDocument.load(pdfBuffer);

    if (field.pageNumber >= pdfDoc.getPageCount()) {
      throw new BadRequestException(
        `Field references page ${field.pageNumber} but the PDF only has ${pdfDoc.getPageCount()} page(s)`,
      );
    }

    const page = pdfDoc.getPages()[field.pageNumber];
    const { width: pageW, height: pageH } = page.getSize();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

    const drawX = field.x * pageW;
    const drawH = field.height * pageH;
    const drawY = pageH - (field.y * pageH) - drawH;
    const fontSize = Math.min(Math.max(8, drawH * 0.6), 14);

    page.drawText(text, {
      x: drawX + 4,
      y: drawY + (drawH - fontSize) / 2,
      size: fontSize,
      font,
      color: rgb(0, 0, 0),
    });

    const pdfBytes = await pdfDoc.save();
    const signedPdfKey = `${ctx.orgId}/${doc.projectId}/documents/${ctx.id}-signed.pdf`;
    await this.storage.upload(signedPdfKey, Readable.from(Buffer.from(pdfBytes)), pdfBytes.length, "application/pdf");

    const oldSignedFileId = doc.signedFileId;
    const signedFileRecord = await tx.file.create({
      data: {
        filename: sanitizeFilename(`${doc.title}-signed.pdf`),
        storageKey: signedPdfKey,
        mimeType: "application/pdf",
        sizeBytes: pdfBytes.length,
        projectId: doc.projectId,
        organizationId: ctx.orgId,
        uploadedById: ctx.userId,
      },
    });

    await tx.document.update({
      where: { id: ctx.id },
      data: { signedFileId: signedFileRecord.id },
    });

    if (oldSignedFileId) {
      await tx.file.deleteMany({ where: { id: oldSignedFileId } });
    }

    return tx.documentResponse.create({
      data: {
        documentId: ctx.id,
        userId: ctx.userId,
        action: "signed",
        signatureMethod: ctx.dto.method,
        signedAt: ctx.signedDate,
        fieldId: ctx.dto.fieldId,
        textValue: ctx.textValue,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      },
    });
  }

  private async notifyNextSignerIfNeeded(documentId: string) {
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: { signatureFields: true, responses: true },
    });
    if (!doc || !doc.signingOrderEnabled) return;

    const signedFieldIds = new Set(
      doc.responses.filter((r) => r.action === "signed").map((r) => r.fieldId),
    );

    // Find the next unsigned field with a signing order
    const orderedFields = doc.signatureFields
      .filter((f) => f.signerOrder > 0 && !signedFieldIds.has(f.id))
      .sort((a, b) => a.signerOrder - b.signerOrder);

    if (orderedFields.length === 0) return;

    const nextField = orderedFields[0];
    if (nextField.assignedTo) {
      this.notifications.notifyDocumentSigningTurn(documentId, nextField.assignedTo);
    }
  }

  async getSigningInfo(id: string, userId: string, orgId: string, role: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: { signatureFields: true },
    });
    if (!doc) throw new NotFoundException("Document not found");
    assertVisibleToRole(doc, role);

    await assertProjectAccess(this.prisma, doc.projectId, userId, role);

    // Every caller sees every signed field: a field is signed once, by anyone.
    const responses = await this.prisma.documentResponse.findMany({
      where: { documentId: id, action: "signed" },
    });
    const signedFieldIds = responses
      .filter((r) => r.fieldId)
      .map((r) => r.fieldId!);

    // Clients passed assertProjectAccess, so they are on the project.
    const isStaff = isPrivilegedRole(role);
    const signed = new Set(signedFieldIds);
    const signableFieldIds = doc.signatureFields
      .filter((f) => !signed.has(f.id) && canSignField(f, { userId, isStaff, isProjectClient: !isStaff }))
      .map((f) => f.id);

    // So the viewer can say whose a field is, rather than "another signer".
    const assigneeIds: string[] = [...new Set(doc.signatureFields.flatMap((f) => (f.assignedTo ? [f.assignedTo] : [])))];
    const assignees: { id: string; name: string }[] = assigneeIds.length > 0
      ? await this.prisma.user.findMany({ where: { id: { in: assigneeIds } }, select: { id: true, name: true } })
      : [];
    const signerNames: Record<string, string> = Object.fromEntries(assignees.map((u) => [u.id, u.name]));

    return {
      documentId: doc.id,
      requiresSignature: doc.requiresSignature,
      signatureFields: doc.signatureFields,
      signedFieldIds,
      signableFieldIds,
      signerNames,
      signedFileId: doc.signedFileId,
      signingOrderEnabled: doc.signingOrderEnabled,
      status: doc.status,
    };
  }

  async remove(id: string, orgId: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: {
        file: true,
        signedFile: true,
        responses: true,
        versions: { include: { file: true } },
      },
    });
    if (!doc) throw new NotFoundException("Document not found");

    // Collect all storage keys to delete (documents always back onto uploads, so storageKey should be non-null,
    // but we filter defensively in case of data drift)
    const keysToDelete: string[] = [];
    if (doc.file.storageKey) keysToDelete.push(doc.file.storageKey);
    if (doc.signedFile?.storageKey) {
      keysToDelete.push(doc.signedFile.storageKey);
    }

    // Signature PNG keys from responses
    for (const r of doc.responses) {
      if (r.signatureImageKey) keysToDelete.push(r.signatureImageKey);
    }

    // Version file storage keys
    const versionFileIds: string[] = [];
    for (const v of doc.versions) {
      if (v.file.storageKey) keysToDelete.push(v.file.storageKey);
      versionFileIds.push(v.fileId);
    }

    await this.prisma.$transaction(async (tx) => {
      // Delete document (cascades versions, responses, audit events, access tokens)
      await tx.document.delete({ where: { id } });
      // Delete file records (current + signed + version files)
      await tx.file.delete({ where: { id: doc.fileId } });
      if (doc.signedFileId) {
        await tx.file.deleteMany({ where: { id: doc.signedFileId } });
      }
      if (versionFileIds.length > 0) {
        await tx.file.deleteMany({ where: { id: { in: versionFileIds } } });
      }
    });

    // Delete storage blobs in parallel
    await Promise.allSettled(
      keysToDelete.map((key) =>
        this.storage.delete(key).catch((err) =>
          this.logger.error(
            { err, storageKey: key },
            "Failed to delete file from storage — orphaned blob",
          ),
        ),
      ),
    );
  }

  // --- Document Versioning ---

  async uploadVersion(
    id: string,
    orgId: string,
    userId: string,
    file: TempUploadedFile,
    note?: string,
  ) {
    // Collect orphaned storage keys for cleanup after transaction
    const keysToDelete: string[] = [];

    // Upload before the transaction, so a large upload never holds the row lock
    // or runs into the transaction timeout. Checked here so a doomed upload never
    // reaches storage, and again under the lock below.
    const existing = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      select: { projectId: true, status: true, requiresSignature: true },
    });
    assertCanTakeVersion(existing, file.mimetype);
    // The version number is only known under the lock, so it isn't in the key.
    const storageKey = `${orgId}/${existing.projectId}/documents/${id}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    await this.storage.upload(storageKey, createReadStream(file.path), file.size, file.mimetype);

    const result = await this.prisma.$transaction(async (tx) => {
      // Lock document row to prevent concurrent version uploads
      await tx.$queryRawUnsafe(
        `SELECT id FROM "document" WHERE id = $1 FOR UPDATE`,
        id,
      );

      const doc = await tx.document.findFirst({
        where: { id, organizationId: orgId },
        include: { file: true, signedFile: true, responses: true },
      });
      assertCanTakeVersion(doc, file.mimetype);

      const newVersion = doc.currentVersion + 1;

      // Save current file as a version entry
      await tx.documentVersion.create({
        data: {
          documentId: id,
          fileId: doc.fileId,
          version: doc.currentVersion,
          uploadedById: doc.uploadedById,
          note,
        },
      });

      // Create new file record
      const newFile = await tx.file.create({
        data: {
          filename: file.originalname,
          storageKey,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          projectId: doc.projectId,
          organizationId: orgId,
          uploadedById: userId,
        },
      });

      // Clean up old signed file and signature blobs if document was sent
      const wasSent = doc.status !== "draft";
      if (wasSent) {
        // Collect signature image keys before deleting responses
        for (const r of doc.responses) {
          if (r.signatureImageKey) keysToDelete.push(r.signatureImageKey);
        }
        await tx.documentResponse.deleteMany({ where: { documentId: id } });
      }

      // Clean up old signed file record + blob
      if (doc.signedFileId && doc.signedFile) {
        if (doc.signedFile.storageKey) keysToDelete.push(doc.signedFile.storageKey);
        await tx.file.deleteMany({ where: { id: doc.signedFileId } });
      }

      // Update document to point to new file
      return tx.document.update({
        where: { id },
        data: {
          fileId: newFile.id,
          currentVersion: newVersion,
          signedFileId: null,
          ...(wasSent ? { status: "pending" } : {}),
          ...(doc.type === "deliverable"
            ? { requestNote: note?.trim() || null, ...(wasSent ? { sentAt: new Date(), lastReminderAt: null } : {}) }
            : {}),
        },
        include: DOCUMENT_FULL_INCLUDE,
      });
    }, { timeout: 30000 }).catch(async (err: unknown) => {
      // Nothing points at the new object; don't leave it in the bucket.
      await this.storage.delete(storageKey).catch((deleteErr: unknown) =>
        this.logger.error({ err: deleteErr, storageKey }, "Failed to delete an orphaned version upload"),
      );
      throw err;
    });

    // Clean up orphaned storage blobs after successful transaction
    if (keysToDelete.length > 0) {
      Promise.allSettled(
        keysToDelete.map((key) =>
          this.storage.delete(key).catch((err) =>
            this.logger.error({ err, storageKey: key }, "Failed to delete orphaned blob"),
          ),
        ),
      );
    }

    this.auditService.log(id, "version_uploaded", {
      userId,
      metadata: { version: result.currentVersion, filename: file.originalname, note },
    });

    // Internal documents are hidden from clients, so they aren't told about new versions.
    if (result.type === "deliverable" && result.status === "pending" && !result.internal) {
      this.notifications.notifyDocumentUploaded(id);
      this.logVersionActivity(result, userId, orgId);
    }

    return result;
  }

  private logVersionActivity(
    doc: { id: string; title: string; projectId: string; currentVersion: number },
    userId: string,
    orgId: string,
  ): void {
    this.activityService
      .create({
        type: "document_response",
        action: "version_uploaded",
        actorId: userId,
        targetId: doc.id,
        targetTitle: `${doc.title} (v${doc.currentVersion})`,
        projectId: doc.projectId,
        organizationId: orgId,
      })
      .catch((err) => this.logger.warn({ err }, "Failed to log deliverable version activity"));
  }

  async linkVersion(id: string, orgId: string, userId: string, url: string, note?: string) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (err) {
      this.logger.warn({ err }, "Invalid link version URL");
      throw new BadRequestException("Invalid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new BadRequestException("Only http(s) URLs are allowed");
    }

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM "document" WHERE id = $1 FOR UPDATE`, id);
      const doc = await tx.document.findFirst({ where: { id, organizationId: orgId }, include: { file: true } });
      if (!doc) throw new NotFoundException("Document not found");
      if (doc.type !== "deliverable") throw new BadRequestException("Only deliverables can be links");
      if (doc.status === "voided" || doc.status === "expired") {
        throw new BadRequestException(`Cannot upload new versions to ${doc.status} documents`);
      }

      await tx.documentVersion.create({
        data: { documentId: id, fileId: doc.fileId, version: doc.currentVersion, uploadedById: doc.uploadedById, note },
      });
      const newFile = await tx.file.create({
        data: {
          filename: doc.file.filename,
          type: "LINK",
          url: parsed.toString(),
          projectId: doc.projectId,
          organizationId: orgId,
          uploadedById: userId,
        },
      });
      const wasSent: boolean = doc.status !== "draft";
      if (wasSent) await tx.documentResponse.deleteMany({ where: { documentId: id } });

      return tx.document.update({
        where: { id },
        data: {
          fileId: newFile.id,
          currentVersion: doc.currentVersion + 1,
          requestNote: note?.trim() || null,
          ...(wasSent ? { status: "pending", sentAt: new Date(), lastReminderAt: null } : {}),
        },
        include: DOCUMENT_FULL_INCLUDE,
      });
    });

    this.auditService.log(id, "version_uploaded", {
      userId,
      metadata: { version: result.currentVersion, url: parsed.toString(), note },
    });
    if (result.status === "pending" && !result.internal) {
      this.notifications.notifyDocumentUploaded(id);
      this.logVersionActivity(result, userId, orgId);
    }
    return result;
  }

  async getVersions(id: string, orgId: string) {
    await this.assertDocumentAccess(id, orgId);

    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      select: {
        id: true,
        currentVersion: true,
        fileId: true,
        file: { select: { id: true, filename: true, sizeBytes: true, createdAt: true } },
        versions: {
          include: {
            file: { select: { id: true, filename: true, sizeBytes: true, createdAt: true } },
          },
          orderBy: { version: "desc" },
        },
      },
    });
    if (!doc) throw new NotFoundException("Document not found");

    // Enrich version uploaders
    const uploaderIds = doc.versions.map((v) => v.uploadedById);
    const uploaders = uploaderIds.length > 0
      ? await this.prisma.user.findMany({
          where: { id: { in: uploaderIds } },
          select: { id: true, name: true },
        })
      : [];
    const uploaderMap = new Map(uploaders.map((u) => [u.id, u.name]));

    return {
      currentVersion: doc.currentVersion,
      currentFile: doc.file,
      versions: doc.versions.map((v) => ({
        id: v.id,
        version: v.version,
        file: v.file,
        uploadedBy: uploaderMap.get(v.uploadedById) || "Unknown",
        note: v.note,
        createdAt: v.createdAt,
      })),
    };
  }

  async restoreVersion(
    id: string,
    versionId: string,
    orgId: string,
    userId: string,
  ) {
    const keysToDelete: string[] = [];

    const updated = await this.prisma.$transaction(async (tx) => {
      // Lock document row
      await tx.$queryRawUnsafe(
        `SELECT id FROM "document" WHERE id = $1 FOR UPDATE`,
        id,
      );

      const doc = await tx.document.findFirst({
        where: { id, organizationId: orgId },
        include: { signedFile: true, responses: true },
      });
      if (!doc) throw new NotFoundException("Document not found");
      if (doc.status === "voided" || doc.status === "expired") {
        throw new BadRequestException(`Cannot restore versions on ${doc.status} documents`);
      }

      const version = await tx.documentVersion.findFirst({
        where: { id: versionId, documentId: id },
      });
      if (!version) throw new NotFoundException("Version not found");

      const newVersion = doc.currentVersion + 1;

      // Save current file as a version entry
      await tx.documentVersion.create({
        data: {
          documentId: id,
          fileId: doc.fileId,
          version: doc.currentVersion,
          uploadedById: userId,
          note: `Replaced by restore of v${version.version}`,
        },
      });

      // Clean up responses + signed file if already sent
      const wasSent = doc.status !== "draft";
      if (wasSent) {
        for (const r of doc.responses) {
          if (r.signatureImageKey) keysToDelete.push(r.signatureImageKey);
        }
        await tx.documentResponse.deleteMany({ where: { documentId: id } });
      }
      if (doc.signedFileId && doc.signedFile) {
        if (doc.signedFile.storageKey) keysToDelete.push(doc.signedFile.storageKey);
        await tx.file.deleteMany({ where: { id: doc.signedFileId } });
      }

      return tx.document.update({
        where: { id },
        data: {
          fileId: version.fileId,
          currentVersion: newVersion,
          signedFileId: null,
          ...(wasSent ? { status: "pending" } : {}),
        },
        include: DOCUMENT_FULL_INCLUDE,
      });
    }, { timeout: 30000 });

    // Clean up orphaned blobs
    if (keysToDelete.length > 0) {
      Promise.allSettled(
        keysToDelete.map((key) =>
          this.storage.delete(key).catch((err) =>
            this.logger.error({ err, storageKey: key }, "Failed to delete orphaned blob"),
          ),
        ),
      );
    }

    this.auditService.log(id, "version_restored", {
      userId,
      metadata: { restoredVersion: updated.currentVersion },
    });

    return updated;
  }

  // --- Access Token (Direct Signing Link) ---

  private hashToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  async getAccessTokens(documentId: string, orgId: string) {
    await this.assertDocumentAccess(documentId, orgId);

    const tokens = await this.prisma.documentAccessToken.findMany({
      where: { documentId },
      orderBy: { createdAt: "desc" },
    });

    // Enrich with user names
    const userIds = [...new Set(tokens.map((t) => t.userId))];
    const users = userIds.length > 0
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    const now = new Date();
    return tokens.map((t) => ({
      id: t.id,
      userId: t.userId,
      user: userMap.get(t.userId) || null,
      expiresAt: t.expiresAt,
      usedAt: t.usedAt,
      revokedAt: t.revokedAt,
      createdAt: t.createdAt,
      isActive: !t.revokedAt && t.expiresAt > now,
    }));
  }

  /**
   * A direct signing link for a client, requested by staff (`issuedById`) and emailed
   * only to the client, so staff never see it. Who requested it, for whom and when
   * goes in the audit trail, in the same transaction, so a link never exists without
   * that record. A link whose email fails is revoked straight away.
   */
  async generateAccessToken(documentId: string, userId: string, orgId: string, issuedById: string) {
    // Verify document belongs to org
    const doc = await this.prisma.document.findFirst({
      where: { id: documentId, organizationId: orgId },
    });
    if (!doc) throw new NotFoundException("Document not found");
    if (doc.internal) throw new BadRequestException("Share this document with the client first");

    // Verify userId is a project client on this document's project
    const assignment = await this.prisma.projectClient.findFirst({
      where: { projectId: doc.projectId, userId },
    });
    if (!assignment) {
      throw new BadRequestException("User is not a client on this project");
    }
    const membership = await this.prisma.member.findFirst({
      where: { organizationId: orgId, userId },
      select: { role: true },
    });
    if (isPrivilegedRole(membership?.role)) {
      throw new BadRequestException("Signing links are for clients, not staff");
    }

    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = this.hashToken(rawToken);
    const defaultExpiryMs = 30 * 24 * 60 * 60 * 1000; // 30 days
    const expiresAt = doc.expiresAt
      ? new Date(Math.min(doc.expiresAt.getTime(), Date.now() + defaultExpiryMs))
      : new Date(Date.now() + defaultExpiryMs);

    const tokenId: string = await this.prisma.$transaction(async (tx) => {
      const created = await tx.documentAccessToken.create({
        data: { documentId, userId, token: tokenHash, expiresAt, createdById: issuedById },
      });
      await tx.documentAuditEvent.create({
        data: {
          documentId,
          action: SIGNING_LINK_GENERATED,
          userId: issuedById,
          metadata: JSON.stringify({ signerId: userId, accessTokenId: created.id, expiresAt }),
        },
      });
      return created.id;
    });

    // The raw token goes only to the client's inbox: staff never see it, so they
    // can't open the link and sign as the client. It isn't stored either.
    const emailed: boolean = await this.notifications.sendSigningLinkEmail(documentId, userId, rawToken, expiresAt);
    if (!emailed) {
      // Nobody can use a link that never arrived: revoke it so the client can be sent a new one.
      await this.prisma.documentAccessToken.update({ where: { id: tokenId }, data: { revokedAt: new Date() } });
      this.auditService.log(documentId, SIGNING_LINK_REVOKED, {
        userId: issuedById,
        metadata: { signerId: userId, accessTokenId: tokenId, reason: "email_not_sent" },
      });
    }
    return { expiresAt, emailed };
  }

  async revokeAccessToken(documentId: string, tokenId: string, orgId: string, revokedById: string) {
    await this.assertDocumentAccess(documentId, orgId);
    const token = await this.prisma.documentAccessToken.findFirst({
      where: { id: tokenId, documentId },
    });
    if (!token) throw new NotFoundException("Access token not found");
    if (token.revokedAt) throw new BadRequestException("Token is already revoked");
    const revoked = await this.prisma.documentAccessToken.update({
      where: { id: tokenId },
      data: { revokedAt: new Date() },
    });
    this.auditService.log(documentId, SIGNING_LINK_REVOKED, {
      userId: revokedById,
      metadata: { signerId: token.userId, accessTokenId: tokenId },
    });
    return revoked;
  }

  /**
   * @param viewerUserId Whoever is signed in to Atrium in the browser opening the link, if anyone.
   *   Staff of the document's workspace are refused: a link is only for its client.
   */
  async validateAccessToken(rawToken: string, viewerUserId?: string) {
    const tokenHash = this.hashToken(rawToken);
    const record = await this.prisma.documentAccessToken.findUnique({
      where: { token: tokenHash },
      include: {
        document: {
          include: { file: true, signedFile: true, signatureFields: true },
        },
      },
    });

    // An internal document is hidden from clients, so its link reads as invalid.
    if (!record || record.document.internal) throw new NotFoundException("Invalid or expired link");
    if (record.revokedAt) {
      throw new BadRequestException("This signing link has been revoked");
    }
    if (record.expiresAt < new Date()) {
      throw new BadRequestException("This signing link has expired");
    }

    // Block access to voided/expired/draft documents
    const blockedStatuses = new Set(["voided", "expired", "draft"]);
    if (blockedStatuses.has(record.document.status)) {
      throw new BadRequestException("This document is no longer available for signing");
    }

    if (viewerUserId && viewerUserId !== record.userId) {
      const viewer = await this.prisma.member.findFirst({
        where: { organizationId: record.document.organizationId, userId: viewerUserId },
        select: { role: true },
      });
      if (isPrivilegedRole(viewer?.role)) {
        throw new ForbiddenException(
          "You're signed in as staff of this workspace. Signing links are only for the client they were sent to.",
        );
      }
    }

    const signingLink: SigningLinkContext = { accessTokenId: record.id, issuedById: record.createdById ?? null };

    // Mark as used
    if (!record.usedAt) {
      await this.prisma.documentAccessToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      });
    }

    // Use the link holder's real role: a link must never let staff sign as a client.
    const membership = await this.prisma.member.findFirst({
      where: { organizationId: record.document.organizationId, userId: record.userId },
      select: { role: true },
    });
    const signerRole: string = membership?.role ?? "member";

    return {
      document: record.document,
      userId: record.userId,
      documentId: record.documentId,
      signingLink,
      signerRole,
    };
  }

  // --- Completion Certificate ---

  async generateCertificate(id: string, userId: string, orgId: string, role: string) {
    const doc = await this.prisma.document.findFirst({
      where: { id, organizationId: orgId },
      include: {
        file: true,
        responses: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      },
    });
    if (!doc) throw new NotFoundException("Document not found");
    assertVisibleToRole(doc, role);
    // Checked before the status so a client cannot probe other clients'
    // documents for whether they are signed.
    await assertProjectAccess(this.prisma, doc.projectId, userId, role);
    if (doc.status !== "signed") {
      throw new BadRequestException("Certificate is only available for fully signed documents");
    }

    // Get audit trail
    const auditEvents = await this.prisma.documentAuditEvent.findMany({
      where: { documentId: id },
      orderBy: { createdAt: "asc" },
    });

    // Enrich audit events with user names, including users named in metadata
    // (the signer a link was for, the staff member who issued it).
    const metadataById = new Map(auditEvents.map((e) => [e.id, parseAuditMetadata(e.metadata)]));
    const userIds = [...new Set([
      ...auditEvents.filter((e) => e.userId).map((e) => e.userId!),
      ...[...metadataById.values()].flatMap(auditMetadataUserIds),
    ])];
    const users = userIds.length > 0
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    const nameOf = (id: string): string => userMap.get(id)?.name || "Unknown";

    // How each signature was made, keyed by signer and field.
    const signingLinkNotes = new Map<string, string>();
    // Client or staff, as recorded when each signature was made.
    const signerRoleLabels = new Map<string, string>();
    for (const event of auditEvents) {
      const metadata = metadataById.get(event.id) ?? null;
      const note: string | null = signingLinkDetail(event.action, metadata, nameOf);
      if (event.action === "signed" && note && event.userId) {
        signingLinkNotes.set(`${event.userId}:${String(metadata?.fieldId ?? "")}`, note);
      }
      const roleLabel: string | null = signerRoleLabel(
        typeof metadata?.signerRole === "string" ? metadata.signerRole : undefined,
      );
      if (event.action === "signed" && roleLabel && event.userId) {
        signerRoleLabels.set(`${event.userId}:${String(metadata?.fieldId ?? "")}`, roleLabel);
      }
    }

    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const page = pdfDoc.addPage([612, 792]); // Letter size
    let y = 740;
    const leftMargin = 50;
    const black = rgb(0, 0, 0);
    const gray = rgb(0.4, 0.4, 0.4);

    // Title
    page.drawText("CERTIFICATE OF COMPLETION", {
      x: leftMargin,
      y,
      size: 18,
      font: boldFont,
      color: black,
    });
    y -= 30;

    // Horizontal rule
    page.drawLine({
      start: { x: leftMargin, y },
      end: { x: 562, y },
      thickness: 1,
      color: gray,
    });
    y -= 25;

    // Document info
    const drawLabel = (label: string, value: string) => {
      page.drawText(label, { x: leftMargin, y, size: 10, font: boldFont, color: gray });
      page.drawText(value, { x: leftMargin + 120, y, size: 10, font, color: black });
      y -= 18;
    };

    const certId = doc.id.slice(0, 12).toUpperCase();
    drawLabel("Certificate ID:", certId);
    drawLabel("Document:", doc.title);
    drawLabel("Type:", doc.type.charAt(0).toUpperCase() + doc.type.slice(1));
    drawLabel("Status:", "Completed");
    drawLabel("File:", doc.file.filename);

    y -= 15;
    page.drawText("SIGNERS", { x: leftMargin, y, size: 12, font: boldFont, color: black });
    y -= 20;

    // Signer table
    const signerResponses = doc.responses.filter((r) => r.action === "signed");
    for (const resp of signerResponses) {
      const name = resp.user?.name || "Unknown";
      const email = resp.user?.email || "";
      const signedAt = resp.signedAt
        ? resp.signedAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC"
        : resp.createdAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
      const method = resp.signatureMethod || "draw";

      page.drawText(`${name} (${email})`, { x: leftMargin + 10, y, size: 9, font: boldFont, color: black });
      y -= 14;
      page.drawText(`Signed: ${signedAt}  |  Method: ${method}`, {
        x: leftMargin + 10, y, size: 8, font, color: gray,
      });
      y -= 12;
      const roleLabel: string | undefined = signerRoleLabels.get(`${resp.userId}:${resp.fieldId ?? ""}`);
      const signerDetail: string = [
        roleLabel ? `Role: ${roleLabel}` : null,
        resp.ipAddress ? `IP: ${resp.ipAddress}` : null,
      ].filter(Boolean).join("  |  ");
      if (signerDetail) {
        page.drawText(signerDetail, { x: leftMargin + 10, y, size: 8, font, color: gray });
        y -= 12;
      }
      const linkNote: string | undefined = signingLinkNotes.get(`${resp.userId}:${resp.fieldId ?? ""}`);
      if (linkNote) {
        page.drawText(linkNote, { x: leftMargin + 10, y, size: 8, font: boldFont, color: black });
        y -= 12;
      }
      y -= 6;
    }

    // Audit trail section
    if (auditEvents.length > 0) {
      let currentPage = page;
      y -= 10;
      currentPage.drawText("AUDIT TRAIL", { x: leftMargin, y, size: 12, font: boldFont, color: black });
      y -= 20;

      for (const event of auditEvents) {
        if (y < 60) {
          currentPage = pdfDoc.addPage([612, 792]);
          y = 740;
        }

        const actor = event.userId ? nameOf(event.userId) : "System";
        const time = event.createdAt.toLocaleString("en-US", { dateStyle: "short", timeStyle: "short", timeZone: "UTC" });
        const detail: string | null = signingLinkDetail(event.action, metadataById.get(event.id) ?? null, nameOf);
        currentPage.drawText(`${time}  —  ${event.action}  —  ${actor}`, {
          x: leftMargin + 10, y, size: 8, font, color: gray,
        });
        y -= 14;
        if (detail) {
          // Its own line, so a long note stays on the page.
          currentPage.drawText(detail, { x: leftMargin + 20, y: y + 3, size: 8, font, color: black });
          y -= 11;
        }
      }
    }

    const pdfBytes = await pdfDoc.save();
    return { buffer: Buffer.from(pdfBytes), filename: `certificate-${certId}.pdf` };
  }
}
