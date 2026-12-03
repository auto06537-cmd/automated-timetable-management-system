// ชุดทดสอบนี้ตรวจ schema หรือ migration ฐานข้อมูลตามกรณีในแต่ละ test.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");

const projectRoot = join(__dirname, "..");
const migrationDir = join(__dirname, "migrations", "20261204_subject_room_rules");

// เรียก migrate deploy เพื่อเตรียมฐานข้อมูลใน test.
function runMigrateDeploy(dbPath) {
  const dbUrl = "file:" + dbPath.replaceAll("\\", "/");
  const npxBin = process.platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(npxBin, ["prisma", "migrate", "deploy"], {
    cwd: projectRoot,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
}

test("20261204_subject_room_rules applies cleanly to an existing populated DB without data loss and enforces composite FKs + CHECK + UNIQUE", () => {
  const folder = mkdtempSync(join(tmpdir(), "room-rules-migration-test-"));
  try {
    const dbPath = join(folder, "existing.db");
    const db = new DatabaseSync(dbPath);
    try {
      // Simulate an existing DB already at migration 20261203 with live timetable rows
      const priorMigrations = [
        "0000_baseline",
        "0001_paired_schedule_groups",
        "0002_admin_session",
        "0003_workspace_foundation",
        "0004_class_group_subject_requirements",
        "0005_workspace_data_scope",
        "0006_subject_year_eligibility",
        "0007_admin_workspace_selection",
        "0008_user_session_teacher_account",
        "20261129_group_calendar_rules",
        "20261130_email_password_registration",
        "20261201_phase6_publication",
        "20261202_academic_terms_and_offerings",
        "20261203_schedule_version_term_fk",
      ];
      for (const name of priorMigrations) {
        db.exec(readFileSync(join(__dirname, "migrations", name, "migration.sql"), "utf8"));
      }
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec(`
        INSERT INTO Workspace (id, name) VALUES (2, 'Workspace 2');
        INSERT INTO Subject (id, workspaceId, code, name, periodsPerWeek) VALUES
          (10, 1, 'CS101', 'Programming', 2),
          (20, 2, 'WS2-CS', 'Other WS Subject', 2);
        INSERT INTO Room (id, workspaceId, name, capacity) VALUES
          (10, 1, 'Lab 1', 40),
          (20, 2, 'WS2 Lab', 40);
        INSERT INTO Period (id, workspaceId, periodNo, startTime, endTime, isLunch) VALUES
          (10, 1, 1, '08:00', '09:00', 0);
        INSERT INTO ClassGroup (id, workspaceId, name, year) VALUES
          (10, 1, '1ชทส1', 1);
        INSERT INTO Schedule (id, workspaceId, termId, dayOfWeek, isLocked, classGroupId, subjectId, roomId, periodId)
          VALUES (10, 1, NULL, 1, 0, 10, 10, 10, 10);
      `);
      // Apply the new additive migration directly on top of the populated DB
      db.exec(readFileSync(join(migrationDir, "migration.sql"), "utf8"));

      // Verify existing data is 100% preserved
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Schedule").get().c, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM ScheduleGroup").get().c, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Subject").get().c, 2);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Room").get().c, 2);

      // Valid rule insert in workspace 1
      db.exec(`
        INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
        VALUES (1, 'SUBJECT', 'ANY_OF', 10, 10);
      `);
      // Room-side rule for the same (subjectId, roomId) can coexist cleanly
      db.exec(`
        INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
        VALUES (1, 'ROOM', 'ALLOW_ANY', 10, 10);
      `);
      // Duplicate (workspaceId, ownerType, subjectId, roomId) rejected
      assert.throws(() => {
        db.exec(`
          INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
          VALUES (1, 'SUBJECT', 'ALL_OF', 10, 10);
        `);
      }, /UNIQUE/);
      // Cross-workspace room reference rejected by composite FK
      assert.throws(() => {
        db.exec(`
          INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
          VALUES (1, 'SUBJECT', 'ANY_OF', 10, 20);
        `);
      }, /FOREIGN KEY/);
      // Cross-workspace subject reference rejected by composite FK
      assert.throws(() => {
        db.exec(`
          INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
          VALUES (1, 'ROOM', 'ALLOW_ANY', 20, 10);
        `);
      }, /FOREIGN KEY/);
      // Mismatched mode for ownerType rejected by CHECK constraint
      assert.throws(() => {
        db.exec(`
          INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
          VALUES (2, 'SUBJECT', 'ALLOW_ANY', 20, 20);
        `);
      }, /CHECK/);
      assert.throws(() => {
        db.exec(`
          INSERT INTO SubjectRoomRule (workspaceId, ownerType, mode, subjectId, roomId)
          VALUES (2, 'ROOM', 'ANY_OF', 20, 20);
        `);
      }, /CHECK/);

      assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    } finally {
      db.close();
    }

    // Also verify `prisma migrate deploy` succeeds end-to-end on a fresh SQLite DB
    const freshDbPath = join(folder, "fresh.db");
    new DatabaseSync(freshDbPath).close();
    runMigrateDeploy(freshDbPath);
    const freshDb = new DatabaseSync(freshDbPath);
    try {
      const tables = freshDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
      assert.ok(tables.includes("SubjectRoomRule"));
      assert.equal(freshDb.prepare("PRAGMA foreign_key_check").all().length, 0);
    } finally {
      freshDb.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
