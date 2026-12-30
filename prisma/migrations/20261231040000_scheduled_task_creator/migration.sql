-- Record who created a scheduled task so it runs as that user
ALTER TABLE "ScheduledTask" ADD COLUMN     "createdByMatrixUserId" TEXT,
ADD COLUMN     "createdByUserId" TEXT;
