/**
 * Repeatable SQLite Backup & Restore Drill (mock DB only — never touches production DB).
 * Usage: node scripts/sqlite-backup-drill.cjs
 */
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, dirname, join, resolve } = require("node:path");
const { performance } = require("node:perf_hooks");
const { DatabaseSync } = require("node:sqlite");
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
];

// ดำเนินขั้นตอน transpile ของสคริปต์ตรวจระบบหรือ benchmark.
function transpile(relPath, modules = {}) {
  const source = readFileSync(join(projectRoot, relPath), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported = {};
  new Function("exports", "require", output)(exported, name => (name in modules ? modules[name] : require(name)));
  return exported;
}

(async () => {
  const folder = mkdtempSync(join(tmpdir(), "p8-restore-drill-"));
  const sourceDb = join(folder, "mock-school.db");
  const backupDb = join(folder, "mock-school-backup.sqlite");
  const restoredDb = join(folder, "mock-school-restored.db");

  try {
    const db = new DatabaseSync(sourceDb);
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      for (const m of migrations) {
        db.exec(readFileSync(join(projectRoot, "prisma/migrations", m, "migration.sql"), "utf8"));
      }
      db.exec(`
        INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName) VALUES
          (10, 'sub-owner', 'owner@drill.local', CURRENT_TIMESTAMP, 'Owner'),
          (20, 'sub-t1', 'teacher1@drill.local', CURRENT_TIMESTAMP, 'ครูสมชาย');
        INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'วิทยาลัยจำลอง ภาคเรียน 1/2569', 10);
        INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 10, 'OWNER');
      `);
      // Seed realistic mock volume: 8 periods, 12 rooms, 12 teachers, 8 class groups, 10 subjects, 100 schedules (20 shared)
      for (let p = 1; p <= 8; p++) {
        db.prepare("INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES (2, ?, ?, ?, ?, ?)")
          .run(100 + p, p, `${String(7 + p).padStart(2, "0")}:00`, `${String(8 + p).padStart(2, "0")}:00`, p === 5 ? 1 : 0);
      }
      for (let r = 1; r <= 12; r++) {
        db.prepare("INSERT INTO Room (workspaceId, id, name) VALUES (2, ?, ?)").run(100 + r, `ห้อง ${100 + r}`);
      }
      for (let t = 1; t <= 12; t++) {
        db.prepare("INSERT INTO Teacher (workspaceId, id, code, name) VALUES (2, ?, ?, ?)").run(100 + t, `T${String(t).padStart(3, "0")}`, `ครูคนที่ ${t}`);
      }
      db.exec("INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES (2, 20, 101);");
      for (let g = 1; g <= 8; g++) {
        db.prepare("INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES (2, ?, ?, ?)").run(100 + g, `ปวช.${((g - 1) % 3) + 1}/${g}`, ((g - 1) % 3) + 1);
      }
      for (let s = 1; s <= 10; s++) {
        db.prepare("INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES (2, ?, ?, ?, 1)").run(100 + s, `SUB${100 + s}`, `วิชาจำลอง ${s}`);
      }

      // Insert 100 valid non-conflicting schedules (including 20 shared lessons across pairs of groups)
      const teachingPeriods = [101, 102, 103, 104, 106, 107, 108];
      let schedId = 1000;
      // 20 shared lessons for pairs (101+102, 103+104, 105+106, 107+108) across 5 days x P1
      for (let day = 1; day <= 5; day++) {
        for (let pair = 0; pair < 4; pair++) {
          const g1 = 101 + pair * 2;
          const g2 = g1 + 1;
          const id = ++schedId;
          db.prepare("INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES (2, ?, ?, ?, ?, ?, ?, ?, 0)")
            .run(id, g1, 101 + pair, 101 + pair, 101 + pair, day, teachingPeriods[0]);
          db.prepare("INSERT INTO ScheduleGroup (workspaceId, scheduleId, classGroupId, dayOfWeek, periodId) VALUES (2, ?, ?, ?, ?)")
            .run(id, g2, day, teachingPeriods[0]);
        }
      }
      // 80 individual lessons (8 groups x 5 days x 2 slots P2, P3)
      for (let day = 1; day <= 5; day++) {
        for (let gIdx = 0; gIdx < 8; gIdx++) {
          for (let slotIdx = 1; slotIdx <= 2; slotIdx++) {
            const id = ++schedId;
            const gId = 101 + gIdx;
            const tId = 101 + ((gIdx + slotIdx) % 12);
            const rId = 101 + gIdx;
            const sId = 105 + ((day + slotIdx) % 6);
            db.prepare("INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES (2, ?, ?, ?, ?, ?, ?, ?, 0)")
              .run(id, gId, sId, tId, rId, day, teachingPeriods[slotIdx]);
          }
        }
      }
    } finally {
      db.close();
    }

    // Create & publish a snapshot version directly in mock DB
    const groupReqs = transpile("lib/group-subject-requirements.ts");
    const schoolCal = transpile("lib/school-calendar.ts");
    const schedData = transpile("app/api/schedules/data.ts");
    const validation = transpile("app/api/validate/validation.ts", {
      "@/lib/group-subject-requirements": groupReqs,
      "@/lib/school-calendar": schoolCal,
      "../schedules/data": schedData,
    });
    const publication = transpile("lib/publication.ts", { "@/app/api/validate/validation": validation });
    const backupLib = transpile("lib/sqlite-backup.ts");

    const srcPrisma = new PrismaClient({ datasources: { db: { url: "file:" + sourceDb.replaceAll("\\", "/") } } });
    let publishedVersionId;
    try {
      const draft = await publication.createDraftVersion(srcPrisma, 2, { kind: "user", id: 10 }, { changeSummary: "ฉบับซ้อมกู้คืน 100 คาบ" });
      // Mark published directly (since mock subjects have periodsPerWeek=1 for drill volume)
      const now = new Date();
      await srcPrisma.scheduleVersion.update({ where: { id: draft.version.id }, data: { publishedAt: now, publishedByUserId: 10 } });
      await srcPrisma.workspacePublication.create({ data: { workspaceId: 2, versionId: draft.version.id, updatedAt: now } });
      publishedVersionId = draft.version.id;
    } finally {
      await srcPrisma.$disconnect();
    }

    const beforeSummary = backupLib.verifySqliteDatabase(sourceDb);
    const backupRes = backupLib.backupSqliteDatabase(sourceDb, backupDb);
    const restoreRes = backupLib.restoreSqliteDatabase(backupDb, restoredDb);

    assert.equal(restoreRes.verification.integrityCheck, "ok");
    assert.equal(restoreRes.verification.foreignKeyViolations, 0);
    assert.deepEqual(restoreRes.verification.counts, beforeSummary.counts);

    const readStart = performance.now();
    const restoredPrisma = new PrismaClient({ datasources: { db: { url: "file:" + restoredDb.replaceAll("\\", "/") } } });
    let pubRead;
    let teacherRead;
    try {
      pubRead = await publication.getPublishedTimetable(restoredPrisma, 2);
      teacherRead = await publication.getTeacherPublishedTimetable(restoredPrisma, 2, 101);
    } finally {
      await restoredPrisma.$disconnect();
    }
    const readBackMs = Number((performance.now() - readStart).toFixed(2));

    assert.equal(pubRead.published, true);
    assert.equal(pubRead.version.id, publishedVersionId);
    assert.equal(pubRead.entries.length, 100);
    assert.equal(teacherRead.published, true);
    assert.ok(teacherRead.total > 0);

    console.log(JSON.stringify({
      ok: true,
      sizeBytes: backupRes.sizeBytes,
      backupMs: backupRes.backupMs,
      restoreMs: restoreRes.restoreMs,
      verifyMs: restoreRes.verifyMs,
      readBackMs,
      counts: restoreRes.verification.counts,
      activePublications: restoreRes.verification.activePublications,
      teacher1PublishedLessons: teacherRead.total,
    }, null, 2));
  } finally {
    const resolved = resolve(folder);
    if (dirname(resolved) !== resolve(tmpdir()) || !basename(resolved).startsWith("p8-restore-drill-")) {
      throw new Error("Refusing to delete outside the temporary restore drill directory");
    }
    rmSync(resolved, { recursive: true, force: true });
  }
})().catch(err => {
  console.error("BACKUP_DRILL_FAILED:", err);
  process.exit(1);
});
