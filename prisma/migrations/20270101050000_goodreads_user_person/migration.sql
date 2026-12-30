-- AlterTable
ALTER TABLE "GoodreadsUser" ADD COLUMN     "personId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "GoodreadsUser_personId_key" ON "GoodreadsUser"("personId");

-- AddForeignKey
ALTER TABLE "GoodreadsUser" ADD CONSTRAINT "GoodreadsUser_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

