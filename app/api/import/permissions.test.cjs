// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /import/permissions ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

const projectRoot = resolve(__dirname, "../../..");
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
  new Function("exports", "require", output)(exported, name => (name in modules ? modules[name] : require(name)));
  return exported;
}

// สร้าง mock NextResponse ที่เก็บ status, headers และ JSON body.
function makeNextResponse() {
  return {
    json: (body, init = {}) => ({
      body,
      status: init.status ?? 200,
      headers: new Headers(init.headers ?? {}),
    }),
  };
}

// ประกอบ request จำลองพร้อม cookies ที่ route ตรวจ.
function makeReq({
  method = "POST",
  body,
  userToken,
  adminToken,
  workspaceHeader,
  url = "https://timetable.example/api/import",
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
    nextUrl: new URL(url),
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
  const folder = mkdtempSync(join(tmpdir(), "import-gen-authz-"));
  const dbPath = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    migrations.forEach(name => applyMigration(sqlite, name));
    sqlite.exec(`
      INSERT INTO Admin (id, username, password) VALUES (1, 'legacy-admin', 'hash');
      INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName) VALUES
        (10, 'sub-owner', 'owner@school.test', CURRENT_TIMESTAMP, 'Owner'),
        (11, 'sub-editor', 'editor@school.test', CURRENT_TIMESTAMP, 'Editor'),
        (12, 'sub-viewer', 'viewer@school.test', CURRENT_TIMESTAMP, 'Viewer'),
        (20, 'sub-t1', 'teacher1@school.test', CURRENT_TIMESTAMP, 'Teacher 1'),
        (30, 'sub-out', 'out@school.test', CURRENT_TIMESTAMP, 'Outsider');

      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดงาน Owner', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 11, 'EDITOR'),
        (2, 12, 'VIEWER');

      -- Legacy workspace 1 periods
      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (1, 11, 1, '08:00', '09:00', 0),
        (1, 12, 2, '09:00', '10:00', 0);

      -- Workspace 2 periods + teacher linked to TeacherAccount
      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (2, 101, 1, '08:00', '09:00', 0),
        (2, 102, 2, '09:00', '10:00', 0);
      INSERT INTO Teacher (workspaceId, id, code, name, maxPeriodsPerDay) VALUES
        (2, 101, 'T101', 'ครูสมชาย', 4);
      INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES (2, 20, 101);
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

  const nextServer = { NextResponse: makeNextResponse() };
  const auth = transpile("lib/auth.ts", { "next/server": nextServer, "./prisma": { prisma: root } });
  const wp = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
  const reqJson = transpile("lib/request-json.ts", {});
  const schedData = transpile("app/api/schedules/data.ts", {});
  const groupReqs = transpile("lib/group-subject-requirements.ts", {});
  const roomRules = transpile("lib/room-rules.ts", {});
  const schoolCal = transpile("lib/school-calendar.ts", {});
  const seedLib = transpile("lib/schedule-seed.ts", {});
  const periodTime = transpile("lib/period-time.ts", {});
  const termScope = transpile("lib/term-scope.ts", {});
  const importContract = transpile("lib/excel-import-contract.ts", {});
  const importData = transpile("lib/excel-import-data.ts", {
    "./excel-import-contract": importContract,
    "./group-subject-requirements": groupReqs,
  });
  const scheduler = transpile("lib/scheduler.ts", {
    "./school-calendar": schoolCal,
    "./schedule-seed": seedLib,
    "./workspace-prisma": wp,
    "./group-subject-requirements": groupReqs,
    "./room-rules": roomRules,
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

  const deps = {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/excel-import-contract": importContract,
    "@/lib/excel-import-data": importData,
    "@/lib/request-json": reqJson,
    "@/lib/school-calendar": schoolCal,
    "@/lib/schedule-seed": seedLib,
    "@/lib/period-time": periodTime,
    "@/lib/term-scope": termScope,
    "@/lib/scheduler": scheduler,
    "../schedules/data": schedData,
    "./data": schedData,
  };

  const routes = {
    importRoute: transpile("app/api/import/route.ts", deps),
    generateAll: transpile("app/api/generate-all/route.ts", deps),
    generateOne: transpile("app/api/generate/route.ts", deps),
    schedules: transpile("app/api/schedules/route.ts", deps),
    classgroups: transpile("app/api/classgroups/route.ts", deps),
    periods: transpile("app/api/periods/route.ts", deps),
  };

  // สร้าง token สำหรับ session หรือ invitation ใน test.
  const genToken = () => randomBytes(32).toString("base64url");
  const tokens = {
    admin: genToken(),
    owner: genToken(),
    editor: genToken(),
    viewer: genToken(),
    teacher1: genToken(),
    outsider: genToken(),
  };
  const expiresAt = new Date(Date.now() + 3_600_000);
  await root.adminSession.create({ data: { tokenHash: sha256(tokens.admin), adminId: 1, activeWorkspaceId: 1, expiresAt } });
  for (const [k, uid] of [["owner", 10], ["editor", 11], ["viewer", 12], ["teacher1", 20], ["outsider", 30]]) {
    await root.userSession.create({ data: { tokenHash: sha256(tokens[k]), userId: uid, activeWorkspaceId: 2, expiresAt } });
  }

  return { root, routes, tokens };
}

test("Owner and Legacy Admin can import Excel and generate timetables in their own workspace, while Viewer, Teacher, and Outsider are denied 403", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // เรียก endpoint นำเข้าด้วยแถวทดสอบและตรวจผล.
  async function runImport(authOpts, workspaceId, type, headers, rowsValues) {
    const rows = rowsValues.map((values, idx) => ({ row: idx + 2, values }));
    const prev = await routes.importRoute.POST(makeReq({
      ...authOpts, workspaceHeader: workspaceId,
      body: { type, mode: "preview", sheet: type, headers, rows },
    }));
    assert.equal(prev.status, 200, `preview ${type} failed: ${JSON.stringify(prev.body)}`);
    assert.ok(prev.body.token);
    const conf = await routes.importRoute.POST(makeReq({
      ...authOpts, workspaceHeader: workspaceId,
      body: { type, mode: "confirm", sheet: type, headers, rows, token: prev.body.token },
    }));
    assert.equal(conf.status, 200, `confirm ${type} failed: ${JSON.stringify(conf.body)}`);
    return conf.body;
  }

  // 1. Owner imports rooms, classgroups, subjects into workspace 2 and generates timetable!
  await runImport({ userToken: tokens.owner }, 2, "rooms", ["name", "capacity"], [{ name: "ห้อง 201", capacity: "40" }]);
  await runImport({ userToken: tokens.owner }, 2, "classgroups", ["name", "year"], [{ name: "ปวช.1/1", year: "1" }]);
  await runImport({ userToken: tokens.owner }, 2, "subjects", ["code", "name", "periodsPerWeek"], [{ code: "S101", name: "วิชาคณิต", periodsPerWeek: "1" }]);

  const ownerGen = await routes.generateAll.POST(makeReq({
    userToken: tokens.owner, workspaceHeader: 2,
    url: "https://timetable.example/api/generate-all",
    body: { seed: 20261129 },
  }));
  assert.equal(ownerGen.status, 200);
  assert.equal(ownerGen.body.status, "success");
  assert.equal(await root.schedule.count({ where: { workspaceId: 2 } }), 1);

  // Owner reads /api/schedules, /api/classgroups, /api/periods -> 200
  assert.equal((await routes.schedules.GET(makeReq({ method: "GET", userToken: tokens.owner, workspaceHeader: 2, url: "https://timetable.example/api/schedules" }))).status, 200);
  assert.equal((await routes.classgroups.GET(makeReq({ method: "GET", userToken: tokens.owner, workspaceHeader: 2, url: "https://timetable.example/api/classgroups" }))).status, 200);
  assert.equal((await routes.periods.GET(makeReq({ method: "GET", userToken: tokens.owner, workspaceHeader: 2, url: "https://timetable.example/api/periods" }))).status, 200);

  // 2. Legacy Admin still imports & generates on legacy workspace 1!
  await runImport({ adminToken: tokens.admin }, 1, "rooms", ["name", "capacity"], [{ name: "ห้องเดิม 1", capacity: "40" }]);
  await runImport({ adminToken: tokens.admin }, 1, "classgroups", ["name", "year"], [{ name: "ปวช.1 เดิม", year: "1" }]);
  await runImport({ adminToken: tokens.admin }, 1, "subjects", ["code", "name", "periodsPerWeek"], [{ code: "L101", name: "วิชาเดิม", periodsPerWeek: "1" }]);
  const adminGen = await routes.generateAll.POST(makeReq({
    adminToken: tokens.admin, workspaceHeader: 1,
    url: "https://timetable.example/api/generate-all",
    body: { seed: 20261129 },
  }));
  assert.equal(adminGen.status, 200);
  assert.equal(adminGen.body.status, "success");
  assert.equal(await root.schedule.count({ where: { workspaceId: 1 } }), 1);

  // 3. Viewer, Teacher, and Outsider are ALL denied 403 on import, generate, generate-all, schedules, classgroups, periods!
  const sampleImportBody = {
    type: "rooms", mode: "preview", sheet: "rooms",
    headers: ["name", "capacity"], rows: [{ row: 2, values: { name: "R999", capacity: "40" } }],
  };
  for (const token of [tokens.viewer, tokens.teacher1, tokens.outsider]) {
    assert.equal((await routes.importRoute.POST(makeReq({ userToken: token, workspaceHeader: 2, body: sampleImportBody }))).status, 403);
    assert.equal((await routes.generateAll.POST(makeReq({ userToken: token, workspaceHeader: 2, url: "https://timetable.example/api/generate-all", body: {} }))).status, 403);
    assert.equal((await routes.generateOne.POST(makeReq({ userToken: token, workspaceHeader: 2, url: "https://timetable.example/api/generate", body: { classGroupId: 1 } }))).status, 403);
    assert.equal((await routes.schedules.GET(makeReq({ method: "GET", userToken: token, workspaceHeader: 2, url: "https://timetable.example/api/schedules" }))).status, 403);
    assert.equal((await routes.classgroups.GET(makeReq({ method: "GET", userToken: token, workspaceHeader: 2, url: "https://timetable.example/api/classgroups" }))).status, 403);
    assert.equal((await routes.periods.GET(makeReq({ method: "GET", userToken: token, workspaceHeader: 2, url: "https://timetable.example/api/periods" }))).status, 403);
  }
});
