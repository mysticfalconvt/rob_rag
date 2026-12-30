-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "visibility" TEXT NOT NULL DEFAULT 'household';

-- CreateIndex
CREATE INDEX "Document_visibility_ownerUserId_idx" ON "Document"("visibility", "ownerUserId");

-- The uploader owns existing documents (all stay household-visible)
UPDATE "Document" SET "ownerUserId" = "uploadedById" WHERE "ownerUserId" IS NULL;
