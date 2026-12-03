// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /workspaces/teacher-accounts ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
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
  new Function("exports", "require", output)(exported, name => {
    if (name in modules) return modules[name];
    return require(name);
  });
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
function makeReq({ method = "GET", body, userToken, adminToken, workspaceHeader, url = "https://timetable.example/", origin = "https://timetable.example" } = {}) {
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

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "teacher-acc-test-"));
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
        (20, 'sub-t1', 'teacher1@school.test', CURRENT_TIMESTAMP, 'ครูสมชาย'),
        (21, 'sub-t2', 'teacher2@school.test', CURRENT_TIMESTAMP, 'ครูสมหญิง');

      INSERT INTO Workspace (id, name, createdBy) VALUES
        (2, 'ชุด A', 10),
        (3, 'ชุด B', 10);

      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 11, 'EDITOR'),
        (2, 12, 'VIEWER'),
        (3, 10, 'OWNER');

      INSERT INTO Teacher (workspaceId, id, code, name) VALUES
        (1, 50, 'T050', 'ครูชุดเดิม'),
        (2, 101, 'T101', 'ครูสมชาย'),
        (2, 102, 'T102', 'ครูสมหญิง'),
        (3, 201, 'T201', 'ครูชุด B');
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

  const teacherAccountsRoute = transpile("app/api/workspaces/[id]/teacher-accounts/route.ts", {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });

  const termScope = transpile("lib/term-scope.ts", {});
  const teacherScheduleRoute = transpile("app/api/teacher-schedule/route.ts", {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/auth": auth,
    "@/lib/workspace-session": wsExports,
    "@/lib/term-scope": termScope,
    "../schedules/data": schedData,
  });

  // สร้าง session token ของผู้ใช้ทดสอบ.
  async function issueUserToken(userId, activeWorkspaceId = null) {
    const token = createHash("sha256").update(`u-${userId}-${Math.random()}`).digest("base64url");
    await root.userSession.create({
      data: {
        tokenHash: createHash("sha256").update(token).digest("hex"),
        userId,
        activeWorkspaceId,
        expiresAt: new Date("2099-01-01"),
      },
    });
    return token;
  }

  // สร้าง session token ของผู้ดูแลทดสอบ.
  async function issueAdminToken(adminId, activeWorkspaceId = 1) {
    const token = createHash("sha256").update(`a-${adminId}-${Math.random()}`).digest("base64url");
    await root.adminSession.create({
      data: {
        tokenHash: createHash("sha256").update(token).digest("hex"),
        adminId,
        activeWorkspaceId,
        expiresAt: new Date("2099-01-01"),
      },
    });
    return token;
  }

  return {
    root,
    authz: authzExports,
    wsSession: wsExports,
    teacherAccountsRoute,
    teacherScheduleRoute,
    issueUserToken,
    issueAdminToken,
  };
}

test("Owner links/unlinks TeacherAccount in same workspace, rejects cross-workspace/duplicate links, and revokes teacher:read_own on unlink", async t => {
  const h = await setupHarness(t);
  const ownerToken = await h.issueUserToken(10, 2);
  const editorToken = await h.issueUserToken(11, 2);
  const viewerToken = await h.issueUserToken(12, 2);
  const teacherToken = await h.issueUserToken(20, 2);

  // Editor and Viewer cannot manage TeacherAccount links (403).
  assert.equal(
    (await h.teacherAccountsRoute.POST(
      makeReq({ method: "POST", userToken: editorToken, body: { teacherId: 101, email: "teacher1@school.test" } }),
      { params: { id: "2" } },
    )).status,
    403,
  );
  assert.equal(
    (await h.teacherAccountsRoute.GET(makeReq({ userToken: viewerToken }), { params: { id: "2" } })).status,
    403,
  );

  // Cannot link by name only (missing userId/email -> 400).
  assert.equal(
    (await h.teacherAccountsRoute.POST(
      makeReq({ method: "POST", userToken: ownerToken, body: { teacherId: 101, name: "ครูสมชาย" } }),
      { params: { id: "2" } },
    )).status,
    400,
  );

  // Cannot link a Teacher from another workspace (teacher 201 belongs to workspace 3 -> 404).
  assert.equal(
    (await h.teacherAccountsRoute.POST(
      makeReq({ method: "POST", userToken: ownerToken, body: { teacherId: 201, email: "teacher1@school.test" } }),
      { params: { id: "2" } },
    )).status,
    404,
  );

  // Owner links teacher 101 to verified Google account teacher1@school.test in workspace 2.
  const linkRes = await h.teacherAccountsRoute.POST(
    makeReq({ method: "POST", userToken: ownerToken, body: { teacherId: 101, email: "Teacher1@School.Test" } }),
    { params: { id: "2" } },
  );
  assert.equal(linkRes.status, 201);
  assert.equal(linkRes.body.link.teacherId, 101);
  assert.equal(linkRes.body.link.userId, 20);

  // Duplicate teacher link (same teacher, another account) and duplicate account link (same account, another teacher) -> 409.
  assert.equal(
    (await h.teacherAccountsRoute.POST(
      makeReq({ method: "POST", userToken: ownerToken, body: { teacherId: 101, email: "teacher2@school.test" } }),
      { params: { id: "2" } },
    )).status,
    409,
  );
  assert.equal(
    (await h.teacherAccountsRoute.POST(
      makeReq({ method: "POST", userToken: ownerToken, body: { teacherId: 102, email: "teacher1@school.test" } }),
      { params: { id: "2" } },
    )).status,
    409,
  );

  // Linked teacher has `teacher:read_own` returning server-side teacherId=101, but cannot access draft/management APIs.
  const ownAccess = await h.authz.authorizeWorkspaceAccess(
    makeReq({ userToken: teacherToken, workspaceHeader: 2 }),
    "teacher:read_own",
  );
  assert.equal(ownAccess.ok, true);
  assert.equal(ownAccess.teacherId, 101);

  assert.equal(
    (await h.wsSession.resolveBusinessWorkspace(makeReq({ userToken: teacherToken, workspaceHeader: 2 }))).error.status,
    403,
  );
  assert.equal(
    (await h.wsSession.resolveBusinessWorkspace(makeReq({ userToken: viewerToken, workspaceHeader: 2 }))).error.status,
    403,
  );

  // Unlinking immediately revokes `teacher:read_own` (403).
  const unlinkRes = await h.teacherAccountsRoute.DELETE(
    makeReq({ method: "DELETE", userToken: ownerToken, body: { teacherId: 101 } }),
    { params: { id: "2" } },
  );
  assert.equal(unlinkRes.status, 200);

  const afterUnlink = await h.authz.authorizeWorkspaceAccess(
    makeReq({ userToken: teacherToken, workspaceHeader: 2 }),
    "teacher:read_own",
  );
  assert.equal(afterUnlink.ok, false);
  assert.equal(afterUnlink.error.status, 403);
});

test("legacy Admin can still open /api/teacher-schedule through the existing guard", async t => {
  const h = await setupHarness(t);
  const adminToken = await h.issueAdminToken(1, 1);

  const res = await h.teacherScheduleRoute.GET(
    makeReq({
      adminToken,
      url: "https://timetable.example/api/teacher-schedule?teacherId=50",
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 0);
  assert.equal(res.body.summary.length, 5);
});
