-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "contextSummary" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "toolNotes" TEXT;

-- AlterTable
ALTER TABLE "ScheduledTask" ADD COLUMN     "oneTime" BOOLEAN;

-- AlterTable
ALTER TABLE "EmailImportRecord" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "interruptions" INTEGER NOT NULL DEFAULT 0;

