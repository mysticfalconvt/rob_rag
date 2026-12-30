-- CreateTable
CREATE TABLE "CorrespondentCorrection" (
    "id" TEXT NOT NULL,
    "proposedName" TEXT NOT NULL,
    "correspondentId" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CorrespondentCorrection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CorrespondentCorrection_correspondentId_idx" ON "CorrespondentCorrection"("correspondentId");

-- CreateIndex
CREATE UNIQUE INDEX "CorrespondentCorrection_proposedName_correspondentId_key" ON "CorrespondentCorrection"("proposedName", "correspondentId");

-- AddForeignKey
ALTER TABLE "CorrespondentCorrection" ADD CONSTRAINT "CorrespondentCorrection_correspondentId_fkey" FOREIGN KEY ("correspondentId") REFERENCES "Correspondent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

