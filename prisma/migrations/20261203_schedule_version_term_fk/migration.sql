-- Migration 20261203_schedule_version_term_fk: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
-- Attach the composite term foreign key to existing versions while retaining all snapshot records.
PRAGMA foreign_keys=OFF;
PRAGMA defer_foreign_keys=ON;

CREATE TABLE "new_ScheduleVersion" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "workspaceId" INTEGER NOT NULL,
    "termId" INTEGER,
    "versionNo" INTEGER NOT NULL CHECK ("versionNo" >= 1),
    "createdByUserId" INTEGER,
    "createdByAdminId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedByUserId" INTEGER,
    "publishedByAdminId" INTEGER,
    "publishedAt" DATETIME,
    "basedOnVersionId" INTEGER,
    "restoredFromVersionId" INTEGER,
    "contentHash" TEXT NOT NULL CHECK (length("contentHash") = 64 AND "contentHash" NOT GLOB '*[^0-9a-f]*'),
    "validationSummary" TEXT NOT NULL,
    "changeSummary" TEXT,
    CONSTRAINT "ScheduleVersion_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "UserAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_createdByAdminId_fkey" FOREIGN KEY ("createdByAdminId") REFERENCES "Admin" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "UserAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_publishedByAdminId_fkey" FOREIGN KEY ("publishedByAdminId") REFERENCES "Admin" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_workspaceId_basedOnVersionId_fkey" FOREIGN KEY ("workspaceId", "basedOnVersionId") REFERENCES "ScheduleVersion" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_workspaceId_restoredFromVersionId_fkey" FOREIGN KEY ("workspaceId", "restoredFromVersionId") REFERENCES "ScheduleVersion" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleVersion_publish_actor_check" CHECK (
        ("publishedAt" IS NULL AND "publishedByUserId" IS NULL AND "publishedByAdminId" IS NULL)
        OR ("publishedAt" IS NOT NULL AND (
            ("publishedByUserId" IS NOT NULL AND "publishedByAdminId" IS NULL)
            OR ("publishedByUserId" IS NULL AND "publishedByAdminId" IS NOT NULL)
        ))
    )
);
INSERT INTO "new_ScheduleVersion" ("id", "workspaceId", "termId", "versionNo", "createdByUserId", "createdByAdminId", "createdAt", "publishedByUserId", "publishedByAdminId", "publishedAt", "basedOnVersionId", "restoredFromVersionId", "contentHash", "validationSummary", "changeSummary")
SELECT "id", "workspaceId", "termId", "versionNo", "createdByUserId", "createdByAdminId", "createdAt", "publishedByUserId", "publishedByAdminId", "publishedAt", "basedOnVersionId", "restoredFromVersionId", "contentHash", "validationSummary", "changeSummary" FROM "ScheduleVersion";
DROP TABLE "ScheduleVersion";
ALTER TABLE "new_ScheduleVersion" RENAME TO "ScheduleVersion";

CREATE UNIQUE INDEX "ScheduleVersion_workspaceId_id_key" ON "ScheduleVersion"("workspaceId", "id");
CREATE UNIQUE INDEX "ScheduleVersion_workspaceId_versionNo_key" ON "ScheduleVersion"("workspaceId", "versionNo");
CREATE INDEX "ScheduleVersion_workspaceId_publishedAt_idx" ON "ScheduleVersion"("workspaceId", "publishedAt");

PRAGMA defer_foreign_keys=OFF;
PRAGMA foreign_keys=ON;
