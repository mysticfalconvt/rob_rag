-- AlterTable
ALTER TABLE "Settings" ADD COLUMN     "matrixDocumentImport" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "transcriptionBaseUrl" TEXT,
ADD COLUMN     "transcriptionModel" TEXT;

-- CreateTable
CREATE TABLE "BookSuggestionCache" (
    "id" TEXT NOT NULL,
    "goodreadsUserId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "suggestions" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookSuggestionCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BookSuggestionCache_goodreadsUserId_day_key" ON "BookSuggestionCache"("goodreadsUserId", "day");

