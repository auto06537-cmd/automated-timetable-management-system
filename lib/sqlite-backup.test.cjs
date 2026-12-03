// ชุดทดสอบนี้ตรวจการทำงานของ lib/sqlite-backup.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

const projectRoot = resolve(__dirname, "..");
const migrations = [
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
];

// แปลง TypeScript module เป็น CommonJS สำหรับโหลดใน test.
function transpile(relPath, modules) {
  const source = readFileSync(join(projectRoot, relPath), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported = {};
  new Function("exports", "require", output)(exported, name => {
    if (name in modules) return modules[name];
    return require(name);
  });
  return exported;
}

test("SQLite backup via VACUUM INTO restores into a clean file with intact FKs, shared lessons, and readable published snapshot", async t => {
  const folder = mkdtempSync(join(tmpdir(), "phase8-backup-drill-"));
  const sourceDb = join(folder, "source.db");
  const backupDb = join(folder, "backup.sqlite");
  const restoredDb = join(folder, "restored.db");

  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  // Seed a mock DB in WAL mode with schedules, a shared lesson, TeacherAccount, and a published version
  const sqlite = new DatabaseSync(sourceDb);
  try {
    sqlite.exec("PRAGMA journal_mode = WAL;");
    for (const m of migrations) {
      sqlite.exec(readFileSync(join(projectRoot, "prisma/migrations", m, "migration.sql"), "utf8"));
    }
    sqlite.exec(`
      INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName) VALUES
        (10, 'sub-owner', 'owner@drill.test', CURRENT_TIMESTAMP, 'Owner'),
        (20, 'sub-t1', 't1@drill.test', CURRENT_TIMESTAMP, 'ครูสมชาย');
      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดซ้อมกู้คืน', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 10, 'OWNER');
      INSERT INTO Teacher (workspaceId, id, code, name) VALUES (2, 101, 'T101', 'ครูสมชาย'), (2, 102, 'T102', 'ครูสมหญิง');
      INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES (2, 20, 101);
      INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES (2, 101, 'ปวช.1/1', 1), (2, 102, 'ปวช.1/2', 1);
      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES (2, 101, 'MATH101', 'คณิตศาสตร์', 1), (2, 102, 'ENG101', 'ภาษาอังกฤษ', 1);
      INSERT INTO Room (workspaceId, id, name) VALUES (2, 101, 'ห้อง 101'), (2, 102, 'ห้อง 102');
      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES (2, 101, 1, '08:00', '09:00', 0), (2, 102, 2, '09:00', '10:00', 0);
      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES
        (2, 101, 101, 101, 101, 101, 1, 101, 0),
        (2, 102, 101, 102, 102, 102, 1, 102, 0),
        (2, 103, 102, 102, 102, 101, 2, 101, 0);
      INSERT INTO ScheduleGroup (workspaceId, scheduleId, classGroupId, dayOfWeek, periodId) VALUES (2, 101, 102, 1, 101);
    `);
  } finally {
    sqlite.close();
  }

  // Publish version 1 via real publication engine on source DB
  const groupReqs = transpile("lib/group-subject-requirements.ts", {});
  const roomRules = transpile("lib/room-rules.ts", {});
  const schoolCal = transpile("lib/school-calendar.ts", {});
  const schedData = transpile("app/api/schedules/data.ts", {});
  const validation = transpile("app/api/validate/validation.ts", {
    "@/lib/group-subject-requirements": groupReqs,
    "@/lib/room-rules": roomRules,
    "@/lib/school-calendar": schoolCal,
    "../schedules/data": schedData,
  });
  const publication = transpile("lib/publication.ts", {
    "@/app/api/validate/validation": validation,
  });
  const backupLib = transpile("lib/sqlite-backup.ts", {});

  const srcPrisma = new PrismaClient({ datasources: { db: { url: "file:" + sourceDb.replaceAll("\\", "/") } } });
  let publishedVersionId;
  try {
    const draft = await publication.createDraftVersion(srcPrisma, 2, { kind: "user", id: 10 }, { changeSummary: "ซ้อมกู้คืน v1" });
    const pub = await publication.publishDraftVersion(srcPrisma, 2, { kind: "user", id: 10 }, {
      versionId: draft.version.id,
      expectedPublishedVersionId: null,
    });
    publishedVersionId = pub.publishedVersionId;
  } finally {
    await srcPrisma.$disconnect();
  }

  // Run backup -> restore into brand-new file -> verify integrity, FKs, and row counts
  const srcCheck = backupLib.verifySqliteDatabase(sourceDb);
  const backupRes = backupLib.backupSqliteDatabase(sourceDb, backupDb);
  assert.ok(backupRes.sizeBytes > 0);
  assert.ok(backupRes.backupMs >= 0);

  const restoreRes = backupLib.restoreSqliteDatabase(backupDb, restoredDb);
  assert.equal(restoreRes.verification.integrityCheck, "ok");
  assert.equal(restoreRes.verification.foreignKeyViolations, 0);
  assert.deepEqual(restoreRes.verification.counts, srcCheck.counts);
  assert.equal(restoreRes.verification.counts.schedules, 3);
  assert.equal(restoreRes.verification.counts.scheduleGroups, 4);
  assert.equal(restoreRes.verification.counts.sharedLessonGroups, 1);
  assert.equal(restoreRes.verification.counts.workspacePublications, 1);
  assert.equal(restoreRes.verification.activePublications[0].versionId, publishedVersionId);

  // Open the restored DB with PrismaClient and confirm published timetable & teacher schedule are readable
  const restoredPrisma = new PrismaClient({ datasources: { db: { url: "file:" + restoredDb.replaceAll("\\", "/") } } });
  try {
    const pubRead = await publication.getPublishedTimetable(restoredPrisma, 2);
    assert.equal(pubRead.published, true);
    assert.equal(pubRead.version.id, publishedVersionId);
    assert.equal(pubRead.entries.length, 3);
    const shared = pubRead.entries.find(e => e.subjectCode === "MATH101");
    assert.deepEqual(shared.groups.map(g => g.classGroupName), ["ปวช.1/1", "ปวช.1/2"]);

    const teacherRead = await publication.getTeacherPublishedTimetable(restoredPrisma, 2, 101);
    assert.equal(teacherRead.published, true);
    assert.equal(teacherRead.total, 1);
    assert.equal(teacherRead.schedules[0].teacherName, "ครูสมชาย");
  } finally {
    await restoredPrisma.$disconnect();
  }
});
