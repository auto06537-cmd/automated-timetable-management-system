// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /auth/google ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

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
  // ผูก mock module เข้ากับ exports ของ route ที่ transpile แล้ว.
  function wrap(body, status, headers, location) {
    const cookieValues = new Map();
    return {
      body,
      status,
      location,
      headers: new Headers(headers ?? {}),
      cookieValues,
      cookies: {
        set: (name, value, attrs) => cookieValues.set(name, { value, ...attrs }),
      },
    };
  }
  return {
    json: (body, init = {}) => wrap(body, init.status ?? 200, init.headers, null),
    redirect: (url, init = {}) => wrap(null, init.status ?? 307, init.headers, String(url)),
  };
}

// ลงลายเซ็น JWT สำหรับจำลองผู้ใช้หรือผู้ดูแล.
function signTestJwt(privateKey, header, payload) {
  const rawHeader = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const rawPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${rawHeader}.${rawPayload}`, "utf8"), privateKey).toString("base64url");
  return `${rawHeader}.${rawPayload}.${signature}`;
}

// เตรียมฐานข้อมูลและ mock Google OIDC สำหรับทดสอบ callback.
async function setupGoogleHarness(t) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key-1", alg: "RS256", use: "sig" };
  const wrongKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  const folder = mkdtempSync(join(tmpdir(), "google-oidc-test-"));
  const dbPath = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    migrations.forEach(name => applyMigration(sqlite, name));
    sqlite.exec("INSERT INTO Admin (id, username, password) VALUES (1, 'admin', 'hash');");
  } finally {
    sqlite.close();
  }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + dbPath.replaceAll("\\", "/") } } });
  const prevEnv = {
    APP_ORIGIN: process.env.APP_ORIGIN,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  };
  process.env.APP_ORIGIN = "https://timetable.example";
  process.env.GOOGLE_CLIENT_ID = "google-client-id.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "google-client-secret-fixture";

  const prevFetch = globalThis.fetch;
  let nextTokenResponse = { ok: true, idToken: "" };
  let lastTokenBody = "";

  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href === "https://www.googleapis.com/oauth2/v3/certs") {
      return { ok: true, json: async () => ({ keys: [publicJwk] }) };
    }
    if (href === "https://oauth2.googleapis.com/token") {
      lastTokenBody = String(init?.body ?? "");
      return {
        ok: nextTokenResponse.ok,
        json: async () => ({ id_token: nextTokenResponse.idToken }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  };

  t.after(async () => {
    globalThis.fetch = prevFetch;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.GOOGLE_CLIENT_ID = prevEnv.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = prevEnv.GOOGLE_CLIENT_SECRET;
    await root.$disconnect();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    rmdirSync(folder);
  });

  const nextServer = { NextResponse: makeNextResponse() };
  const auth = transpile("lib/auth.ts", {
    "next/server": nextServer,
    "./prisma": { prisma: root },
  });
  const googleOidc = transpile("lib/google-oidc.ts", {
    "./auth": auth,
  });
  const wp = transpile("lib/workspace-prisma.ts", {
    "./prisma": { prisma: root },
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

  const startRoute = transpile("app/api/auth/google/start/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/google-oidc": googleOidc,
  });
  const callbackRoute = transpile("app/api/auth/google/callback/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/google-oidc": googleOidc,
    "@/lib/prisma": { prisma: root },
  });
  const logoutRoute = transpile("app/api/auth/logout/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
  });

  // ประกอบ request จำลองพร้อม cookies ที่ route ตรวจ.
  function makeReq(urlString, { cookies = {}, headers = {}, method = "GET" } = {}) {
    const parsed = new URL(urlString, "https://timetable.example");
    return {
      method,
      nextUrl: parsed,
      headers: new Headers(headers),
      cookies: { get: name => (cookies[name] !== undefined ? { value: cookies[name] } : undefined) },
    };
  }

  // สร้าง Google ID token ทดสอบพร้อม claims และลายเซ็น.
  function makeIdToken(overrides = {}, signingKey = privateKey) {
    const nowSec = Math.floor(Date.now() / 1000);
    return signTestJwt(
      signingKey,
      { alg: "RS256", typ: "JWT", kid: "test-key-1" },
      {
        iss: "https://accounts.google.com",
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: "google-sub-1001",
        email: "Teacher.One@School.Example",
        email_verified: true,
        name: "ครูหนึ่ง",
        nonce: "",
        iat: nowSec - 10,
        exp: nowSec + 300,
        ...overrides,
      },
    );
  }

  return {
    root,
    auth,
    googleOidc,
    wsSession: wsExports,
    authz: authzExports,
    startRoute,
    callbackRoute,
    logoutRoute,
    makeReq,
    makeIdToken,
    wrongPrivateKey: wrongKeys.privateKey,
    setTokenResponse: (idToken, ok = true) => { nextTokenResponse = { ok, idToken }; },
    getLastTokenBody: () => lastTokenBody,
  };
}

test("Google OIDC start rejects external redirects and sets PKCE/state/nonce cookie", async t => {
  const h = await setupGoogleHarness(t);

  for (const badNext of ["https://evil.example/steal", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
    const denied = await h.startRoute.GET(h.makeReq(`/api/auth/google/start?next=${encodeURIComponent(badNext)}`));
    assert.equal(denied.status, 400);
  }

  const ok = await h.startRoute.GET(h.makeReq("/api/auth/google/start?next=%2Fworkspaces%3Ftab%3Dmembers"));
  assert.equal(ok.status, 302);
  const authUrl = new URL(ok.location);
  assert.equal(authUrl.origin, "https://accounts.google.com");
  assert.equal(authUrl.searchParams.get("response_type"), "code");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.get("redirect_uri"), "https://timetable.example/api/auth/google/callback");

  const flowCookie = ok.cookieValues.get("google_oidc_flow");
  assert.equal(flowCookie.httpOnly, true);
  assert.equal(flowCookie.sameSite, "lax");
  assert.equal(flowCookie.secure, true);

  const flow = h.googleOidc.decodeOidcFlowCookie(flowCookie.value);
  assert.equal(flow.state, authUrl.searchParams.get("state"));
  assert.equal(flow.nonce, authUrl.searchParams.get("nonce"));
  assert.equal(flow.redirectTo, "/workspaces?tab=members");
  const expectedChallenge = createHash("sha256").update(flow.codeVerifier).digest("base64url");
  assert.equal(authUrl.searchParams.get("code_challenge"), expectedChallenge);
});

test("Google OIDC callback verifies token, keeps same account on email change, revokes admin session, and supports logout", async t => {
  const h = await setupGoogleHarness(t);

  // Pre-existing AdminSession on the same browser should be revoked when user signs in with Google.
  const adminSess = await h.auth.createAdminSession(1, h.makeReq("/"));

  const startRes = await h.startRoute.GET(h.makeReq("/api/auth/google/start?next=%2Fworkspaces"));
  const flowCookieValue = startRes.cookieValues.get("google_oidc_flow").value;
  const flow = h.googleOidc.decodeOidcFlowCookie(flowCookieValue);

  h.setTokenResponse(h.makeIdToken({ nonce: flow.nonce, sub: "sub-stable-1", email: "First@Example.Test" }));
  const cbRes = await h.callbackRoute.GET(
    h.makeReq(`/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(flow.state)}`, {
      cookies: { google_oidc_flow: flowCookieValue, admin_session: adminSess.token },
    }),
  );

  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.location, "https://timetable.example/workspaces");
  assert.match(h.getLastTokenBody(), new RegExp(`code_verifier=${flow.codeVerifier}`));

  const userCookie = cbRes.cookieValues.get("user_session");
  assert.ok(userCookie && userCookie.value.length === 43);
  assert.equal(userCookie.httpOnly, true);
  assert.equal(userCookie.secure, true);
  assert.equal(cbRes.cookieValues.get("admin_session").value, "");
  assert.equal(+cbRes.cookieValues.get("admin_session").expires, 0);
  assert.equal(cbRes.cookieValues.get("google_oidc_flow").value, "");

  // Admin session row was revoked in DB; only hashed user session exists.
  assert.equal(await h.root.adminSession.count(), 0);
  const storedSessions = await h.root.userSession.findMany();
  assert.equal(storedSessions.length, 1);
  assert.equal(storedSessions[0].tokenHash, createHash("sha256").update(userCookie.value).digest("hex"));
  assert.notEqual(storedSessions[0].tokenHash, userCookie.value);

  const usersAfterFirst = await h.root.userAccount.findMany();
  assert.equal(usersAfterFirst.length, 1);
  assert.equal(usersAfterFirst[0].email, "first@example.test");

  // Re-login with same Google sub but changed email updates existing account without creating a duplicate.
  const start2 = await h.startRoute.GET(h.makeReq("/api/auth/google/start"));
  const flow2Raw = start2.cookieValues.get("google_oidc_flow").value;
  const flow2 = h.googleOidc.decodeOidcFlowCookie(flow2Raw);
  h.setTokenResponse(h.makeIdToken({ nonce: flow2.nonce, sub: "sub-stable-1", email: "Renamed@Example.Test" }));
  const cb2 = await h.callbackRoute.GET(
    h.makeReq(`/api/auth/google/callback?code=auth-code-2&state=${encodeURIComponent(flow2.state)}`, {
      cookies: { google_oidc_flow: flow2Raw, user_session: userCookie.value },
    }),
  );
  assert.equal(cb2.status, 302);
  const usersAfterRename = await h.root.userAccount.findMany();
  assert.equal(usersAfterRename.length, 1);
  assert.equal(usersAfterRename[0].id, usersAfterFirst[0].id);
  assert.equal(usersAfterRename[0].email, "renamed@example.test");

  // Logout revokes the user session so it can no longer be used.
  const activeUserToken = cb2.cookieValues.get("user_session").value;
  assert.ok(await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: activeUserToken } })));
  const logoutRes = await h.logoutRoute.POST(
    h.makeReq("/api/auth/logout", {
      method: "POST",
      headers: { origin: "https://timetable.example" },
      cookies: { user_session: activeUserToken },
    }),
  );
  assert.equal(logoutRes.status, 200);
  assert.equal(logoutRes.cookieValues.get("user_session").value, "");
  assert.equal(await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: activeUserToken } })), null);
});

test("Google OIDC callback rejects bad state, bad nonce, expired token, wrong aud/iss, bad signature, and unverified email", async t => {
  const h = await setupGoogleHarness(t);

  // เริ่ม OIDC flow ด้วย request จำลองและเก็บ state/cookie.
  async function startFlow() {
    const res = await h.startRoute.GET(h.makeReq("/api/auth/google/start"));
    const raw = res.cookieValues.get("google_oidc_flow").value;
    return { raw, flow: h.googleOidc.decodeOidcFlowCookie(raw) };
  }

  // Bad state -> 400
  {
    const { raw } = await startFlow();
    const res = await h.callbackRoute.GET(
      h.makeReq("/api/auth/google/callback?code=c&state=wrong-state", { cookies: { google_oidc_flow: raw } }),
    );
    assert.equal(res.status, 400);
  }

  const invalidCases = [
    { name: "bad nonce", overrides: { nonce: "different-nonce" } },
    { name: "expired token", overrides: { exp: Math.floor(Date.now() / 1000) - 60 } },
    { name: "wrong aud", overrides: { aud: "other-client.apps.googleusercontent.com" } },
    { name: "wrong iss", overrides: { iss: "https://evil.example" } },
    { name: "unverified email", overrides: { email_verified: false } },
    { name: "bad signature", overrides: {}, key: h.wrongPrivateKey },
  ];

  for (const tc of invalidCases) {
    const { raw, flow } = await startFlow();
    h.setTokenResponse(h.makeIdToken({ nonce: flow.nonce, ...tc.overrides }, tc.key));
    const res = await h.callbackRoute.GET(
      h.makeReq(`/api/auth/google/callback?code=c&state=${encodeURIComponent(flow.state)}`, {
        cookies: { google_oidc_flow: raw },
      }),
    );
    assert.equal(res.status, 401, `expected 401 for ${tc.name}`);
    assert.equal(res.cookieValues.get("user_session"), undefined, `no user_session for ${tc.name}`);
  }

  assert.equal(await h.root.userSession.count(), 0);
  assert.equal(await h.root.userAccount.count(), 0);
});

test("when both admin_session and user_session cookies are sent, getAuthenticatedSession honors the most recently created session", async t => {
  const h = await setupGoogleHarness(t);
  const user = await h.root.userAccount.create({
    data: { googleSubject: "sub-dual", email: "dual@example.test", displayName: "Dual" },
  });

  const adminToken = "A".repeat(43);
  const userToken = "U".repeat(43);
  await h.root.adminSession.create({
    data: {
      tokenHash: createHash("sha256").update(adminToken).digest("hex"),
      adminId: 1,
      createdAt: new Date("2026-11-29T01:00:00Z"),
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    },
  });
  await h.root.userSession.create({
    data: {
      tokenHash: createHash("sha256").update(userToken).digest("hex"),
      userId: user.id,
      createdAt: new Date("2026-11-29T02:00:00Z"),
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    },
  });

  const req = h.makeReq("/", { cookies: { admin_session: adminToken, user_session: userToken } });
  const latestIsUser = await h.wsSession.getAuthenticatedSession(req);
  assert.equal(latestIsUser.kind, "user");
  assert.equal(latestIsUser.userId, user.id);

  // If Admin logs in more recently, Admin session takes precedence.
  await h.root.adminSession.update({
    where: { tokenHash: createHash("sha256").update(adminToken).digest("hex") },
    data: { createdAt: new Date("2026-11-29T03:00:00Z") },
  });
  const latestIsAdmin = await h.wsSession.getAuthenticatedSession(req);
  assert.equal(latestIsAdmin.kind, "admin");
  assert.equal(latestIsAdmin.adminId, 1);
});

test("switching Google login from account A to account B revokes A's browser session and activates B", async t => {
  const h = await setupGoogleHarness(t);

  // Seed accounts A and B with separate workspaces.
  const userA = await h.root.userAccount.create({
    data: { googleSubject: "sub-account-a", email: "account-a@school.test", displayName: "Account A" },
  });
  const userB = await h.root.userAccount.create({
    data: { googleSubject: "sub-account-b", email: "account-b@school.test", displayName: "Account B" },
  });
  const wsA = await h.root.workspace.create({ data: { name: "ชุดงาน A", createdBy: userA.id } });
  const wsB = await h.root.workspace.create({ data: { name: "ชุดงาน B", createdBy: userB.id } });
  await h.root.workspaceMember.createMany({
    data: [
      { workspaceId: wsA.id, userId: userA.id, role: "OWNER" },
      { workspaceId: wsB.id, userId: userB.id, role: "OWNER" },
    ],
  });

  // Another device for account A should remain untouched when this browser switches accounts.
  const otherDeviceA = await h.auth.createUserSession(userA.id, h.makeReq("/"), wsA.id);

  // 1. Login as account A on this browser.
  const startA = await h.startRoute.GET(h.makeReq("/api/auth/google/start"));
  const flowARaw = startA.cookieValues.get("google_oidc_flow").value;
  const flowA = h.googleOidc.decodeOidcFlowCookie(flowARaw);
  h.setTokenResponse(h.makeIdToken({ nonce: flowA.nonce, sub: userA.googleSubject, email: userA.email, name: "Account A" }));
  const cbA = await h.callbackRoute.GET(
    h.makeReq(`/api/auth/google/callback?code=code-a&state=${encodeURIComponent(flowA.state)}`, {
      cookies: { google_oidc_flow: flowARaw },
    }),
  );
  assert.equal(cbA.status, 302);
  const tokenA = cbA.cookieValues.get("user_session").value;
  assert.equal((await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: tokenA } }))).userId, userA.id);
  const accessA = await h.authz.authorizeWorkspaceAccess(
    h.makeReq("/", { cookies: { user_session: tokenA }, headers: { "x-timetable-workspace": String(wsA.id) } }),
    "workspace:read",
  );
  assert.equal(accessA.ok, true);
  assert.equal(accessA.actorId, userA.id);

  // 2. Switch login on the same browser from A to B (tokenA present on /start and /callback).
  const startB = await h.startRoute.GET(
    h.makeReq("/api/auth/google/start", { cookies: { user_session: tokenA } }),
  );
  const flowBRaw = startB.cookieValues.get("google_oidc_flow").value;
  const flowB = h.googleOidc.decodeOidcFlowCookie(flowBRaw);
  assert.equal(flowB.previousUserTokenHash, createHash("sha256").update(tokenA).digest("hex"));

  h.setTokenResponse(h.makeIdToken({ nonce: flowB.nonce, sub: userB.googleSubject, email: userB.email, name: "Account B" }));
  const cbB = await h.callbackRoute.GET(
    h.makeReq(`/api/auth/google/callback?code=code-b&state=${encodeURIComponent(flowB.state)}`, {
      cookies: { google_oidc_flow: flowBRaw, user_session: tokenA },
    }),
  );
  assert.equal(cbB.status, 302);
  const tokenB = cbB.cookieValues.get("user_session").value;
  assert.notEqual(tokenB, tokenA);

  // Old session of A is revoked and rejected (null / 401); B's new session works and stays isolated from wsA.
  assert.equal(await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: tokenA } })), null);
  const oldADenied = await h.authz.authorizeWorkspaceAccess(
    h.makeReq("/", { cookies: { user_session: tokenA }, headers: { "x-timetable-workspace": String(wsA.id) } }),
    "workspace:read",
  );
  assert.equal(oldADenied.ok, false);
  assert.equal(oldADenied.error.status, 401);

  assert.equal((await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: tokenB } }))).userId, userB.id);
  const accessB = await h.authz.authorizeWorkspaceAccess(
    h.makeReq("/", { cookies: { user_session: tokenB }, headers: { "x-timetable-workspace": String(wsB.id) } }),
    "workspace:read",
  );
  assert.equal(accessB.ok, true);
  assert.equal(accessB.actorId, userB.id);

  const bOnWsA = await h.authz.authorizeWorkspaceAccess(
    h.makeReq("/", { cookies: { user_session: tokenB }, headers: { "x-timetable-workspace": String(wsA.id) } }),
    "workspace:read",
    { workspaceId: wsA.id },
  );
  assert.equal(bOnWsA.ok, false);
  assert.equal(bOnWsA.error.status, 403);

  // Account A's separate browser/device session is still valid.
  assert.equal(
    (await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: otherDeviceA.token } }))).userId,
    userA.id,
  );

  // 3. Even if the prior user_session cookie was only sent on /start and omitted on /callback,
  // switching back from B to A still revokes B's prior browser session via flow.previousUserTokenHash.
  const startA2 = await h.startRoute.GET(
    h.makeReq("/api/auth/google/start", { cookies: { user_session: tokenB } }),
  );
  const flowA2Raw = startA2.cookieValues.get("google_oidc_flow").value;
  const flowA2 = h.googleOidc.decodeOidcFlowCookie(flowA2Raw);
  h.setTokenResponse(h.makeIdToken({ nonce: flowA2.nonce, sub: userA.googleSubject, email: userA.email, name: "Account A" }));
  const cbA2 = await h.callbackRoute.GET(
    h.makeReq(`/api/auth/google/callback?code=code-a2&state=${encodeURIComponent(flowA2.state)}`, {
      cookies: { google_oidc_flow: flowA2Raw },
    }),
  );
  assert.equal(cbA2.status, 302);
  const tokenA2 = cbA2.cookieValues.get("user_session").value;
  assert.equal(await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: tokenB } })), null);
  assert.equal((await h.auth.readUserSession(h.makeReq("/", { cookies: { user_session: tokenA2 } }))).userId, userA.id);
});
