-- AlterTable
ALTER TABLE "AuthUser" ADD COLUMN     "personAutoLinkTried" BOOLEAN NOT NULL DEFAULT false;


-- Accounts already linked to a person count as tried
UPDATE "AuthUser" SET "personAutoLinkTried" = true
WHERE id IN (SELECT "userId" FROM "Person" WHERE "userId" IS NOT NULL);
