-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "duplicateOfId" TEXT,
ADD COLUMN     "duplicateScore" DOUBLE PRECISION,
ADD COLUMN     "duplicateStatus" TEXT;

-- CreateIndex
CREATE INDEX "Document_duplicateStatus_idx" ON "Document"("duplicateStatus");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

