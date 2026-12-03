-- Migration 20261204_subject_room_rules: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
-- Additive migration: SubjectRoomRule for subject-side and room-side room locking
-- Safe for existing databases: creates a new table only, does not modify or drop existing data.

CREATE TABLE "SubjectRoomRule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "workspaceId" INTEGER NOT NULL DEFAULT 1,
    "ownerType" TEXT NOT NULL CHECK ("ownerType" IN ('SUBJECT', 'ROOM')),
    "mode" TEXT NOT NULL CHECK (
        ("ownerType" = 'SUBJECT' AND "mode" IN ('ANY_OF', 'ALL_OF')) OR
        ("ownerType" = 'ROOM' AND "mode" IN ('ALLOW_ANY', 'REQUIRE_ALL'))
    ),
    "subjectId" INTEGER NOT NULL,
    "roomId" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SubjectRoomRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SubjectRoomRule_workspaceId_subjectId_fkey" FOREIGN KEY ("workspaceId", "subjectId") REFERENCES "Subject" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SubjectRoomRule_workspaceId_roomId_fkey" FOREIGN KEY ("workspaceId", "roomId") REFERENCES "Room" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SubjectRoomRule_workspaceId_ownerType_subjectId_roomId_key"
    ON "SubjectRoomRule"("workspaceId", "ownerType", "subjectId", "roomId");

CREATE INDEX "SubjectRoomRule_workspaceId_ownerType_subjectId_idx"
    ON "SubjectRoomRule"("workspaceId", "ownerType", "subjectId");

CREATE INDEX "SubjectRoomRule_workspaceId_ownerType_roomId_idx"
    ON "SubjectRoomRule"("workspaceId", "ownerType", "roomId");
