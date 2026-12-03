-- Migration 0006_subject_year_eligibility: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
CREATE TABLE "SubjectYear" (
    "workspaceId" INTEGER NOT NULL DEFAULT 1,
    "subjectId" INTEGER NOT NULL,
    "year" INTEGER NOT NULL CHECK ("year" IN (1, 2, 3)),
    PRIMARY KEY ("subjectId", "year"),
    CONSTRAINT "SubjectYear_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SubjectYear_workspaceId_subjectId_fkey" FOREIGN KEY ("workspaceId", "subjectId") REFERENCES "Subject" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SubjectYear_workspaceId_idx" ON "SubjectYear"("workspaceId");
