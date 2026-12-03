-- Migration 20261130_email_password_registration: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_UserAccount" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "googleSubject" TEXT,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "emailVerifiedAt" DATETIME,
    "displayName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserAccount_auth_method_check" CHECK (
        ("googleSubject" IS NOT NULL AND "passwordHash" IS NULL)
        OR ("googleSubject" IS NULL AND "passwordHash" IS NOT NULL)
    )
);

-- Preserve existing Google accounts and mark them verified (Google OIDC requires email_verified=true).
INSERT INTO "new_UserAccount" ("id", "googleSubject", "email", "passwordHash", "emailVerifiedAt", "displayName", "createdAt")
SELECT "id", "googleSubject", "email", NULL, "createdAt", "displayName", "createdAt" FROM "UserAccount";

DROP TABLE "UserAccount";
ALTER TABLE "new_UserAccount" RENAME TO "UserAccount";

CREATE UNIQUE INDEX "UserAccount_googleSubject_key" ON "UserAccount"("googleSubject");
CREATE UNIQUE INDEX "UserAccount_email_key" ON "UserAccount"("email");

-- Unverified email registration requests wait here without storing any password or reserving UserAccount.
CREATE TABLE "PendingRegistration" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL CHECK (length("tokenHash") = 64 AND "tokenHash" NOT GLOB '*[^0-9a-f]*'),
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "PendingRegistration_tokenHash_key" ON "PendingRegistration"("tokenHash");
CREATE INDEX "PendingRegistration_email_consumedAt_idx" ON "PendingRegistration"("email", "consumedAt");
CREATE INDEX "PendingRegistration_expiresAt_idx" ON "PendingRegistration"("expiresAt");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
