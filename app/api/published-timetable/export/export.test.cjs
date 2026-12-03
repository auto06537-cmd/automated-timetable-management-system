// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /published-timetable/export/export ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");
const XLSX = require("xlsx");

const projectRoot = resolve(__dirname, "../../../..");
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

// อ่านและรัน SQL migration เพื่อเตรียม schema ของ test.
function applyMigration(db, name) {
  db.exec(readFileSync(join(projectRoot, "prisma/migrations", name, "migration.sql"), "utf8"));
}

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

// สร้าง class จำลอง NextResponse สำหรับ route test.
function makeNextResponseClass() {
  class MockNextResponse {
    // กำหนด status และ body ของ response จำลองที่ใช้แทน NextResponse.
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.headers = new Headers(init.headers ?? {});
    }
    // คืน body ของ response จำลองเป็น JSON.
    static json(body, init = {}) {
      return new MockNextResponse(body, init);
    }
  }
  return MockNextResponse;
}

// ประกอบ request จำลองพร้อม cookies ที่ route ตรวจ.
function makeReq({
  method = "GET",
  body,
  userToken,
  adminToken,
  workspaceHeader,
  url = "https://timetable.example/api/published-timetable/export",
  origin = "https://timetable.example",
} = {}) {
  const cookiesMap = new Map();
  if (userToken) cookiesMap.set("user_session", { value: userToken });
  if (adminToken) cookiesMap.set("admin_session", { value: adminToken });
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  if (workspaceHeader !== undefined && workspaceHeader !== null) {
    headers.set("x-timetable-workspace", String(workspaceHeader));
  }
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const encoded = new TextEncoder().encode(rawBody);
  const stream = body === undefined
    ? null
    : new ReadableStream({
        // เริ่ม transaction จำลองเพื่อให้ route ทำงานกับฐานข้อมูลทดสอบ.
        start(controller) {
          controller.enqueue(encoded);
          controller.close();
        },
      });
  return {
    method,
    url,
    headers,
    cookies: { get: name => cookiesMap.get(name) },
    body: stream,
    text: async () => rawBody,
    json: async () => body,
  };
}

// สร้าง SHA-256 digest สำหรับ fixture token.
function sha256(val) {
  return createHash("sha256").update(val).digest("hex");
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "phase8-export-test-"));
  const dbPath = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    migrations.forEach(name => applyMigration(sqlite, name));
    sqlite.exec(`
      INSERT INTO Admin (id, username, password) VALUES (1, 'legacy-admin', 'hash');
      INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName) VALUES
        (10, 'sub-owner', 'owner@school.test', CURRENT_TIMESTAMP, 'Owner'),
        (12, 'sub-viewer', 'viewer@school.test', CURRENT_TIMESTAMP, 'Viewer'),
        (20, 'sub-t1', 'teacher1@school.test', CURRENT_TIMESTAMP, 'ครูสมชาย'),
        (21, 'sub-t2', 'teacher2@school.test', CURRENT_TIMESTAMP, 'ครูสมหญิง'),
        (30, 'sub-out', 'out@school.test', CURRENT_TIMESTAMP, 'Outsider');

      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดส่งออก 2569', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 12, 'VIEWER');

      -- Include formula-like strings in teacher/subject/room names to verify text-cell safety!
      INSERT INTO Teacher (workspaceId, id, code, name) VALUES
        (2, 101, 'T101', 'ครูสมชาย'),
        (2, 102, 'T102', '=HYPERLINK("http://evil.test","ครูสมหญิง")');
      INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES
        (2, 20, 101),
        (2, 21, 102);

      INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES
        (2, 101, 'ปวช.1/1', 1),
        (2, 102, 'ปวช.1/2', 1);

      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES
        (2, 101, 'MATH101', '=SUM(A1:A2) คณิตศาสตร์', 1),
        (2, 102, 'ENG101', '+CMD|" /C calc"!A0 อังกฤษ', 1);

      INSERT INTO Room (workspaceId, id, name) VALUES
        (2, 101, 'ห้อง 101'),
        (2, 102, '@ห้อง 102');

      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (2, 101, 1, '08:00', '09:00', 0),
        (2, 102, 2, '09:00', '10:00', 0);

      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES
        (2, 101, 101, 101, 101, 101, 1, 101, 0),
        (2, 102, 101, 102, 102, 102, 1, 102, 0),
        (2, 103, 102, 102, 102, 101, 2, 101, 0);
      INSERT INTO ScheduleGroup (workspaceId, scheduleId, classGroupId, dayOfWeek, periodId) VALUES
        (2, 101, 102, 1, 101);
    `);
  } finally {
    sqlite.close();
  }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + dbPath.replaceAll("\\", "/") } } });
  const prevOrigin = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "https://timetable.example";

  t.after(async () => {
    process.env.APP_ORIGIN = prevOrigin;
    await root.$disconnect();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    rmdirSync(folder);
  });

  const nextServer = { NextResponse: makeNextResponseClass() };
  const auth = transpile("lib/auth.ts", { "next/server": nextServer, "./prisma": { prisma: root } });
  const wp = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
  const reqJson = transpile("lib/request-json.ts", {});
  const schedData = transpile("app/api/schedules/data.ts", {});
  const groupReqs = transpile("lib/group-subject-requirements.ts", {});
  const roomRules = transpile("lib/room-rules.ts", {});
  const schoolCal = transpile("lib/school-calendar.ts", {});
  const validation = transpile("app/api/validate/validation.ts", {
    "@/lib/group-subject-requirements": groupReqs,
    "@/lib/room-rules": roomRules,
    "@/lib/school-calendar": schoolCal,
    "../schedules/data": schedData,
  });

  const wsExports = {};
  const authzExports = {};
  const wsSource = readFileSync(join(projectRoot, "lib/workspace-session.ts"), "utf8");
  new Function("exports", "require", ts.transpileModule(wsSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(wsExports, name => ({
    "./auth": auth,
    "./prisma": { prisma: root },
    "./workspace-prisma": wp,
    "./authorization": authzExports,
  }[name] ?? require(name)));
  const authzSource = readFileSync(join(projectRoot, "lib/authorization.ts"), "utf8");
  new Function("exports", "require", ts.transpileModule(authzSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(authzExports, name => ({
    "next/server": nextServer,
    "./auth": auth,
    "./prisma": { prisma: root },
    "./workspace-prisma": wp,
    "./workspace-session": wsExports,
  }[name] ?? require(name)));

  const publication = transpile("lib/publication.ts", {
    "@/app/api/validate/validation": validation,
  });
  const excelExport = transpile("lib/excel-schedule-export.ts", {});

  const deps = {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/publication": publication,
    "@/lib/term-scope": transpile("lib/term-scope.ts", {}),
    "@/lib/excel-schedule-export": excelExport,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  };

  const routes = {
    drafts: transpile("app/api/publications/drafts/route.ts", deps),
    publish: transpile("app/api/publications/publish/route.ts", deps),
    exportPublished: transpile("app/api/published-timetable/export/route.ts", deps),
    exportTeacher: transpile("app/api/teacher/published-schedule/export/route.ts", deps),
  };

  // สร้าง token สำหรับ session หรือ invitation ใน test.
  const genToken = () => randomBytes(32).toString("base64url");
  const tokens = {
    admin: genToken(),
    owner: genToken(),
    viewer: genToken(),
    teacher1: genToken(),
    teacher2: genToken(),
    outsider: genToken(),
  };
  const expiresAt = new Date(Date.now() + 3_600_000);
  await root.adminSession.create({ data: { tokenHash: sha256(tokens.admin), adminId: 1, activeWorkspaceId: 1, expiresAt } });
  for (const [k, uid] of [["owner", 10], ["viewer", 12], ["teacher1", 20], ["teacher2", 21], ["outsider", 30]]) {
    await root.userSession.create({ data: { tokenHash: sha256(tokens[k]), userId: uid, activeWorkspaceId: 2, expiresAt } });
  }

  return { root, routes, tokens };
}

test("published Excel export reads immutable snapshot names/times, writes user strings strictly as text cells, and enforces role filters", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Before publication: export returns 404
  const preExport = await routes.exportPublished.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }));
  assert.equal(preExport.status, 404);
  const preTeacherExport = await routes.exportTeacher.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule/export",
  }));
  assert.equal(preTeacherExport.status, 404);

  // Publish v1
  const d1 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: { changeSummary: "ฉบับเผยแพร่ 1" } }));
  const v1Id = d1.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null },
  }))).status, 200);

  // Mutate live master data AFTER publication -> export MUST still use snapshot labels & times!
  await root.teacher.update({ where: { id: 101 }, data: { name: "ครูสมชาย-ชื่อใหม่หลังเผยแพร่" } });
  await root.period.update({ where: { id: 101 }, data: { startTime: "08:45", endTime: "09:45" } });
  await root.room.update({ where: { id: 101 }, data: { name: "ห้อง 101-ใหม่" } });

  // 1. Viewer exports full published workbook
  const viewerRes = await routes.exportPublished.GET(makeReq({
    userToken: tokens.viewer,
    workspaceHeader: 2,
    url: "https://timetable.example/api/published-timetable/export",
  }));
  assert.equal(viewerRes.status, 200);
  assert.match(viewerRes.headers.get("content-type"), /spreadsheetml\.sheet/);
  assert.match(viewerRes.headers.get("content-disposition"), /published-timetable-v1\.xlsx/);

  const wb = XLSX.read(Buffer.from(viewerRes.body), { type: "buffer" });
  const sheet = wb.Sheets["ตารางเรียน"];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  assert.equal(rows.length, 4); // header + 3 entries (shared lesson counted once!)
  // Verify shared lesson has both groups and original snapshot teacher/room/time
  assert.equal(rows[1][0], "ปวช.1/1, ปวช.1/2");
  assert.equal(rows[1][3], "08:00");
  assert.equal(rows[1][4], "09:00");
  assert.equal(rows[1][7], "ห้อง 101");
  assert.equal(rows[1][8], "ครูสมชาย");

  // Verify ALL formula-like user values are strictly text cells (t === 's', no .f formula property!)
  for (const [addr, cell] of Object.entries(sheet)) {
    if (addr.startsWith("!")) continue;
    assert.equal(cell.f, undefined, `cell ${addr} must not contain an Excel formula`);
    if (typeof cell.v === "string") {
      assert.equal(cell.t, "s", `string cell ${addr} must have text type 's'`);
    }
  }
  assert.equal(rows[1][6], "=SUM(A1:A2) คณิตศาสตร์");
  assert.equal(rows[2][6], '+CMD|" /C calc"!A0 อังกฤษ');
  assert.equal(rows[2][7], "@ห้อง 102");
  assert.equal(rows[2][8], '=HYPERLINK("http://evil.test","ครูสมหญิง")');

  // 2. Viewer exports filtered by classGroupId=102 -> 2 entries (shared MATH101 + G102 ENG101)
  const groupRes = await routes.exportPublished.GET(makeReq({
    userToken: tokens.viewer,
    workspaceHeader: 2,
    url: "https://timetable.example/api/published-timetable/export?classGroupId=102",
  }));
  assert.equal(groupRes.status, 200);
  const groupRows = XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(groupRes.body), { type: "buffer" }).Sheets["ตารางเรียน"], { header: 1 });
  assert.equal(groupRows.length, 3); // header + 2 lessons

  // 3. Teacher 1 exports ONLY own published lessons via /api/teacher/published-schedule/export
  const t1Res = await routes.exportTeacher.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule/export",
  }));
  assert.equal(t1Res.status, 200);
  assert.match(t1Res.headers.get("content-disposition"), /teacher-schedule-v1\.xlsx/);
  const t1Rows = XLSX.utils.sheet_to_json(XLSX.read(Buffer.from(t1Res.body), { type: "buffer" }).Sheets["ตารางเรียน"], { header: 1 });
  assert.equal(t1Rows.length, 2); // header + 1 lesson (shared MATH101 only!)
  assert.equal(t1Rows[1][0], "ปวช.1/1, ปวช.1/2");
  assert.equal(t1Rows[1][8], "ครูสมชาย");

  // 4. Permission enforcement:
  // Teacher requesting another teacher's export -> 403
  assert.equal((await routes.exportTeacher.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule/export?teacherId=102",
  }))).status, 403);
  // Teacher & Outsider requesting workspace-wide published export -> 403
  assert.equal((await routes.exportPublished.GET(makeReq({ userToken: tokens.teacher1, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.exportPublished.GET(makeReq({ userToken: tokens.outsider, workspaceHeader: 2 }))).status, 403);
  // Viewer, Legacy Admin, Outsider requesting teacher self-service export -> 403
  assert.equal((await routes.exportTeacher.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2, url: "https://timetable.example/api/teacher/published-schedule/export" }))).status, 403);
  assert.equal((await routes.exportTeacher.GET(makeReq({ adminToken: tokens.admin, workspaceHeader: 1, url: "https://timetable.example/api/teacher/published-schedule/export" }))).status, 403);
  assert.equal((await routes.exportTeacher.GET(makeReq({ userToken: tokens.outsider, workspaceHeader: 2, url: "https://timetable.example/api/teacher/published-schedule/export" }))).status, 403);
});
