-- Migration 20261202_academic_terms_and_offerings: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
-- Add multi-term AcademicTerm, SubjectOffering, TermPublication tables
-- and nullable termId isolation on Schedule, ScheduleGroup, LockedSlot, and ScheduleVersion.
-- Preserves all existing schedules, locked slots, versions, and publications with termId = NULL
-- without deleting or guessing legacy terms.

CREATE TABLE "AcademicTerm" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "workspaceId" INTEGER NOT NULL,
    "academicYear" INTEGER NOT NULL,
    "termNo" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AcademicTerm_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "AcademicTerm_workspaceId_id_key" ON "AcademicTerm"("workspaceId", "id");
CREATE UNIQUE INDEX "AcademicTerm_workspaceId_academicYear_termNo_key" ON "AcademicTerm"("workspaceId", "academicYear", "termNo");
CREATE INDEX "AcademicTerm_workspaceId_isActive_idx" ON "AcademicTerm"("workspaceId", "isActive");

CREATE TABLE "SubjectOffering" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "workspaceId" INTEGER NOT NULL,
    "termId" INTEGER NOT NULL,
    "subjectId" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "subjectType" TEXT,
    "periodsPerWeek" INTEGER,
    CONSTRAINT "SubjectOffering_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SubjectOffering_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SubjectOffering_workspaceId_subjectId_fkey" FOREIGN KEY ("workspaceId", "subjectId") REFERENCES "Subject" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SubjectOffering_workspaceId_termId_subjectId_year_key" ON "SubjectOffering"("workspaceId", "termId", "subjectId", "year");
CREATE INDEX "SubjectOffering_workspaceId_termId_year_idx" ON "SubjectOffering"("workspaceId", "termId", "year");

ALTER TABLE "ScheduleVersion" ADD COLUMN "termId" INTEGER;

CREATE TABLE "TermPublication" (
    "workspaceId" INTEGER NOT NULL,
    "termId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("workspaceId", "termId"),
    CONSTRAINT "TermPublication_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TermPublication_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TermPublication_workspaceId_versionId_fkey" FOREIGN KEY ("workspaceId", "versionId") REFERENCES "ScheduleVersion" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TermPublication_workspaceId_versionId_key" ON "TermPublication"("workspaceId", "versionId");

-- Rebuild Schedule, ScheduleGroup, and LockedSlot with nullable termId
-- so Term 1 and Term 2 drafts & locked slots are completely isolated while legacy rows stay intact (termId = NULL).
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Schedule" (
    "workspaceId" INTEGER NOT NULL DEFAULT 1,
    "termId" INTEGER,
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dayOfWeek" INTEGER NOT NULL,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "classGroupId" INTEGER NOT NULL,
    "subjectId" INTEGER NOT NULL,
    "roomId" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    "teacherId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Schedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_classGroupId_fkey" FOREIGN KEY ("workspaceId", "classGroupId") REFERENCES "ClassGroup" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_subjectId_fkey" FOREIGN KEY ("workspaceId", "subjectId") REFERENCES "Subject" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_roomId_fkey" FOREIGN KEY ("workspaceId", "roomId") REFERENCES "Room" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_periodId_fkey" FOREIGN KEY ("workspaceId", "periodId") REFERENCES "Period" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Schedule_workspaceId_teacherId_fkey" FOREIGN KEY ("workspaceId", "teacherId") REFERENCES "Teacher" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "new_Schedule" ("workspaceId", "termId", "id", "dayOfWeek", "isLocked", "classGroupId", "subjectId", "roomId", "periodId", "teacherId", "createdAt")
SELECT "workspaceId", NULL, "id", "dayOfWeek", "isLocked", "classGroupId", "subjectId", "roomId", "periodId", "teacherId", "createdAt"
FROM "Schedule";

DROP TABLE "Schedule";
ALTER TABLE "new_Schedule" RENAME TO "Schedule";

CREATE UNIQUE INDEX "Schedule_workspaceId_id_dayOfWeek_periodId_key" ON "Schedule"("workspaceId", "id", "dayOfWeek", "periodId");
CREATE UNIQUE INDEX "Schedule_dayOfWeek_roomId_periodId_termId_key" ON "Schedule"("dayOfWeek", "roomId", "periodId", "termId");
CREATE UNIQUE INDEX "Schedule_dayOfWeek_classGroupId_periodId_termId_key" ON "Schedule"("dayOfWeek", "classGroupId", "periodId", "termId");
CREATE UNIQUE INDEX "Schedule_legacy_dayOfWeek_roomId_periodId_key" ON "Schedule"("dayOfWeek", "roomId", "periodId") WHERE "termId" IS NULL;
CREATE UNIQUE INDEX "Schedule_legacy_dayOfWeek_classGroupId_periodId_key" ON "Schedule"("dayOfWeek", "classGroupId", "periodId") WHERE "termId" IS NULL;
CREATE INDEX "Schedule_workspaceId_idx" ON "Schedule"("workspaceId");
CREATE INDEX "Schedule_workspaceId_termId_idx" ON "Schedule"("workspaceId", "termId");

CREATE TABLE "new_ScheduleGroup" (
    "workspaceId" INTEGER NOT NULL DEFAULT 1,
    "termId" INTEGER,
    "scheduleId" INTEGER NOT NULL,
    "classGroupId" INTEGER NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    PRIMARY KEY ("scheduleId", "classGroupId"),
    CONSTRAINT "ScheduleGroup_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleGroup_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ScheduleGroup_workspaceId_scheduleId_dayOfWeek_periodId_fkey" FOREIGN KEY ("workspaceId", "scheduleId", "dayOfWeek", "periodId") REFERENCES "Schedule" ("workspaceId", "id", "dayOfWeek", "periodId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ScheduleGroup_workspaceId_classGroupId_fkey" FOREIGN KEY ("workspaceId", "classGroupId") REFERENCES "ClassGroup" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "new_ScheduleGroup" ("workspaceId", "termId", "scheduleId", "classGroupId", "dayOfWeek", "periodId")
SELECT "workspaceId", NULL, "scheduleId", "classGroupId", "dayOfWeek", "periodId"
FROM "ScheduleGroup";

DROP TABLE "ScheduleGroup";
ALTER TABLE "new_ScheduleGroup" RENAME TO "ScheduleGroup";

CREATE UNIQUE INDEX "ScheduleGroup_dayOfWeek_classGroupId_periodId_termId_key" ON "ScheduleGroup"("dayOfWeek", "classGroupId", "periodId", "termId");
CREATE UNIQUE INDEX "ScheduleGroup_legacy_dayOfWeek_classGroupId_periodId_key" ON "ScheduleGroup"("dayOfWeek", "classGroupId", "periodId") WHERE "termId" IS NULL;
CREATE INDEX "ScheduleGroup_workspaceId_idx" ON "ScheduleGroup"("workspaceId");
CREATE INDEX "ScheduleGroup_workspaceId_termId_idx" ON "ScheduleGroup"("workspaceId", "termId");

CREATE TRIGGER "Schedule_insert_primary_group"
AFTER INSERT ON "Schedule"
BEGIN
  INSERT INTO "ScheduleGroup" ("workspaceId", "termId", "scheduleId", "classGroupId", "dayOfWeek", "periodId")
    VALUES (NEW."workspaceId", NEW."termId", NEW."id", NEW."classGroupId", NEW."dayOfWeek", NEW."periodId");
END;

CREATE TRIGGER "Schedule_update_primary_group"
AFTER UPDATE OF "classGroupId" ON "Schedule"
WHEN OLD."classGroupId" <> NEW."classGroupId"
BEGIN
  DELETE FROM "ScheduleGroup" WHERE "scheduleId" = NEW."id" AND "classGroupId" = OLD."classGroupId";
  INSERT INTO "ScheduleGroup" ("workspaceId", "termId", "scheduleId", "classGroupId", "dayOfWeek", "periodId")
    VALUES (NEW."workspaceId", NEW."termId", NEW."id", NEW."classGroupId", NEW."dayOfWeek", NEW."periodId")
    ON CONFLICT ("scheduleId", "classGroupId") DO NOTHING;
END;

CREATE TABLE "new_LockedSlot" (
    "workspaceId" INTEGER NOT NULL DEFAULT 1,
    "termId" INTEGER,
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "dayOfWeek" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "classGroupId" INTEGER NOT NULL,
    "subjectId" INTEGER,
    "periodId" INTEGER NOT NULL,
    CONSTRAINT "LockedSlot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LockedSlot_workspaceId_termId_fkey" FOREIGN KEY ("workspaceId", "termId") REFERENCES "AcademicTerm" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LockedSlot_workspaceId_classGroupId_fkey" FOREIGN KEY ("workspaceId", "classGroupId") REFERENCES "ClassGroup" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LockedSlot_workspaceId_subjectId_fkey" FOREIGN KEY ("workspaceId", "subjectId") REFERENCES "Subject" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "LockedSlot_workspaceId_periodId_fkey" FOREIGN KEY ("workspaceId", "periodId") REFERENCES "Period" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "new_LockedSlot" ("workspaceId", "termId", "id", "dayOfWeek", "label", "classGroupId", "subjectId", "periodId")
SELECT "workspaceId", NULL, "id", "dayOfWeek", "label", "classGroupId", "subjectId", "periodId"
FROM "LockedSlot";

DROP TABLE "LockedSlot";
ALTER TABLE "new_LockedSlot" RENAME TO "LockedSlot";

CREATE UNIQUE INDEX "LockedSlot_dayOfWeek_classGroupId_periodId_termId_key" ON "LockedSlot"("dayOfWeek", "classGroupId", "periodId", "termId");
CREATE UNIQUE INDEX "LockedSlot_legacy_dayOfWeek_classGroupId_periodId_key" ON "LockedSlot"("dayOfWeek", "classGroupId", "periodId") WHERE "termId" IS NULL;
CREATE INDEX "LockedSlot_workspaceId_idx" ON "LockedSlot"("workspaceId");
CREATE INDEX "LockedSlot_workspaceId_termId_idx" ON "LockedSlot"("workspaceId", "termId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
