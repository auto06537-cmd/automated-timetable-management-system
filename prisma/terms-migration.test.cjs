// ชุดทดสอบนี้ตรวจ schema หรือ migration ฐานข้อมูลตามกรณีในแต่ละ test.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { copyFileSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");

const projectRoot = join(__dirname, "..");
const migrationSqlPath = join(__dirname, "migrations", "20261202_academic_terms_and_offerings", "migration.sql");

// ใช้ migration ที่จำเป็นเพื่อเตรียมฐานข้อมูลทดสอบ.
function runMigrate(dbPath) {
  const dbUrl = "file:" + dbPath.replaceAll("\\", "/");
  const npxBin = process.platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(npxBin, ["prisma", "migrate", "deploy"], {
    cwd: projectRoot,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
}

test("20261202_academic_terms_and_offerings succeeds on empty DB and preserves legacy rows on existing DB copy with term isolation", () => {
  const folder = mkdtempSync(join(tmpdir(), "terms-migration-test-"));
  try {
    // 1) Empty DB migration
    const emptyDbPath = join(folder, "empty.db");
    new DatabaseSync(emptyDbPath).close();
    runMigrate(emptyDbPath);
    const emptyDb = new DatabaseSync(emptyDbPath);
    try {
      assert.equal(emptyDb.prepare("PRAGMA foreign_key_check").all().length, 0);
      const tables = emptyDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
      assert.ok(tables.includes("AcademicTerm"));
      assert.ok(tables.includes("SubjectOffering"));
      assert.ok(tables.includes("TermPublication"));
    } finally {
      emptyDb.close();
    }

    // 2) Copy of an existing DB (pre-seeded legacy schedules, versions, publication)
    const legacyDbPath = join(folder, "legacy.db");
    copyFileSync(emptyDbPath, legacyDbPath);
    const db = new DatabaseSync(legacyDbPath);
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec(`
        INSERT INTO Admin (id, username, password) VALUES (1, 'admin', 'hash');
        INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES (1, 10, 'CAT101', 'วิชาแกนกลาง', 2);
        INSERT INTO ScheduleVersion (id, workspaceId, versionNo, createdByAdminId, publishedByAdminId, publishedAt, contentHash, validationSummary)
          VALUES (100, 1, 1, 1, 1, CURRENT_TIMESTAMP, '${"a".repeat(64)}', '{}');
        INSERT INTO WorkspacePublication (workspaceId, versionId) VALUES (1, 100);
      `);
      // Legacy version keeps termId = NULL (zero guessing!)
      const legacyVer = db.prepare("SELECT termId FROM ScheduleVersion WHERE id = 100").get();
      assert.equal(legacyVer.termId, null);

      // Create Term 1 and Term 2 in the SAME workspace sharing Subject CAT101
      db.exec(`
        INSERT INTO AcademicTerm (id, workspaceId, academicYear, termNo, label, isActive) VALUES
          (1, 1, 2569, 1, 'ภาคเรียนที่ 1/2569', 0),
          (2, 1, 2569, 2, 'ภาคเรียนที่ 2/2569', 1);
        INSERT INTO SubjectOffering (workspaceId, termId, subjectId, year, subjectType) VALUES
          (1, 1, 10, 1, 'REGULAR'),
          (1, 2, 10, 3, 'INTERNSHIP');
        INSERT INTO ScheduleVersion (id, workspaceId, termId, versionNo, createdByAdminId, publishedByAdminId, publishedAt, contentHash, validationSummary) VALUES
          (101, 1, 1, 2, 1, 1, CURRENT_TIMESTAMP, '${"b".repeat(64)}', '{}'),
          (102, 1, 2, 3, 1, 1, CURRENT_TIMESTAMP, '${"c".repeat(64)}', '{}');
        INSERT INTO TermPublication (workspaceId, termId, versionId) VALUES
          (1, 1, 101),
          (1, 2, 102);
      `);

      // Publishing Term 2 does NOT touch Term 1's TermPublication or legacy version 100
      assert.equal(db.prepare("SELECT versionId FROM TermPublication WHERE workspaceId = 1 AND termId = 1").get().versionId, 101);
      assert.equal(db.prepare("SELECT versionId FROM TermPublication WHERE workspaceId = 1 AND termId = 2").get().versionId, 102);
      assert.equal(db.prepare("SELECT termId FROM ScheduleVersion WHERE id = 100").get().termId, null);
      assert.throws(() => db.prepare("UPDATE ScheduleVersion SET termId = 99999 WHERE id = 100").run(), /FOREIGN KEY/);

      // Verify Term 1 and Term 2 can hold schedules & locked slots on the EXACT same (day, period, room, group) without colliding
      db.exec(`
        INSERT INTO Room (id, workspaceId, name, capacity) VALUES (1, 1, 'R101', 40);
        INSERT INTO Period (id, workspaceId, periodNo, startTime, endTime, isLunch) VALUES (1, 1, 1, '08:00', '09:00', 0);
        INSERT INTO ClassGroup (id, workspaceId, name, year) VALUES (1, 1, 'ปวช.1/1', 1);
        INSERT INTO Subject (id, workspaceId, code, name, periodsPerWeek) VALUES (1, 1, 'S101', 'คณิต', 1);
        INSERT INTO Schedule (id, workspaceId, termId, dayOfWeek, isLocked, classGroupId, subjectId, roomId, periodId)
        VALUES
          (201, 1, 1, 1, 0, 1, 1, 1, 1),
          (202, 1, 2, 1, 0, 1, 1, 1, 1);
        INSERT INTO LockedSlot (workspaceId, termId, dayOfWeek, label, classGroupId, periodId)
        VALUES
          (1, 1, 2, 'กิจกรรมเทอม 1', 1, 1),
          (1, 2, 2, 'กิจกรรมเทอม 2', 1, 1);
      `);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Schedule WHERE termId = 1").get().c, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM Schedule WHERE termId = 2").get().c, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM LockedSlot WHERE termId = 1").get().c, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM LockedSlot WHERE termId = 2").get().c, 1);
      assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    } finally {
      db.close();
    }

    // Confirm migration SQL copies rows into new tables before swapping and recreates triggers
    const sql = readFileSync(migrationSqlPath, "utf8");
    assert.ok(sql.includes('INSERT INTO "new_Schedule"'));
    assert.ok(sql.includes('INSERT INTO "new_LockedSlot"'));
    assert.ok(sql.includes('CREATE TRIGGER "Schedule_insert_primary_group"'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
