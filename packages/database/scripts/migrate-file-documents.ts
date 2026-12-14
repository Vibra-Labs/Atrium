/**
 * One-time upgrade of a pre-migrations install, step 2 of 2 (documents). Run
 * AFTER stash-legacy-columns.ts and the `prisma db push` that follows it.
 *
 * The old schema stored document metadata directly on the `file` table:
 *   - documentType, documentTitle, documentStatus, respondedAt, respondedById, respondReason
 *
 * The new schema uses a separate `document` table. stash-legacy-columns.ts
 * saved those columns in `atrium_legacy.file_document`; this creates the
 * matching `document` (and `document_response`) rows, skipping files that
 * already have one, then deletes the stash.
 *
 * Usage: DATABASE_URL="..." bun run packages/database/scripts/migrate-file-documents.ts
 */

import { PrismaClient } from "@prisma/client";

async function main() {
  const prisma = new PrismaClient();
  try {
    const stash = await prisma.$queryRawUnsafe<{ exists: boolean }[]>(
      "SELECT to_regclass('atrium_legacy.file_document') IS NOT NULL AS exists",
    );
    if (!stash[0]?.exists) return;

    // Legacy document data, joined back to the file it belonged to
    const legacyDocs = await prisma.$queryRaw<
      {
        id: string;
        filename: string;
        projectId: string;
        organizationId: string;
        uploadedById: string;
        createdAt: Date;
        documentType: string;
        documentTitle: string | null;
        documentStatus: string | null;
        respondedAt: Date | null;
        respondedById: string | null;
        respondReason: string | null;
      }[]
    >`
      SELECT f.id, f.filename, f."projectId", f."organizationId", f."uploadedById", f."createdAt",
             l."documentType", l."documentTitle", l."documentStatus",
             l."respondedAt", l."respondedById", l."respondReason"
      FROM atrium_legacy.file_document l
      JOIN file f ON f.id = l.id
    `;

    console.log(`Found ${legacyDocs.length} file(s) with document data to migrate.`);

    let migrated = 0;
    let skipped = 0;

    for (const doc of legacyDocs) {
      // Check if a document already exists for this file (idempotent)
      const existing = await prisma.document.findFirst({
        where: { fileId: doc.id },
      });

      if (existing) {
        console.log(`  Skipping file ${doc.id} — document already exists (${existing.id})`);
        skipped++;
        continue;
      }

      // Map old status to new status
      let status = doc.documentStatus || "draft";
      // Old statuses: "pending", "accepted", "declined" — these map directly
      // New statuses also include: "draft", "signed", "voided", "expired"

      const newDoc = await prisma.document.create({
        data: {
          type: doc.documentType,
          title: doc.documentTitle || doc.filename,
          fileId: doc.id,
          projectId: doc.projectId,
          organizationId: doc.organizationId,
          uploadedById: doc.uploadedById,
          status,
          sentAt: status === "pending" ? doc.createdAt : null,
          createdAt: doc.createdAt,
        },
      });

      console.log(`  Migrated file ${doc.id} → document ${newDoc.id} (type=${doc.documentType}, status=${status})`);

      // If there was a response (by a user who still exists), create a DocumentResponse
      const responder = doc.respondedById
        ? await prisma.user.findUnique({ where: { id: doc.respondedById }, select: { id: true } })
        : null;
      if (doc.respondedAt && responder) {
        const action =
          status === "accepted" ? "accepted" :
          status === "declined" ? "declined" :
          "acknowledged";

        await prisma.documentResponse.create({
          data: {
            documentId: newDoc.id,
            userId: responder.id,
            action,
            reason: doc.respondReason || undefined,
            createdAt: doc.respondedAt,
          },
        });

        console.log(`  Created response for document ${newDoc.id} (action=${action})`);
      }

      migrated++;
    }

    await prisma.$executeRawUnsafe("DROP TABLE atrium_legacy.file_document");
    console.log(`Document migration complete: ${migrated} migrated, ${skipped} skipped.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
