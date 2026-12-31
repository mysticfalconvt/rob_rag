-- CreateTable
CREATE TABLE "DeletedImport" (
    "sourceRef" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "deletedById" TEXT,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeletedImport_pkey" PRIMARY KEY ("sourceRef")
);

