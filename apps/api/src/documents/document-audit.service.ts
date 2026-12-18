import { Injectable } from "@nestjs/common";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { PrismaService } from "../prisma/prisma.service";
import { paginationArgs, paginatedResponse } from "../common";
import { auditMetadataUserIds, parseAuditMetadata, signingLinkDetail, staffIpMatchNote } from "./signing-link-audit";
import type { AuditMetadata } from "./signing-link-audit";

@Injectable()
export class DocumentAuditService {
  constructor(
    private prisma: PrismaService,
    @InjectPinoLogger(DocumentAuditService.name)
    private readonly logger: PinoLogger,
  ) {}

  /**
   * Log an audit event for a document. Fire-and-forget — never throws.
   */
  log(
    documentId: string,
    action: string,
    opts?: {
      userId?: string;
      ipAddress?: string;
      userAgent?: string;
      metadata?: Record<string, unknown>;
    },
  ): void {
    this.prisma.documentAuditEvent
      .create({
        data: {
          documentId,
          action,
          userId: opts?.userId,
          ipAddress: opts?.ipAddress,
          userAgent: opts?.userAgent,
          metadata: opts?.metadata ? JSON.stringify(opts.metadata) : null,
        },
      })
      .catch((err) => {
        this.logger.warn({ err, documentId, action }, "Failed to log audit event");
      });
  }

  /**
   * Get paginated audit trail for a document.
   */
  async getAuditTrail(documentId: string, page = 1, limit = 50) {
    const where = { documentId };
    const [data, total] = await Promise.all([
      this.prisma.documentAuditEvent.findMany({
        where,
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.documentAuditEvent.count({ where }),
    ]);

    // Enrich with user names (batch query, not N+1), including users named in
    // metadata (the signer a link was for, the staff member who issued it).
    const metadataList: (AuditMetadata | null)[] = data.map((e) => parseAuditMetadata(e.metadata));
    const userIds = [...new Set([
      ...data.filter((e) => e.userId).map((e) => e.userId!),
      ...metadataList.flatMap(auditMetadataUserIds),
    ])];
    const users = userIds.length > 0
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    const nameOf = (id: string): string => userMap.get(id)?.name || "Unknown";
    const enriched = data.map((event, i) => ({
      ...event,
      metadata: metadataList[i],
      user: event.userId ? userMap.get(event.userId) || null : null,
      detail: [
        signingLinkDetail(event.action, metadataList[i], nameOf),
        event.action === "signed" ? staffIpMatchNote(metadataList[i], nameOf) : null,
      ].filter(Boolean).join(". ") || null,
    }));

    return paginatedResponse(enriched, total, page, limit);
  }
}
