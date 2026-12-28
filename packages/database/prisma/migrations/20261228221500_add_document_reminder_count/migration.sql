-- AlterTable
ALTER TABLE "document" ADD COLUMN     "reminderCount" INTEGER NOT NULL DEFAULT 0;

-- Open documents old enough to have had 5 reminders stop now.
UPDATE "document" d
SET "reminderCount" = 5
WHERE d.status = 'pending'
  AND d."sentAt" < now() - d."reminderIntervalDays" * interval '5 days'
  AND EXISTS (SELECT 1 FROM "project_client" pc WHERE pc."projectId" = d."projectId");
