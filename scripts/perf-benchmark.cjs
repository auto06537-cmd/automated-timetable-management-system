/**
 * Multi-scale Performance Benchmark (mock SQLite DBs only — never touches production DB).
 * Measures: Import -> Generate+Save -> Draft+Validate -> Publish -> Export
 * Usage: node scripts/perf-benchmark.cjs
 */
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { performance } = require("node:perf_hooks");
const { DatabaseSync } = require("node:sqlite");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");
const XLSX = require("xlsx");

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

const SCALES = [
  { name: "Small", groups: 4, teachers: 8, rooms: 6, commonSubjects: 2, regularSubjects: 4, periodsPerSubject: 2 },
  { name: "Medium", groups: 12, teachers: 24, rooms: 16, commonSubjects: 2, regularSubjects: 6, periodsPerSubject: 2 },
  { name: "Large", groups: 24, teachers: 48, rooms: 32, commonSubjects: 2, regularSubjects: 8, periodsPerSubject: 2 },
];

// รัน benchmark หลายขนาดข้อมูลและสรุปเวลาอัลกอริทึมจัดตาราง.
async function runScale(cfg) {
  const folder = mkdtempSync(join(tmpdir(), `p8-bench-${cfg.name.toLowerCase()}-`));
  const dbPath = join(folder, "bench.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    sqlite.exec("PRAGMA journal_mode = WAL;");
    for (const m of migrations) {
      sqlite.exec(readFileSync(join(projectRoot, "prisma/migrations", m, "migration.sql"), "utf8"));
    }
    sqlite.exec(`
      INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName)
        VALUES (10, 'sub-bench', 'bench@local.test', CURRENT_TIMESTAMP, 'Bench Owner');
      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'Bench ${cfg.name}', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 10, 'OWNER');
    `);
  } finally {
    sqlite.close();
  }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + dbPath.replaceAll("\\", "/") } } });
  try {
    const wp = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
    const schoolCal = transpile("lib/school-calendar.ts", {});
    const seedLib = transpile("lib/schedule-seed.ts", {});
    const groupReqs = transpile("lib/group-subject-requirements.ts", {});
    const schedData = transpile("app/api/schedules/data.ts", {});
    const validation = transpile("app/api/validate/validation.ts", {
      "@/lib/group-subject-requirements": groupReqs,
      "@/lib/school-calendar": schoolCal,
      "../schedules/data": schedData,
    });
    const scheduler = transpile("lib/scheduler.ts", {
      "./school-calendar": schoolCal,
      "./schedule-seed": seedLib,
      "./workspace-prisma": wp,
      "./group-subject-requirements": groupReqs,
    });
    const publication = transpile("lib/publication.ts", {
      "@/app/api/validate/validation": validation,
    });
    const excelExport = transpile("lib/excel-schedule-export.ts", {});
    const scopedDb = wp.workspacePrisma(2);

    // 1. IMPORT BENCHMARK: build in-memory Excel sheet for subjects & parse + write all master data in transaction
    const totalSubjects = cfg.commonSubjects + cfg.regularSubjects;
    const wb = XLSX.utils.book_new();
    const subjectAoa = [["code", "name", "periodsPerWeek", "isCommon"]];
    for (let s = 1; s <= totalSubjects; s++) {
      subjectAoa.push([
        `SUB${String(s).padStart(3, "0")}`,
        `รายวิชาทดสอบ ${s}`,
        cfg.periodsPerSubject,
        s <= cfg.commonSubjects ? "TRUE" : "FALSE",
      ]);
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(subjectAoa), "subjects");
    const xlsxBuf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });

    const tImportStart = performance.now();
    const parsedWb = XLSX.read(xlsxBuf, { type: "buffer" });
    const parsedSubjects = XLSX.utils.sheet_to_json(parsedWb.Sheets["subjects"]);

    const periodDefs = [
      [1, "08:00", "09:00", false],
      [2, "09:00", "10:00", false],
      [3, "10:00", "11:00", false],
      [4, "11:00", "12:00", false],
      [5, "12:00", "13:00", true],
      [6, "13:00", "14:00", false],
      [7, "14:00", "15:00", false],
      [8, "15:00", "16:00", false],
    ];
    await root.$transaction(async tx => {
      await tx.period.createMany({
        data: periodDefs.map(([periodNo, startTime, endTime, isLunch]) => ({
          workspaceId: 2, periodNo, startTime, endTime, isLunch,
        })),
      });
      await tx.room.createMany({
        data: Array.from({ length: cfg.rooms }, (_, i) => ({
          workspaceId: 2, name: `ห้อง ${101 + i}`, capacity: 40,
        })),
      });
      await tx.teacher.createMany({
        data: Array.from({ length: cfg.teachers }, (_, i) => ({
          workspaceId: 2, code: `T${String(i + 1).padStart(3, "0")}`, name: `ครูทดสอบ ${i + 1}`, maxPeriodsPerDay: 6,
        })),
      });
      await tx.classGroup.createMany({
        data: Array.from({ length: cfg.groups }, (_, i) => ({
          workspaceId: 2,
          name: `ปวช.${(i % 3) + 1}/${Math.floor(i / 3) + 1}`,
          year: (i % 3) + 1,
          pairKey: `P${Math.floor(i / 2) + 1}`,
        })),
      });
      await tx.subject.createMany({
        data: parsedSubjects.map(row => ({
          workspaceId: 2,
          code: String(row.code),
          name: String(row.name),
          periodsPerWeek: Number(row.periodsPerWeek),
          isCommon: String(row.isCommon) === "TRUE",
          pairedMode: String(row.isCommon) === "TRUE" ? "SHARED_ROOM" : null,
        })),
      });
    }, { timeout: 30000 });

    const [createdTeachers, createdSubjects, createdGroups] = await Promise.all([
      root.teacher.findMany({ where: { workspaceId: 2 }, orderBy: { id: "asc" } }),
      root.subject.findMany({ where: { workspaceId: 2 }, orderBy: { id: "asc" } }),
      root.classGroup.findMany({ where: { workspaceId: 2 }, orderBy: { id: "asc" } }),
    ]);

    // Link 4 qualified teachers per subject (evenly spread so large scale has zero artificial teacher bottlenecks)
    const tsLinks = [];
    for (let sIdx = 0; sIdx < createdSubjects.length; sIdx++) {
      const teachersPerSubj = Math.min(createdTeachers.length, Math.max(4, Math.ceil(cfg.teachers / totalSubjects) * 2));
      for (let k = 0; k < teachersPerSubj; k++) {
        const t = createdTeachers[(sIdx * 3 + k) % createdTeachers.length];
        tsLinks.push({ workspaceId: 2, teacherId: t.id, subjectId: createdSubjects[sIdx].id });
      }
    }
    const dedupLinks = Array.from(new Map(tsLinks.map(l => [`${l.teacherId}:${l.subjectId}`, l])).values());
    await root.teacherSubject.createMany({ data: dedupLinks });
    const importMs = Number((performance.now() - tImportStart).toFixed(2));

    // 2. GENERATE + SAVE BENCHMARK
    const pairs = [];
    for (let i = 0; i < createdGroups.length; i += 2) {
      pairs.push([createdGroups[i].id, createdGroups[i + 1].id]);
    }
    const tGenStart = performance.now();
    const plan = await scheduler.generateSchedulePaired(pairs, scopedDb, 20261129);
    const generateMs = Number((performance.now() - tGenStart).toFixed(2));
    assert.equal(plan.unplaced.length, 0, `${cfg.name} scale had unplaced lessons: ${JSON.stringify(plan.unplaced)}`);

    const tSaveStart = performance.now();
    await scheduler.saveAllSchedules(plan, scopedDb);
    const saveMs = Number((performance.now() - tSaveStart).toFixed(2));

    const scheduleCount = await root.schedule.count({ where: { workspaceId: 2 } });

    // 3. DRAFT + VALIDATE BENCHMARK
    const tDraftStart = performance.now();
    const draftRes = await publication.createDraftVersion(root, 2, { kind: "user", id: 10 }, { changeSummary: `Bench ${cfg.name}` });
    const draftValidateMs = Number((performance.now() - tDraftStart).toFixed(2));
    assert.equal(draftRes.version.validationSummary.ready, true, `${cfg.name} draft must pass all validation rules`);
    assert.equal(draftRes.version.validationSummary.errors, 0);
    assert.equal(draftRes.version.validationSummary.missingPeriods, 0);

    // 4. PUBLISH BENCHMARK
    const tPubStart = performance.now();
    const pubRes = await publication.publishDraftVersion(root, 2, { kind: "user", id: 10 }, {
      versionId: draftRes.version.id,
      expectedPublishedVersionId: null,
    });
    const publishMs = Number((performance.now() - tPubStart).toFixed(2));
    assert.equal(pubRes.publishedVersionId, draftRes.version.id);

    // 5. EXPORT BENCHMARK
    const tExportStart = performance.now();
    const published = await publication.getPublishedTimetable(root, 2);
    const exportWb = excelExport.publishedScheduleWorkbook(published.entries, {
      workspaceName: `Bench ${cfg.name}`,
      versionNo: published.version.versionNo,
      publishedAt: published.version.publishedAt,
      scopeLabel: "ทั้งชุดงาน",
    });
    const exportBuf = excelExport.workbookToXlsxBuffer(exportWb);
    const exportMs = Number((performance.now() - tExportStart).toFixed(2));
    assert.ok(exportBuf.length > 0);
    assert.equal(published.entries.length, scheduleCount);

    return {
      scale: cfg.name,
      teachers: cfg.teachers,
      groups: cfg.groups,
      rooms: cfg.rooms,
      subjects: totalSubjects,
      schedules: scheduleCount,
      importMs,
      generateMs,
      saveMs,
      draftValidateMs,
      publishMs,
      exportMs,
      exportBytes: exportBuf.length,
      validReady: draftRes.version.validationSummary.ready,
    };
  } finally {
    await root.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  }
}

(async () => {
  const results = [];
  for (const cfg of SCALES) {
    results.push(await runScale(cfg));
  }
  console.log(JSON.stringify({
    nodeVersion: process.version,
    platform: process.platform,
    seed: 20261129,
    results,
  }, null, 2));
})().catch(err => {
  console.error("BENCHMARK_FAILED:", err);
  process.exit(1);
});
