-- Authentik (OIDC) is now the only login method.
-- Local passwords are no longer used; link users to their Authentik subject instead.
ALTER TABLE "AuthUser" ALTER COLUMN "passwordHash" DROP NOT NULL;
UPDATE "AuthUser" SET "passwordHash" = NULL;
ALTER TABLE "AuthUser" ADD COLUMN "authSubject" TEXT;
CREATE UNIQUE INDEX "AuthUser_authSubject_key" ON "AuthUser"("authSubject");
