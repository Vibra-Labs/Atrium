-- AlterTable
ALTER TABLE "document" ADD COLUMN     "reminderCount" INTEGER NOT NULL DEFAULT 0;

-- Count the reminders open documents already had, so ones past the limit stop now.
-- Several API instances could each log the same reminder, so one hour counts once. The job
-- also logged reminders on projects with no client, so only those after a client joined count.
UPDATE "document" d
SET "reminderCount" = sent.n
FROM (
  SELECT e."documentId", COUNT(DISTINCT date_trunc('hour', e."createdAt"))::int AS n
  FROM "document_audit_event" e
  JOIN "document" doc ON doc.id = e."documentId"
  WHERE e.action = 'reminder_sent'
    AND doc.status = 'pending'
    AND e."createdAt" >= doc."sentAt"
    AND e."createdAt" >= (
      SELECT MIN(pc."createdAt") FROM "project_client" pc WHERE pc."projectId" = doc."projectId"
    )
  GROUP BY e."documentId"
) sent
WHERE d.id = sent."documentId";
