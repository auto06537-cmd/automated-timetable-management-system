// ชุดทดสอบนี้ตรวจการทำงานของ lib/authorization.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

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

// อ่านและรัน SQL migration เพื่อเตรียม schema ของ test.
function applyMigration(db, name) {
  db.exec(readFileSync(join(__dirname, "../prisma/migrations", name, "migration.sql"), "utf8"));
}

// สร้าง SHA-256 digest สำหรับ fixture token.
function sha256(token) {
  return createHash("sha256").update(token).digest("hex");
}

// แปลงไฟล์ TypeScript ในโปรเจกต์เพื่อให้ test โหลดได้.
function transpileLocal(fileName, modules) {
  const source = readFileSync(join(__dirname, fileName), "utf8");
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

// สร้าง request จำลองพร้อม URL และ body.
function makeRequest({ adminToken, userToken, workspaceHeader, method = "GET", origin = "http://localhost:3000" } = {}) {
  const cookiesMap = new Map();
  if (adminToken) cookiesMap.set("admin_session", { value: adminToken });
  if (userToken) cookiesMap.set("user_session", { value: userToken });
  const headers = new Headers();
  if (workspaceHeader !== undefined && workspaceHeader !== null) {
    headers.set("x-timetable-workspace", String(workspaceHeader));
  }
  if (origin) headers.set("origin", origin);
  return {
    method,
    headers,
    cookies: { get: name => cookiesMap.get(name) },
  };
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "authz-test-"));
  const dbPath = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    migrations.forEach(name => applyMigration(sqlite, name));
    sqlite.exec(`
      INSERT INTO Admin (id, username, password) VALUES (1, 'legacy-admin', 'hash');
      INSERT INTO UserAccount (id, googleSubject, email, displayName) VALUES
        (10, 'sub-owner', 'owner@school.test', 'Owner User'),
        (11, 'sub-editor', 'editor@school.test', 'Editor User'),
        (12, 'sub-viewer', 'viewer@school.test', 'Viewer User'),
        (13, 'sub-teacher', 'teacher@school.test', 'Teacher User'),
        (14, 'sub-outsider', 'outsider@school.test', 'Outsider User');

      INSERT INTO Workspace (id, name, createdBy) VALUES
        (2, 'ชุดงาน Google A', 10),
        (3, 'ชุดงาน Google B', 10);

      INSERT INTO Workspace (id, name, adminOwnerId) VALUES
        (4, 'ชุดงาน Admin เดิม', 1);

      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 11, 'EDITOR'),
        (2, 12, 'VIEWER'),
        (3, 10, 'OWNER');

      INSERT INTO Teacher (workspaceId, id, code, name) VALUES
        (2, 101, 'T101', 'ครูสมชาย'),
        (2, 102, 'T102', 'ครูสมหญิง'),
        (3, 201, 'T201', 'ครูชุด B');

      INSERT INTO TeacherAccount (workspaceId, teacherId, userId) VALUES
        (2, 101, 13);
    `);
  } finally {
    sqlite.close();
  }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + dbPath.replaceAll("\\", "/") } } });
  const prevOrigin = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "http://localhost:3000";

  t.after(async () => {
    process.env.APP_ORIGIN = prevOrigin;
    await root.$disconnect();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    rmdirSync(folder);
  });

  const nextServer = { NextResponse: makeNextResponse() };
  const auth = transpileLocal("auth.ts", {
    "next/server": nextServer,
    "./prisma": { prisma: root },
  });
  const wp = transpileLocal("workspace-prisma.ts", {
    "./prisma": { prisma: root },
  });
  const wsExports = {};
  const authzExports = {};
  const wsSession = wsExports;
  const authz = authzExports;
  const wsModules = {
    "next/server": nextServer,
    "./auth": auth,
    "./prisma": { prisma: root },
    "./workspace-prisma": wp,
    "./authorization": authzExports,
  };
  const authzModules = {
    "next/server": nextServer,
    "./auth": auth,
    "./prisma": { prisma: root },
    "./workspace-prisma": wp,
    "./workspace-session": wsExports,
  };
  const wsSource = readFileSync(join(__dirname, "workspace-session.ts"), "utf8");
  const wsOutput = ts.transpileModule(wsSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("exports", "require", wsOutput)(wsExports, name => wsModules[name] ?? require(name));

  const authzSource = readFileSync(join(__dirname, "authorization.ts"), "utf8");
  const authzOutput = ts.transpileModule(authzSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("exports", "require", authzOutput)(authzExports, name => authzModules[name] ?? require(name));

  // สร้าง session token ของผู้ใช้ทดสอบ.
  async function issueUserToken(userId, activeWorkspaceId, expiresAt = new Date("2099-01-01")) {
    const token = createHash("sha256").update(`user-${userId}-${Math.random()}`).digest("base64url");
    await root.userSession.create({
      data: { tokenHash: sha256(token), userId, activeWorkspaceId, expiresAt },
    });
    return token;
  }

  // สร้าง session token ของผู้ดูแลทดสอบ.
  async function issueAdminToken(adminId, activeWorkspaceId, expiresAt = new Date("2099-01-01")) {
    const token = createHash("sha256").update(`admin-${adminId}-${Math.random()}`).digest("base64url");
    await root.adminSession.create({
      data: { tokenHash: sha256(token), adminId, activeWorkspaceId, expiresAt },
    });
    return token;
  }

  return { root, authz, wsSession, issueUserToken, issueAdminToken };
}

test("enforces Owner, Editor, Viewer, and TeacherAccount permissions and keeps Prisma isolated", async t => {
  const { authz, wsSession, issueUserToken } = await setupHarness(t);

  const ownerToken = await issueUserToken(10, 2);
  const editorToken = await issueUserToken(11, 2);
  const viewerToken = await issueUserToken(12, 2);
  const teacherToken = await issueUserToken(13, 2);

  // Owner can manage, write, and read workspace data (teacher:read_own requires TeacherAccount).
  for (const perm of ["workspace:manage", "workspace:write", "workspace:read"]) {
    const res = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: ownerToken, workspaceHeader: 2 }), perm);
    assert.equal(res.ok, true);
    assert.equal(res.role, "OWNER");
  }

  // Editor can write and read, but cannot manage workspace/members.
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ userToken: editorToken, workspaceHeader: 2 }), "workspace:write")).ok, true);
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ userToken: editorToken, workspaceHeader: 2 }), "workspace:read")).ok, true);
  const editorManage = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: editorToken, workspaceHeader: 2 }), "workspace:manage");
  assert.equal(editorManage.ok, false);
  assert.equal(editorManage.error.status, 403);

  // Viewer can read, but cannot write or manage.
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ userToken: viewerToken, workspaceHeader: 2 }), "workspace:read")).ok, true);
  for (const perm of ["workspace:write", "workspace:manage"]) {
    const denied = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: viewerToken, workspaceHeader: 2, method: "POST" }), perm);
    assert.equal(denied.ok, false);
    assert.equal(denied.error.status, 403);
  }

  // TeacherAccount can only read own teacher schedule and cannot access draft/admin workspace APIs.
  const ownOk = await authz.authorizeWorkspaceAccess(
    makeRequest({ userToken: teacherToken, workspaceHeader: 2 }),
    "teacher:read_own",
    { teacherId: 101 },
  );
  assert.equal(ownOk.ok, true);
  assert.equal(ownOk.role, "TEACHER");
  assert.equal(ownOk.teacherId, 101);

  const otherTeacher = await authz.authorizeWorkspaceAccess(
    makeRequest({ userToken: teacherToken, workspaceHeader: 2 }),
    "teacher:read_own",
    { teacherId: 102 },
  );
  assert.equal(otherTeacher.ok, false);
  assert.equal(otherTeacher.error.status, 403);

  for (const perm of ["workspace:read", "workspace:write", "workspace:manage"]) {
    const denied = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: teacherToken, workspaceHeader: 2 }), perm);
    assert.equal(denied.ok, false);
    assert.equal(denied.error.status, 403);
  }
  const bizTeacher = await wsSession.resolveBusinessWorkspace(makeRequest({ userToken: teacherToken, workspaceHeader: 2 }));
  assert.equal(bizTeacher.error.status, 403);

  // Scoped Prisma writes via Owner stay isolated between workspace 2 and workspace 3.
  const ws2Ctx = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: ownerToken, workspaceHeader: 2, method: "POST" }), "workspace:write");
  assert.equal(ws2Ctx.ok, true);
  await ws2Ctx.prisma.subject.create({ data: { code: "CS101", name: "วิทยาการ", periodsPerWeek: 2 } });

  const ownerWs3Token = await issueUserToken(10, 3);
  const ws3Ctx = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: ownerWs3Token, workspaceHeader: 3 }), "workspace:read");
  assert.equal(ws3Ctx.ok, true);
  assert.equal((await ws3Ctx.prisma.subject.findMany()).length, 0);
  assert.equal((await ws2Ctx.prisma.subject.findMany()).length, 1);
});

test("rejects outsiders, revoked members, expired sessions, workspace mismatch, and legacy admin accessing Google workspaces", async t => {
  const { root, authz, issueUserToken, issueAdminToken } = await setupHarness(t);

  // Outsider cannot access workspace 2 even if set as activeWorkspaceId or passed in options/header.
  const outsiderToken = await issueUserToken(14, 2);
  const outsiderRes = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: outsiderToken, workspaceHeader: 2 }), "workspace:read");
  assert.equal(outsiderRes.ok, false);
  assert.equal(outsiderRes.error.status, 403);
  const outsiderDirect = await authz.authorizeWorkspaceAccess(
    makeRequest({ userToken: outsiderToken, workspaceHeader: 2 }),
    "workspace:read",
    { workspaceId: 2 },
  );
  assert.equal(outsiderDirect.ok, false);
  assert.equal(outsiderDirect.error.status, 403);

  // Revoking membership immediately blocks subsequent requests with the existing session.
  const editorToken = await issueUserToken(11, 2);
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ userToken: editorToken, workspaceHeader: 2 }), "workspace:write")).ok, true);
  await root.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: 2, userId: 11 } } });
  const afterRevoke = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: editorToken, workspaceHeader: 2 }), "workspace:read");
  assert.equal(afterRevoke.ok, false);
  assert.equal(afterRevoke.error.status, 403);

  // Expired user session and forged/missing session return 401.
  const expiredToken = await issueUserToken(10, 2, new Date(0));
  const expiredRes = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: expiredToken, workspaceHeader: 2 }), "workspace:read");
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.error.status, 401);

  const noAuthRes = await authz.authorizeWorkspaceAccess(makeRequest({ workspaceHeader: 2 }), "workspace:read");
  assert.equal(noAuthRes.ok, false);
  assert.equal(noAuthRes.error.status, 401);

  // Mismatched workspace header returns 409.
  const ownerToken = await issueUserToken(10, 2);
  const mismatchRes = await authz.authorizeWorkspaceAccess(makeRequest({ userToken: ownerToken, workspaceHeader: 3 }), "workspace:read");
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.error.status, 409);
  assert.equal(mismatchRes.error.headers.get("x-timetable-workspace-mismatch"), "1");

  // Legacy admin keeps access to legacy workspace (1) and own workspace (4), but is denied on Google workspace (2).
  const adminLegacyToken = await issueAdminToken(1, 1);
  const legacyOk = await authz.authorizeWorkspaceAccess(makeRequest({ adminToken: adminLegacyToken, workspaceHeader: 1 }), "workspace:manage");
  assert.equal(legacyOk.ok, true);
  assert.equal(legacyOk.role, "LEGACY_ADMIN");

  const adminOwnToken = await issueAdminToken(1, 4);
  const ownAdminOk = await authz.authorizeWorkspaceAccess(makeRequest({ adminToken: adminOwnToken, workspaceHeader: 4 }), "workspace:manage");
  assert.equal(ownAdminOk.ok, true);
  assert.equal(ownAdminOk.workspaceId, 4);

  const adminGoogleDenied = await authz.authorizeWorkspaceAccess(
    makeRequest({ adminToken: adminLegacyToken, workspaceHeader: 2 }),
    "workspace:read",
    { workspaceId: 2 },
  );
  assert.equal(adminGoogleDenied.ok, false);
  assert.equal(adminGoogleDenied.error.status, 403);
});

test("regression: Viewer cannot access draft business APIs or write via resolveBusinessWorkspace (403 without mutating DB)", async t => {
  const { root, wsSession, issueUserToken } = await setupHarness(t);
  const viewerToken = await issueUserToken(12, 2);

  const beforeCount = await root.subject.count({ where: { workspaceId: 2 } });

  // Viewer cannot read draft/management business APIs (GET) or write (POST/PUT/PATCH/DELETE) via resolveBusinessWorkspace.
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
    const res = await wsSession.resolveBusinessWorkspace(
      makeRequest({ userToken: viewerToken, workspaceHeader: 2, method }),
    );
    assert.equal("error" in res, true, `expected error for Viewer ${method}`);
    assert.equal(res.error.status, 403, `expected 403 for Viewer ${method}`);
  }

  const afterCount = await root.subject.count({ where: { workspaceId: 2 } });
  assert.equal(afterCount, beforeCount);
});

test("regression: teacher:read_own requires same-workspace TeacherAccount, returns server teacherId, and is separate from admin permissions", async t => {
  const { authz, issueUserToken, issueAdminToken } = await setupHarness(t);

  // Linked teacher receives server-derived teacherId (101) even when no teacherId option is supplied.
  const teacherToken = await issueUserToken(13, 2);
  const selfCtx = await authz.authorizeWorkspaceAccess(
    makeRequest({ userToken: teacherToken, workspaceHeader: 2 }),
    "teacher:read_own",
  );
  assert.equal(selfCtx.ok, true);
  assert.equal(selfCtx.role, "TEACHER");
  assert.equal(selfCtx.teacherId, 101);

  // Requesting another teacher in same workspace (102) or another workspace (201) is denied with 403.
  for (const targetId of [102, 201]) {
    const denied = await authz.authorizeWorkspaceAccess(
      makeRequest({ userToken: teacherToken, workspaceHeader: 2 }),
      "teacher:read_own",
      { teacherId: targetId },
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.error.status, 403);
  }

  // Same user has no TeacherAccount in workspace 3 -> denied with 403.
  const teacherWs3Token = await issueUserToken(13, 3);
  const wrongWs = await authz.authorizeWorkspaceAccess(
    makeRequest({ userToken: teacherWs3Token, workspaceHeader: 3 }),
    "teacher:read_own",
  );
  assert.equal(wrongWs.ok, false);
  assert.equal(wrongWs.error.status, 403);

  // Unlinked Owner/Editor/Viewer and Legacy Admin cannot use `teacher:read_own` (admin permissions are separate).
  const ownerToken = await issueUserToken(10, 2);
  const editorToken = await issueUserToken(11, 2);
  const viewerToken = await issueUserToken(12, 2);
  const adminToken = await issueAdminToken(1, 1);

  for (const req of [
    makeRequest({ userToken: ownerToken, workspaceHeader: 2 }),
    makeRequest({ userToken: editorToken, workspaceHeader: 2 }),
    makeRequest({ userToken: viewerToken, workspaceHeader: 2 }),
    makeRequest({ adminToken, workspaceHeader: 1 }),
  ]) {
    const denied = await authz.authorizeWorkspaceAccess(req, "teacher:read_own");
    assert.equal(denied.ok, false);
    assert.equal(denied.error.status, 403);
  }

  // Owner/Editor/Legacy Admin manage/read teacher timetables via workspace:read / workspace:write instead.
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ userToken: ownerToken, workspaceHeader: 2 }), "workspace:read")).ok, true);
  assert.equal((await authz.authorizeWorkspaceAccess(makeRequest({ adminToken, workspaceHeader: 1 }), "workspace:write")).ok, true);
});

test("regression: missing or mismatched x-timetable-workspace header returns 409 for Google users and non-legacy Admin", async t => {
  const { authz, wsSession, issueUserToken, issueAdminToken } = await setupHarness(t);

  // Google user in workspace 2: missing header or mismatched header returns 409.
  const ownerToken = await issueUserToken(10, 2);
  for (const headerVal of [null, 1, 3]) {
    const authzRes = await authz.authorizeWorkspaceAccess(
      makeRequest({ userToken: ownerToken, workspaceHeader: headerVal }),
      "workspace:read",
    );
    assert.equal(authzRes.ok, false);
    assert.equal(authzRes.error.status, 409);
    assert.equal(authzRes.error.headers.get("x-timetable-workspace-mismatch"), "1");

    const bizRes = await wsSession.resolveBusinessWorkspace(
      makeRequest({ userToken: ownerToken, workspaceHeader: headerVal }),
    );
    assert.equal(bizRes.error.status, 409);
    assert.equal(bizRes.error.headers.get("x-timetable-workspace-mismatch"), "1");
  }

  // Admin in non-legacy workspace 4: missing header or mismatched header returns 409.
  const adminNonLegacyToken = await issueAdminToken(1, 4);
  for (const headerVal of [null, 1, 2]) {
    const authzRes = await authz.authorizeWorkspaceAccess(
      makeRequest({ adminToken: adminNonLegacyToken, workspaceHeader: headerVal }),
      "workspace:read",
    );
    assert.equal(authzRes.ok, false);
    assert.equal(authzRes.error.status, 409);
    assert.equal(authzRes.error.headers.get("x-timetable-workspace-mismatch"), "1");

    const bizRes = await wsSession.resolveBusinessWorkspace(
      makeRequest({ adminToken: adminNonLegacyToken, workspaceHeader: headerVal }),
    );
    assert.equal(bizRes.error.status, 409);
  }

  // Admin in legacy workspace 1: missing header is still accepted per legacy policy, mismatched header returns 409.
  const adminLegacyToken = await issueAdminToken(1, 1);
  assert.equal(
    (await authz.authorizeWorkspaceAccess(makeRequest({ adminToken: adminLegacyToken, workspaceHeader: null }), "workspace:read")).ok,
    true,
  );
  const legacyMismatch = await authz.authorizeWorkspaceAccess(
    makeRequest({ adminToken: adminLegacyToken, workspaceHeader: 4 }),
    "workspace:read",
  );
  assert.equal(legacyMismatch.ok, false);
  assert.equal(legacyMismatch.error.status, 409);
});

