// ชุดทดสอบนี้ตรวจ schema หรือ migration ฐานข้อมูลตามกรณีในแต่ละ test.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

// เตรียม helper apply เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
function apply(db, name) {
  db.exec(readFileSync(join(__dirname, "migrations", name, "migration.sql"), "utf8"));
}

// สร้างข้อมูลเดิมก่อน migration เพื่อยืนยันว่าข้อมูลยังคงอยู่.
function preexistingData(db) {
  for (const migration of ["0000_baseline", "0001_paired_schedule_groups", "0002_admin_session"]) apply(db, migration);
  db.exec(`
    INSERT INTO Admin (id, username, password) VALUES (4, 'test-admin', 'fixture');
    INSERT INTO AdminSession (tokenHash, adminId, expiresAt) VALUES ('fixture', 4, '2099-01-01');
    INSERT INTO Teacher (id, code, name) VALUES (5, 'T01', 'ครูทดสอบ');
    INSERT INTO Subject (id, code, name, periodsPerWeek, isCommon, pairedMode) VALUES (8, 'S01', 'ภาษาไทย', 2, 1, 'SHARED_ROOM');
    INSERT INTO TeacherSubject (teacherId, subjectId) VALUES (5, 8);
    INSERT INTO Room (id, name) VALUES (11, 'ห้องทดสอบ');
    INSERT INTO Period (id, periodNo, startTime, endTime) VALUES (17, 1, '08:00', '09:00');
    INSERT INTO ClassGroup (id, name) VALUES (21, 'A'), (22, 'B');
    INSERT INTO Schedule (id, dayOfWeek, classGroupId, subjectId, roomId, periodId, teacherId) VALUES (30, 1, 21, 8, 11, 17, 5);
    INSERT INTO ScheduleGroup (scheduleId, dayOfWeek, classGroupId, periodId) VALUES (30, 1, 22, 17);
  `);
}

test("workspace migration keeps legacy teacher, timetable, shared lessons and admin session unchanged", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  preexistingData(db);
  const queries = [
    "SELECT * FROM Teacher", "SELECT * FROM Subject", "SELECT * FROM TeacherSubject",
    "SELECT * FROM Schedule", "SELECT * FROM ScheduleGroup ORDER BY classGroupId",
    "SELECT * FROM Admin", "SELECT * FROM AdminSession",
  ];
  const before = queries.map(sql => db.prepare(sql).all());
  apply(db, "0003_workspace_foundation");
  assert.deepEqual(queries.map(sql => db.prepare(sql).all()), before);
  assert.equal(db.prepare("SELECT count(*) AS total FROM Workspace WHERE legacyKey = 'legacy' AND createdBy IS NULL").get().total, 1);
  assert.equal(db.prepare("SELECT count(*) AS total FROM WorkspaceMember").get().total, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("workspace metadata checks account and membership references and invitation lifecycle", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  apply(db, "0003_workspace_foundation");
  db.exec(`
    INSERT INTO UserAccount (id, googleSubject, email) VALUES (4, 'oidc-4', 'owner@example.test'), (5, 'oidc-5', 'viewer@example.test');
    INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'term A', 4), (3, 'term B', 5);
    INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 4, 'OWNER'), (3, 5, 'OWNER');
  `);
  assert.throws(() => db.exec("INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 5, 'ADMIN')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (99, 5, 'VIEWER')"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 4, 'VIEWER')"), /UNIQUE/);
  const base = "INSERT INTO WorkspaceInvitation (workspaceId, email, role, tokenHash, invitedBy, expiresAt) VALUES";
  assert.throws(() => db.exec(base + " (2, 'viewer@example.test', 'OWNER', 'owner-token', 4, '2099-01-01')"), /CHECK/);
  db.exec(base + " (2, 'viewer@example.test', 'VIEWER', 'fixture-hash', 4, '2099-01-01')");
  assert.throws(() => db.exec("UPDATE WorkspaceInvitation SET status='ACCEPTED'"), /CHECK/);
  db.exec("UPDATE WorkspaceInvitation SET status='ACCEPTED', acceptedAt=CURRENT_TIMESTAMP, acceptedByUserId=5");
  assert.equal(db.prepare("SELECT acceptedByUserId FROM WorkspaceInvitation").get().acceptedByUserId, 5);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("per-group subjects are opt-in and reject duplicate, fractional and orphaned rules", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  preexistingData(db);
  apply(db, "0003_workspace_foundation");
  const before = db.prepare("SELECT * FROM ScheduleGroup ORDER BY classGroupId").all();
  apply(db, "0004_class_group_subject_requirements");
  assert.deepEqual(db.prepare("SELECT * FROM ScheduleGroup ORDER BY classGroupId").all(), before);
  assert.equal(db.prepare("SELECT count(*) AS total FROM ClassGroupSubject").get().total, 0);
  assert.throws(() => db.exec("INSERT INTO ClassGroupSubject VALUES (21,8,1.5)"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO ClassGroupSubject VALUES (99,8,1)"), /FOREIGN KEY/);
  db.exec("INSERT INTO ClassGroupSubject VALUES (21,8,2), (22,8,3)");
  assert.throws(() => db.exec("INSERT INTO ClassGroupSubject VALUES (21,8,3)"), /UNIQUE/);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("0008 migration adds UserSession and TeacherAccount, preserves legacy data, and rejects cross-workspace teacher links", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  preexistingData(db);
  for (const name of [
    "0003_workspace_foundation",
    "0004_class_group_subject_requirements",
    "0005_workspace_data_scope",
    "0006_subject_year_eligibility",
    "0007_admin_workspace_selection",
  ]) apply(db, name);

  const queries = [
    "SELECT * FROM Teacher",
    "SELECT * FROM Subject",
    "SELECT * FROM TeacherSubject",
    "SELECT * FROM Schedule",
    "SELECT * FROM ScheduleGroup ORDER BY classGroupId",
    "SELECT * FROM Admin",
    "SELECT * FROM AdminSession",
    "SELECT * FROM Workspace",
  ];
  const before = queries.map(sql => db.prepare(sql).all());

  apply(db, "0008_user_session_teacher_account");
  assert.deepEqual(queries.map(sql => db.prepare(sql).all()), before);

  const validHash = "a".repeat(64);
  db.exec(`
    INSERT INTO UserAccount (id, googleSubject, email, displayName) VALUES
      (10, 'sub-10', 'teacher1@example.test', 'ครู 1'),
      (11, 'sub-11', 'teacher2@example.test', 'ครู 2');
    INSERT INTO Workspace (id, name) VALUES (2, 'เทอม 2');
    INSERT INTO Teacher (workspaceId, id, code, name) VALUES (2, 6, 'T02', 'ครูชุดสอง');
  `);

  // UserSession rejects non-hash or wrong-length tokens and unknown users.
  assert.throws(
    () => db.exec("INSERT INTO UserSession (tokenHash, userId, expiresAt) VALUES ('raw-token', 10, '2099-01-01')"),
    /CHECK/,
  );
  assert.throws(
    () => db.exec(`INSERT INTO UserSession (tokenHash, userId, expiresAt) VALUES ('${"Z".repeat(64)}', 10, '2099-01-01')`),
    /CHECK/,
  );
  assert.throws(
    () => db.exec(`INSERT INTO UserSession (tokenHash, userId, expiresAt) VALUES ('${validHash}', 999, '2099-01-01')`),
    /FOREIGN KEY/,
  );
  db.exec(`INSERT INTO UserSession (tokenHash, userId, activeWorkspaceId, expiresAt) VALUES ('${validHash}', 10, 2, '2099-01-01')`);

  // TeacherAccount allows same-workspace link and rejects cross-workspace teacherId or duplicate user in same workspace.
  db.exec("INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (1, 5, 10)");
  db.exec("INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (2, 6, 10)");
  assert.throws(
    () => db.exec("INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (2, 5, 11)"),
    /FOREIGN KEY/,
  );
  assert.throws(
    () => db.exec("INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (1, 6, 11)"),
    /FOREIGN KEY/,
  );
  db.exec("INSERT INTO Teacher (workspaceId, id, code, name) VALUES (1, 7, 'T03', 'ครูอีกคน')");
  assert.throws(
    () => db.exec("INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (1, 7, 10)"),
    /UNIQUE/,
  );

  // Deleting an empty workspace clears UserSession.activeWorkspaceId.
  db.exec("DELETE FROM TeacherAccount WHERE workspaceId = 2");
  db.exec("DELETE FROM Teacher WHERE workspaceId = 2");
  db.exec("DELETE FROM Workspace WHERE id = 2");
  assert.equal(db.prepare(`SELECT activeWorkspaceId FROM UserSession WHERE tokenHash = '${validHash}'`).get().activeWorkspaceId, null);

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("20261130 email_password_registration preserves Google/Admin accounts and enforces single auth method", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  preexistingData(db);
  for (const name of [
    "0003_workspace_foundation",
    "0004_class_group_subject_requirements",
    "0005_workspace_data_scope",
    "0006_subject_year_eligibility",
    "0007_admin_workspace_selection",
    "0008_user_session_teacher_account",
    "20261129_group_calendar_rules",
  ]) apply(db, name);

  db.exec(`
    INSERT INTO UserAccount (id, googleSubject, email, displayName) VALUES (10, 'sub-google-10', 'google@school.test', 'Google User');
    INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุด Google', 10);
    INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 10, 'OWNER');
    INSERT INTO UserSession (tokenHash, userId, activeWorkspaceId, expiresAt) VALUES ('${"b".repeat(64)}', 10, 2, '2099-01-01');
  `);

  const adminBefore = db.prepare("SELECT * FROM Admin").all();
  const adminSessBefore = db.prepare("SELECT * FROM AdminSession").all();
  const memberBefore = db.prepare("SELECT * FROM WorkspaceMember").all();

  apply(db, "20261130_email_password_registration");

  assert.deepEqual(db.prepare("SELECT * FROM Admin").all(), adminBefore);
  assert.deepEqual(db.prepare("SELECT * FROM AdminSession").all(), adminSessBefore);
  assert.deepEqual(db.prepare("SELECT * FROM WorkspaceMember").all(), memberBefore);

  const migratedGoogle = db.prepare("SELECT * FROM UserAccount WHERE id = 10").get();
  assert.equal(migratedGoogle.googleSubject, "sub-google-10");
  assert.equal(migratedGoogle.email, "google@school.test");
  assert.equal(migratedGoogle.passwordHash, null);
  assert.equal(migratedGoogle.emailVerifiedAt, migratedGoogle.createdAt);

  // Email+password account works with googleSubject=NULL and emailVerifiedAt=NULL.
  db.exec("INSERT INTO UserAccount (id, googleSubject, email, passwordHash, emailVerifiedAt, displayName) VALUES (11, NULL, 'pw@school.test', '$2b$10$hash', NULL, 'PW User')");

  // DB rejects account with neither auth method or with both Google and password simultaneously.
  assert.throws(
    () => db.exec("INSERT INTO UserAccount (googleSubject, email, passwordHash) VALUES (NULL, 'none@school.test', NULL)"),
    /CHECK/,
  );
  assert.throws(
    () => db.exec("INSERT INTO UserAccount (googleSubject, email, passwordHash) VALUES ('sub-both', 'both@school.test', '$2b$10$hash')"),
    /CHECK/,
  );
  assert.throws(
    () => db.exec("INSERT INTO UserAccount (googleSubject, email, passwordHash) VALUES (NULL, 'google@school.test', '$2b$10$hash')"),
    /UNIQUE/,
  );

  // PendingRegistration enforces 64-char hex tokenHash and stores no password.
  assert.throws(
    () => db.exec("INSERT INTO PendingRegistration (email, tokenHash, expiresAt) VALUES ('p@school.test', 'raw-token', '2099-01-01')"),
    /CHECK/,
  );
  db.exec(`INSERT INTO PendingRegistration (email, tokenHash, expiresAt) VALUES ('p@school.test', '${"c".repeat(64)}', '2099-01-01')`);
  const pendingCols = db.prepare("PRAGMA table_info(PendingRegistration)").all().map(c => c.name);
  assert.equal(pendingCols.includes("passwordHash"), false);

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("20261201 phase6_publication preserves legacy schedules/shared lessons/teacher accounts and enforces cross-workspace FKs", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  preexistingData(db);
  for (const name of [
    "0003_workspace_foundation",
    "0004_class_group_subject_requirements",
    "0005_workspace_data_scope",
    "0006_subject_year_eligibility",
    "0007_admin_workspace_selection",
    "0008_user_session_teacher_account",
    "20261129_group_calendar_rules",
    "20261130_email_password_registration",
  ]) apply(db, name);

  db.exec(`
    INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName) VALUES
      (10, 'sub-10', 'owner@school.test', CURRENT_TIMESTAMP, 'Owner'),
      (11, 'sub-11', 'teacher@school.test', CURRENT_TIMESTAMP, 'Teacher');
    INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดงานสอง', 10);
    INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES (1, 5, 11);
  `);

  const beforeSchedule = db.prepare("SELECT * FROM Schedule ORDER BY id").all();
  const beforeShared = db.prepare("SELECT * FROM ScheduleGroup ORDER BY scheduleId, classGroupId").all();
  const beforeTeacherAcc = db.prepare("SELECT * FROM TeacherAccount").all();
  const beforeAdminSess = db.prepare("SELECT * FROM AdminSession").all();

  apply(db, "20261201_phase6_publication");

  assert.deepEqual(db.prepare("SELECT * FROM Schedule ORDER BY id").all(), beforeSchedule);
  assert.deepEqual(db.prepare("SELECT * FROM ScheduleGroup ORDER BY scheduleId, classGroupId").all(), beforeShared);
  assert.deepEqual(db.prepare("SELECT * FROM TeacherAccount").all(), beforeTeacherAcc);
  assert.deepEqual(db.prepare("SELECT * FROM AdminSession").all(), beforeAdminSess);

  const hash = "a".repeat(64);
  db.exec(`
    INSERT INTO ScheduleVersion (id, workspaceId, versionNo, createdByAdminId, publishedByAdminId, publishedAt, contentHash, validationSummary)
      VALUES (1, 1, 1, 4, 4, CURRENT_TIMESTAMP, '${hash}', '{}');
    INSERT INTO ScheduleVersion (id, workspaceId, versionNo, createdByUserId, publishedByUserId, publishedAt, contentHash, validationSummary)
      VALUES (2, 2, 1, 10, 10, CURRENT_TIMESTAMP, '${hash}', '{}');
  `);

  // Cross-workspace publication pointer is rejected by composite FK.
  assert.throws(
    () => db.exec("INSERT INTO WorkspacePublication (workspaceId, versionId) VALUES (1, 2)"),
    /FOREIGN KEY/,
  );
  // Same-workspace pointer succeeds, and at most one pointer per workspace is enforced.
  db.exec("INSERT INTO WorkspacePublication (workspaceId, versionId) VALUES (1, 1)");
  db.exec(`INSERT INTO ScheduleVersion (id, workspaceId, versionNo, createdByAdminId, contentHash, validationSummary) VALUES (3, 1, 2, 4, '${hash}', '{}')`);
  assert.throws(
    () => db.exec("INSERT INTO WorkspacePublication (workspaceId, versionId) VALUES (1, 3)"),
    /UNIQUE/,
  );

  // Cross-workspace restoredFromVersionId and AuditEvent version refs are rejected by composite FK.
  assert.throws(
    () => db.exec(`INSERT INTO ScheduleVersion (workspaceId, versionNo, restoredFromVersionId, contentHash, validationSummary) VALUES (1, 3, 2, '${hash}', '{}')`),
    /FOREIGN KEY/,
  );
  assert.throws(
    () => db.exec("INSERT INTO AuditEvent (workspaceId, action, targetVersionId) VALUES (1, 'VERSION_PUBLISHED', 2)"),
    /FOREIGN KEY/,
  );
  // Invalid publish actor combination (publishedAt without actor, or both actors) rejected by CHECK.
  assert.throws(
    () => db.exec(`INSERT INTO ScheduleVersion (workspaceId, versionNo, publishedAt, contentHash, validationSummary) VALUES (1, 4, CURRENT_TIMESTAMP, '${hash}', '{}')`),
    /CHECK/,
  );
  assert.throws(
    () => db.exec(`INSERT INTO ScheduleVersion (workspaceId, versionNo, publishedByUserId, publishedByAdminId, publishedAt, contentHash, validationSummary) VALUES (1, 5, 10, 4, CURRENT_TIMESTAMP, '${hash}', '{}')`),
    /CHECK/,
  );

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
