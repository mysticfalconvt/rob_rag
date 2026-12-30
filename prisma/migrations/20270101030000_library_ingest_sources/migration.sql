-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "watchFolderEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "watchFolderLastResult" JSONB,
ADD COLUMN     "watchFolderLastRun" TIMESTAMP(3),
ADD COLUMN     "watchFolderMoveImported" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "watchFolderPath" TEXT;

-- AlterTable
ALTER TABLE "EmailAccount" ADD COLUMN     "libraryImportAlias" TEXT,
ADD COLUMN     "libraryImportBody" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "libraryImportEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "libraryImportFolder" TEXT,
ADD COLUMN     "libraryImportLastResult" JSONB,
ADD COLUMN     "libraryImportLastRun" TIMESTAMP(3),
ADD COLUMN     "libraryImportMark" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "libraryImportMarkFolder" TEXT DEFAULT 'RobRAG/Imported';

-- CreateTable
CREATE TABLE "EmailImportRecord" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "subject" TEXT,
    "sender" TEXT,
    "status" TEXT NOT NULL,
    "documentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "marked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailImportRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailImportRecord_status_idx" ON "EmailImportRecord"("status");

-- CreateIndex
CREATE UNIQUE INDEX "EmailImportRecord_accountId_messageId_key" ON "EmailImportRecord"("accountId", "messageId");

-- AddForeignKey
ALTER TABLE "EmailImportRecord" ADD CONSTRAINT "EmailImportRecord_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

