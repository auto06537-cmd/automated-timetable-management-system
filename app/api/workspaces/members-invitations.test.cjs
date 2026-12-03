// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /workspaces/members-invitations ตาม test ด้านล่าง.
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
  "20261203_schedule_version_term_fk",
  "20261204_subject_room_rules",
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
function makeReq({ method = "GET", body, userToken, adminToken, workspaceHeader, origin = "https://timetable.example" } = {}) {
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
    headers,
    cookies: { get: name => cookiesMap.get(name) },
    body: stream,
    text: async () => rawBody,
    json: async () => body,
  };
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "ws-members-test-"));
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
        (13, 'sub-other', 'other@school.test', CURRENT_TIMESTAMP, 'Other');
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
  const cloneMod = transpile("lib/workspace-clone.ts", {});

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

  const workspacesRoute = transpile("app/api/workspaces/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/prisma": { prisma: root },
    "@/lib/workspace-session": wsExports,
    "@/lib/workspace-clone": cloneMod,
    "@/lib/request-json": reqJson,
    "../schedules/data": schedData,
  });
  const membersRoute = transpile("app/api/workspaces/[id]/members/route.ts", {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });
  const invitationsRoute = transpile("app/api/workspaces/[id]/invitations/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });
  const acceptRoute = transpile("app/api/invitations/accept/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/prisma": { prisma: root },
    "@/lib/request-json": reqJson,
    "@/lib/workspace-session": wsExports,
    "@/app/api/schedules/data": schedData,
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

  return {
    root,
    wp,
    authz: authzExports,
    workspacesRoute,
    membersRoute,
    invitationsRoute,
    acceptRoute,
    issueUserToken,
  };
}

test("Google user create/clone assigns OWNER in same transaction, clone excludes members/invitations, and A/B data stay isolated", async t => {
  const h = await setupHarness(t);
  const ownerToken = await h.issueUserToken(10);

  // Create workspace A
  const createA = await h.workspacesRoute.POST(makeReq({
    method: "POST",
    userToken: ownerToken,
    body: { action: "create", name: "ชุดงาน A" },
  }));
  assert.equal(createA.status, 201);
  const wsA = createA.body.id;

  // Owner is automatically OWNER in WorkspaceMember and sees only their workspaces (not legacy).
  const listRes = await h.workspacesRoute.GET(makeReq({ userToken: ownerToken }));
  assert.equal(listRes.status, 200);
  assert.deepEqual(listRes.body.workspaces.map(w => ({ id: w.id, role: w.role })), [{ id: wsA, role: "OWNER" }]);
  assert.equal(listRes.body.activeId, wsA);

  // Add a subject and an extra member + invitation to workspace A.
  const prismaA = h.wp.workspacePrisma(wsA);
  const subjA = await prismaA.subject.create({ data: { code: "MATH101", name: "คณิต A", periodsPerWeek: 2 } });
  await h.root.workspaceMember.create({ data: { workspaceId: wsA, userId: 11, role: "EDITOR" } });
  await h.invitationsRoute.POST(
    makeReq({ method: "POST", userToken: ownerToken, body: { email: "viewer@school.test", role: "VIEWER" } }),
    { params: { id: String(wsA) } },
  );

  // Clone workspace A -> workspace B.
  const cloneRes = await h.workspacesRoute.POST(makeReq({
    method: "POST",
    userToken: ownerToken,
    body: { action: "clone", id: wsA, name: "ชุดงาน B" },
  }));
  assert.equal(cloneRes.status, 201);
  const wsB = cloneRes.body.id;

  // Clone has only the cloner as OWNER, no copied members or invitations, and duplicate subject code works independently.
  const membersB = await h.root.workspaceMember.findMany({ where: { workspaceId: wsB } });
  assert.deepEqual(membersB.map(m => ({ userId: m.userId, role: m.role })), [{ userId: 10, role: "OWNER" }]);
  assert.equal(await h.root.workspaceInvitation.count({ where: { workspaceId: wsB } }), 0);

  const prismaB = h.wp.workspacePrisma(wsB);
  const subjectsB = await prismaB.subject.findMany();
  assert.equal(subjectsB.length, 1);
  assert.equal(subjectsB[0].code, "MATH101");
  assert.notEqual(subjectsB[0].id, subjA.id);
  // Cross-workspace read/delete by ID from A cannot touch B.
  assert.equal(await prismaB.subject.findUnique({ where: { id: subjA.id } }), null);
  assert.equal((await prismaB.subject.deleteMany({ where: { id: subjA.id } })).count, 0);
  assert.equal(await prismaA.subject.count(), 1);
});

test("invitations enforce email match, expiry, revoke, single-use concurrency, and member removal revokes access immediately", async t => {
  const h = await setupHarness(t);
  const ownerToken = await h.issueUserToken(10);
  const editorToken = await h.issueUserToken(11);
  const viewerToken = await h.issueUserToken(12);
  const otherToken = await h.issueUserToken(13);

  const createRes = await h.workspacesRoute.POST(makeReq({
    method: "POST",
    userToken: ownerToken,
    body: { action: "create", name: "ชุดเชิญสมาชิก" },
  }));
  const wsId = createRes.body.id;

  // Owner invites editor@school.test
  const invRes = await h.invitationsRoute.POST(
    makeReq({ method: "POST", userToken: ownerToken, body: { email: "Editor@School.Test", role: "EDITOR" } }),
    { params: { id: String(wsId) } },
  );
  assert.equal(invRes.status, 201);
  const inviteToken = new URL(invRes.body.inviteUrl).searchParams.get("token");
  assert.ok(inviteToken && inviteToken.length >= 32);

  // DB stores only tokenHash, never raw token.
  const storedInv = await h.root.workspaceInvitation.findUnique({ where: { id: invRes.body.invitation.id } });
  assert.equal(storedInv.tokenHash, createHash("sha256").update(inviteToken).digest("hex"));
  assert.notEqual(storedInv.tokenHash, inviteToken);

  // Wrong email cannot accept (403).
  const wrongEmailRes = await h.acceptRoute.POST(makeReq({
    method: "POST",
    userToken: otherToken,
    body: { token: inviteToken },
  }));
  assert.equal(wrongEmailRes.status, 403);

  // Concurrent accept for same invitation succeeds only once.
  const [accept1, accept2] = await Promise.all([
    h.acceptRoute.POST(makeReq({ method: "POST", userToken: editorToken, body: { token: inviteToken } })),
    h.acceptRoute.POST(makeReq({ method: "POST", userToken: editorToken, body: { token: inviteToken } })),
  ]);
  const statuses = [accept1.status, accept2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  // Reuse after accepted fails with 409.
  const reuseRes = await h.acceptRoute.POST(makeReq({
    method: "POST",
    userToken: editorToken,
    body: { token: inviteToken },
  }));
  assert.equal(reuseRes.status, 409);

  // Editor cannot manage members or send invitations (403).
  assert.equal(
    (await h.membersRoute.GET(makeReq({ userToken: editorToken }), { params: { id: String(wsId) } })).status,
    403,
  );
  assert.equal(
    (await h.invitationsRoute.POST(
      makeReq({ method: "POST", userToken: editorToken, body: { email: "viewer@school.test", role: "VIEWER" } }),
      { params: { id: String(wsId) } },
    )).status,
    403,
  );

  // Revoked invitation cannot be accepted (409).
  const inv2 = await h.invitationsRoute.POST(
    makeReq({ method: "POST", userToken: ownerToken, body: { email: "viewer@school.test", role: "VIEWER" } }),
    { params: { id: String(wsId) } },
  );
  const inv2Token = new URL(inv2.body.inviteUrl).searchParams.get("token");
  const revokeRes = await h.invitationsRoute.DELETE(
    makeReq({ method: "DELETE", userToken: ownerToken, body: { invitationId: inv2.body.invitation.id } }),
    { params: { id: String(wsId) } },
  );
  assert.equal(revokeRes.status, 200);
  assert.equal(
    (await h.acceptRoute.POST(makeReq({ method: "POST", userToken: viewerToken, body: { token: inv2Token } }))).status,
    409,
  );

  // Expired invitation cannot be accepted (410).
  const inv3 = await h.invitationsRoute.POST(
    makeReq({ method: "POST", userToken: ownerToken, body: { email: "viewer@school.test", role: "VIEWER" } }),
    { params: { id: String(wsId) } },
  );
  const inv3Token = new URL(inv3.body.inviteUrl).searchParams.get("token");
  await h.root.workspaceInvitation.update({
    where: { id: inv3.body.invitation.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal(
    (await h.acceptRoute.POST(makeReq({ method: "POST", userToken: viewerToken, body: { token: inv3Token } }))).status,
    410,
  );

  // Last Owner cannot be demoted or removed (409).
  assert.equal(
    (await h.membersRoute.PATCH(
      makeReq({ method: "PATCH", userToken: ownerToken, body: { userId: 10, role: "EDITOR" } }),
      { params: { id: String(wsId) } },
    )).status,
    409,
  );
  assert.equal(
    (await h.membersRoute.DELETE(
      makeReq({ method: "DELETE", userToken: ownerToken, body: { userId: 10 } }),
      { params: { id: String(wsId) } },
    )).status,
    409,
  );

  // Removing Editor immediately blocks subsequent requests to that workspace (403).
  assert.equal(
    (await h.authz.authorizeWorkspaceAccess(makeReq({ userToken: editorToken, workspaceHeader: wsId }), "workspace:write")).ok,
    true,
  );
  const delEditor = await h.membersRoute.DELETE(
    makeReq({ method: "DELETE", userToken: ownerToken, body: { userId: 11 } }),
    { params: { id: String(wsId) } },
  );
  assert.equal(delEditor.status, 200);
  const afterRemove = await h.authz.authorizeWorkspaceAccess(
    makeReq({ userToken: editorToken, workspaceHeader: wsId }),
    "workspace:read",
  );
  assert.equal(afterRemove.ok, false);
  assert.equal(afterRemove.error.status, 403);
});
