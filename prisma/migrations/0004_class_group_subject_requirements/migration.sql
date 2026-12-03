-- Migration 0004_class_group_subject_requirements: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
CREATE TABLE "ClassGroupSubject" (
    "classGroupId" INTEGER NOT NULL,
    "subjectId" INTEGER NOT NULL,
    "periodsPerWeek" INTEGER NOT NULL CHECK (typeof("periodsPerWeek") = 'integer' AND "periodsPerWeek" BETWEEN 1 AND 2147483647),
    PRIMARY KEY ("classGroupId", "subjectId"),
    CONSTRAINT "ClassGroupSubject_classGroupId_fkey" FOREIGN KEY ("classGroupId") REFERENCES "ClassGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ClassGroupSubject_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "ClassGroupSubject_subjectId_idx" ON "ClassGroupSubject"("subjectId");
