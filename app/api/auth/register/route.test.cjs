// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /auth/register ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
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
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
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

// ประกอบ request จำลองพร้อม cookies ที่ route ตรวจ.
function makeReq({
  method = "POST",
  body,
  userToken,
  adminToken,
  cookies = {},
  origin = "https://timetable.example",
  peerIp = "10.0.0.1",
  forwardedFor,
  contentType = "application/json",
  workspaceHeader,
  url = "https://timetable.example/",
} = {}) {
  const cookiesMap = new Map();
  for (const [k, v] of Object.entries(cookies)) cookiesMap.set(k, { value: v });
  if (userToken) cookiesMap.set("user_session", { value: userToken });
  if (adminToken) cookiesMap.set("admin_session", { value: adminToken });

  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (forwardedFor) headers.set("x-forwarded-for", forwardedFor);
  if (body !== undefined && contentType) headers.set("content-type", contentType);
  if (workspaceHeader !== undefined && workspaceHeader !== null) {
    headers.set("x-timetable-workspace", String(workspaceHeader));
  }

  const rawBody = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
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
    ip: peerIp,
    url,
    nextUrl: new URL(url),
    headers,
    cookies: { get: name => cookiesMap.get(name) },
    body: stream,
    text: async () => rawBody,
    json: async () => body,
  };
}

// ลงลายเซ็น JWT สำหรับจำลองผู้ใช้หรือผู้ดูแล.
function signTestJwt(privateKey, header, payload) {
  const rawHeader = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const rawPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${rawHeader}.${rawPayload}`, "utf8"), privateKey).toString("base64url");
  return `${rawHeader}.${rawPayload}.${signature}`;
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t, opts = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "reg-test-key", alg: "RS256", use: "sig" };

  const folder = mkdtempSync(join(tmpdir(), "email-reg-test-"));
  const dbPath = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(dbPath);
  try {
    migrations.forEach(name => applyMigration(sqlite, name));
    sqlite.exec(`
      INSERT INTO Admin (id, username, password) VALUES (1, 'admin', 'hash');
      INSERT INTO UserAccount (id, googleSubject, email, emailVerifiedAt, displayName)
        VALUES (10, 'sub-google-owner', 'owner@school.test', CURRENT_TIMESTAMP, 'Google Owner');
      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดของ Owner', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES (2, 10, 'OWNER');
      INSERT INTO Teacher (workspaceId, id, code, name) VALUES (2, 101, 'T101', 'ครูตัวอย่าง');
    `);
  } finally {
    sqlite.close();
  }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + dbPath.replaceAll("\\", "/") } } });
  const prevEnv = {
    APP_ORIGIN: process.env.APP_ORIGIN,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    TRUSTED_PROXY_IPS: process.env.TRUSTED_PROXY_IPS,
    TRUSTED_PROXY_HEADER: process.env.TRUSTED_PROXY_HEADER,
    AUTH_MAX_CONCURRENT_BCRYPT: process.env.AUTH_MAX_CONCURRENT_BCRYPT,
    NODE_ENV: process.env.NODE_ENV,
    AUTH_LOCAL_VERIFY_PREVIEW: process.env.AUTH_LOCAL_VERIFY_PREVIEW,
    MAIL_WEBHOOK_URL: process.env.MAIL_WEBHOOK_URL,
    MAIL_FROM: process.env.MAIL_FROM,
    MAIL_API_KEY: process.env.MAIL_API_KEY,
    MAIL_WEBHOOK_TIMEOUT_MS: process.env.MAIL_WEBHOOK_TIMEOUT_MS,
  };
  process.env.APP_ORIGIN = opts.appOrigin ?? "https://timetable.example";
  process.env.GOOGLE_CLIENT_ID = "google-client-id.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "google-client-secret-fixture";
  process.env.TRUSTED_PROXY_IPS = opts.trustedProxyIps ?? "";
  process.env.TRUSTED_PROXY_HEADER = opts.trustedProxyHeader ?? "x-forwarded-for";
  process.env.AUTH_MAX_CONCURRENT_BCRYPT = String(opts.maxConcurrentBcrypt ?? 4);
  process.env.NODE_ENV = opts.nodeEnv ?? "test";
  process.env.AUTH_LOCAL_VERIFY_PREVIEW = opts.localVerifyPreview ?? "";
  process.env.MAIL_WEBHOOK_URL = opts.mailWebhookUrl ?? "";
  process.env.MAIL_FROM = opts.mailFrom ?? "";
  process.env.MAIL_API_KEY = opts.mailApiKey ?? "";
  process.env.MAIL_WEBHOOK_TIMEOUT_MS = opts.mailWebhookTimeoutMs ? String(opts.mailWebhookTimeoutMs) : "";

  const prevFetch = globalThis.fetch;
  let nextIdToken = "";
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith("http://127.0.0.1:")) {
      return prevFetch(url, init);
    }
    if (href === "https://www.googleapis.com/oauth2/v3/certs") {
      return { ok: true, json: async () => ({ keys: [publicJwk] }) };
    }
    if (href === "https://oauth2.googleapis.com/token") {
      return { ok: true, json: async () => ({ id_token: nextIdToken }) };
    }
    throw new Error(`Unexpected fetch: ${href}`);
  };

  t.after(async () => {
    globalThis.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await root.$disconnect();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    rmdirSync(folder);
  });

  const bcryptImpl = opts.bcryptImpl ?? bcrypt;
  const nextServer = { NextResponse: makeNextResponse() };
  const auth = transpile("lib/auth.ts", { "next/server": nextServer, "./prisma": { prisma: root } });
  const mail = transpile("lib/mail.ts", {});
  const rateLimit = transpile("lib/rate-limit.ts", {});
  const reqJson = transpile("lib/request-json.ts", {});
  const schedData = transpile("app/api/schedules/data.ts", {});
  const wp = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
  const cloneMod = transpile("lib/workspace-clone.ts", {});
  const googleOidc = transpile("lib/google-oidc.ts", { "./auth": auth });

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

  const registerRoute = transpile("app/api/auth/register/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/mail": mail,
    "@/lib/prisma": { prisma: root },
    "@/lib/rate-limit": rateLimit,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });
  const verifyEmailRoute = transpile("app/api/auth/verify-email/route.ts", {
    bcryptjs: bcryptImpl,
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/prisma": { prisma: root },
    "@/lib/rate-limit": rateLimit,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });
  const emailLoginRoute = transpile("app/api/auth/email-login/route.ts", {
    bcryptjs: bcryptImpl,
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/prisma": { prisma: root },
    "@/lib/rate-limit": rateLimit,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  });
  const logoutRoute = transpile("app/api/auth/logout/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
  });
  const workspacesRoute = transpile("app/api/workspaces/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/prisma": { prisma: root },
    "@/lib/workspace-session": wsExports,
    "@/lib/workspace-clone": cloneMod,
    "@/lib/request-json": reqJson,
    "../schedules/data": schedData,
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
  const googleStartRoute = transpile("app/api/auth/google/start/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/google-oidc": googleOidc,
  });
  const googleCallbackRoute = transpile("app/api/auth/google/callback/route.ts", {
    "next/server": nextServer,
    "@/lib/auth": auth,
    "@/lib/google-oidc": googleOidc,
    "@/lib/prisma": { prisma: root },
  });

  // กำหนด ID token จำลองให้คำขอ Google Sign-In.
  function setGoogleIdToken(overrides) {
    const nowSec = Math.floor(Date.now() / 1000);
    nextIdToken = signTestJwt(
      privateKey,
      { alg: "RS256", typ: "JWT", kid: "reg-test-key" },
      {
        iss: "https://accounts.google.com",
        aud: process.env.GOOGLE_CLIENT_ID,
        sub: "sub-new-google",
        email: "newuser@school.test",
        email_verified: true,
        name: "New Google User",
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
    mail,
    rateLimit,
    googleOidc,
    authz: authzExports,
    registerRoute,
    verifyEmailRoute,
    emailLoginRoute,
    logoutRoute,
    workspacesRoute,
    invitationsRoute,
    acceptRoute,
    googleStartRoute,
    googleCallbackRoute,
    setGoogleIdToken,
  };
}

test("initiator cannot pre-set password; link is delivered to mock mailbox, exposes preview only on localhost, and owner sets password once", async t => {
  const h = await setupHarness(t, { appOrigin: "https://timetable.example", localVerifyPreview: "true" });

  // 1. Initiator attempting to pre-set password on /api/auth/register is rejected (400).
  const preSetPw = await h.registerRoute.POST(makeReq({
    body: {
      email: "NewMember@School.Test",
      password: "AttackerPassword1!",
      confirmPassword: "AttackerPassword1!",
    },
  }));
  assert.equal(preSetPw.status, 400);
  assert.equal(h.mail.getMockMailbox().length, 0);

  // 2. Email-only request creates PendingRegistration and sends one-time link to mock mailbox;
  // non-localhost origin NEVER exposes verificationUrl in HTTP response even with localVerifyPreview=true.
  const regRes = await h.registerRoute.POST(makeReq({
    body: { email: "NewMember@School.Test" },
  }));
  assert.equal(regRes.status, 202);
  assert.equal(regRes.body.pendingVerification, true);
  assert.equal(regRes.body.verificationUrl, undefined);
  assert.equal(regRes.cookieValues.get("user_session"), undefined);
  assert.equal(await h.root.userAccount.findUnique({ where: { email: "newmember@school.test" } }), null);

  const inbox = h.mail.getMockMailbox();
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].to, "newmember@school.test");
  const verifyToken = new URL(inbox[0].verificationUrl).searchParams.get("token");
  assert.ok(verifyToken && verifyToken.length >= 32);

  // Localhost origin exposes verificationUrl for local testing only.
  {
    const localH = await setupHarness(t, { appOrigin: "http://localhost:3000" });
    const localReg = await localH.registerRoute.POST(makeReq({
      origin: "http://localhost:3000",
      body: { email: "localtest@school.test" },
    }));
    assert.equal(localReg.status, 202);
    assert.ok(localReg.body.verificationUrl.startsWith("http://localhost:3000/verify-email?token="));
    assert.equal(localH.mail.getMockMailbox().length, 1);
    process.env.APP_ORIGIN = "https://timetable.example";
  }

  // 3. Owner opens link and sets password & confirmPassword; concurrent verify succeeds only once.
  const mismatchPw = await h.verifyEmailRoute.POST(makeReq({
    body: { token: verifyToken, password: "OwnerPassword1!", confirmPassword: "DifferentPassword1!" },
  }));
  assert.equal(mismatchPw.status, 400);

  const [v1, v2] = await Promise.all([
    h.verifyEmailRoute.POST(makeReq({
      body: {
        token: verifyToken,
        displayName: "ครูเจ้าของอีเมล",
        password: "OwnerPassword1!",
        confirmPassword: "OwnerPassword1!",
      },
    })),
    h.verifyEmailRoute.POST(makeReq({
      body: {
        token: verifyToken,
        displayName: "ครูเจ้าของอีเมล",
        password: "OwnerPassword1!",
        confirmPassword: "OwnerPassword1!",
      },
    })),
  ]);
  assert.deepEqual([v1.status, v2.status].sort((a, b) => a - b), [200, 409]);
  const verifiedRes = v1.status === 200 ? v1 : v2;
  const sessionToken = verifiedRes.cookieValues.get("user_session").value;
  assert.equal(sessionToken.length, 43);

  // Reuse rejected (409); expired token rejected (410).
  assert.equal((await h.verifyEmailRoute.POST(makeReq({
    body: { token: verifyToken, password: "OwnerPassword1!", confirmPassword: "OwnerPassword1!" },
  }))).status, 409);

  const regExp = await h.registerRoute.POST(makeReq({
    peerIp: "10.0.0.99",
    body: { email: "expired@school.test" },
  }));
  assert.equal(regExp.status, 202);
  const expLink = h.mail.getMockMailbox().find(m => m.to === "expired@school.test").verificationUrl;
  const expToken = new URL(expLink).searchParams.get("token");
  await h.root.pendingRegistration.update({
    where: { tokenHash: createHash("sha256").update(expToken).digest("hex") },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await h.verifyEmailRoute.POST(makeReq({
    body: { token: expToken, password: "OwnerPassword1!", confirmPassword: "OwnerPassword1!" },
  }))).status, 410);

  // 4. Verified email account can accept invitation, create own workspace, logout, and log back in.
  const ownerSess = await h.auth.createUserSession(10, makeReq({ method: "GET" }), 2);
  const invRes = await h.invitationsRoute.POST(
    makeReq({ userToken: ownerSess.token, body: { email: "newmember@school.test", role: "EDITOR" } }),
    { params: { id: "2" } },
  );
  const invToken = new URL(invRes.body.inviteUrl).searchParams.get("token");
  const acceptRes = await h.acceptRoute.POST(makeReq({ userToken: sessionToken, body: { token: invToken } }));
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.body.workspaceId, 2);

  const createWs = await h.workspacesRoute.POST(makeReq({
    userToken: sessionToken,
    body: { action: "create", name: "ชุดงานของฉัน" },
  }));
  assert.equal(createWs.status, 201);

  assert.equal((await h.logoutRoute.POST(makeReq({ userToken: sessionToken }))).status, 200);
  assert.equal((await h.emailLoginRoute.POST(makeReq({
    body: { email: "newmember@school.test", password: "WrongPassword!" },
  }))).status, 401);
  const okLogin = await h.emailLoginRoute.POST(makeReq({
    body: { email: "newmember@school.test", password: "OwnerPassword1!" },
  }));
  assert.equal(okLogin.status, 200);
});

test("pending request does NOT block Google Sign-In and never auto-links Google with password accounts", async t => {
  const h = await setupHarness(t);

  const pendingReq = await h.registerRoute.POST(makeReq({ body: { email: "victim@school.test" } }));
  assert.equal(pendingReq.status, 202);
  const pendingUrl = h.mail.getMockMailbox().find(m => m.to === "victim@school.test").verificationUrl;
  const pendingToken = new URL(pendingUrl).searchParams.get("token");

  // Real owner signs in via Google -> SUCCEEDS without being blocked.
  const gStart = await h.googleStartRoute.GET(makeReq({ method: "GET", url: "https://timetable.example/api/auth/google/start" }));
  const gFlowRaw = gStart.cookieValues.get("google_oidc_flow").value;
  const gFlow = h.googleOidc.decodeOidcFlowCookie(gFlowRaw);
  h.setGoogleIdToken({ nonce: gFlow.nonce, sub: "sub-real-victim", email: "victim@school.test" });
  const gCb = await h.googleCallbackRoute.GET(makeReq({
    method: "GET",
    url: `https://timetable.example/api/auth/google/callback?code=c&state=${encodeURIComponent(gFlow.state)}`,
    cookies: { google_oidc_flow: gFlowRaw },
  }));
  assert.equal(gCb.status, 302);

  // Old pending token cannot attach a password to the Google account (409).
  const lateVerify = await h.verifyEmailRoute.POST(makeReq({
    body: { token: pendingToken, password: "Password123!", confirmPassword: "Password123!" },
  }));
  assert.equal(lateVerify.status, 409);
  const victimAccount = await h.root.userAccount.findUnique({ where: { email: "victim@school.test" } });
  assert.equal(victimAccount.googleSubject, "sub-real-victim");
  assert.equal(victimAccount.passwordHash, null);
});

test("rate limiter trusts proxy IP only when direct proxy origin is verified, and bcrypt concurrency limiter rejects before bcrypt", async t => {
  // 1. Without TRUSTED_PROXY_IPS -> ignore X-Forwarded-For.
  {
    const h = await setupHarness(t, { trustedProxyIps: "" });
    assert.equal(
      h.rateLimit.getClientRateLimitKey(makeReq({ peerIp: "203.0.113.5", forwardedFor: "1.1.1.1" })),
      "direct:203.0.113.5",
    );
  }

  // 2. With TRUSTED_PROXY_IPS configured:
  //    - missing direct peerIp (unverifiable proxy origin!) -> MUST ignore X-Forwarded-For (fail-closed)
  //    - untrusted direct peerIp -> MUST ignore X-Forwarded-For
  //    - verified trusted direct peerIp -> walk right-to-left past trusted hops
  {
    const h = await setupHarness(t, { trustedProxyIps: "10.0.0.1,10.0.0.2" });
    assert.equal(
      h.rateLimit.getClientRateLimitKey(makeReq({ peerIp: null, forwardedFor: "198.51.100.7" })),
      "direct:unknown",
    );
    assert.equal(
      h.rateLimit.getClientRateLimitKey(makeReq({ peerIp: "203.0.113.5", forwardedFor: "198.51.100.7" })),
      "direct:203.0.113.5",
    );
    assert.equal(
      h.rateLimit.getClientRateLimitKey(
        makeReq({ peerIp: "10.0.0.2", forwardedFor: "198.51.100.99, 198.51.100.55, 10.0.0.1" }),
      ),
      "proxy:198.51.100.55",
    );
  }

  // 3. Concurrency limiter rejects excess parallel requests BEFORE calling bcrypt.hash (verify-email) or bcrypt.compare (email-login).
  let hashCalls = 0;
  let compareCalls = 0;
  let releaseHash;
  const mockBcrypt = {
    hash: async () => {
      hashCalls += 1;
      await new Promise(resolve => { releaseHash = resolve; });
      return "$2b$10$zYXwVuTsRqPoNmLkJiHgF.sGvDy4BXEEz0EnC7FVeyb7pW2EQueiO";
    },
    compare: async () => {
      compareCalls += 1;
      return false;
    },
  };
  const h = await setupHarness(t, { maxConcurrentBcrypt: 1, bcryptImpl: mockBcrypt });

  await h.registerRoute.POST(makeReq({ peerIp: "10.0.0.41", body: { email: "c1@school.test" } }));
  await h.registerRoute.POST(makeReq({ peerIp: "10.0.0.42", body: { email: "c2@school.test" } }));
  const t1 = new URL(h.mail.getMockMailbox().find(m => m.to === "c1@school.test").verificationUrl).searchParams.get("token");
  const t2 = new URL(h.mail.getMockMailbox().find(m => m.to === "c2@school.test").verificationUrl).searchParams.get("token");

  const firstVerify = h.verifyEmailRoute.POST(makeReq({
    peerIp: "10.0.0.41",
    body: { token: t1, password: "Password123!", confirmPassword: "Password123!" },
  }));
  while (!releaseHash) await new Promise(r => setTimeout(r, 5));
  assert.equal(hashCalls, 1);

  const secondVerify = await h.verifyEmailRoute.POST(makeReq({
    peerIp: "10.0.0.42",
    body: { token: t2, password: "Password123!", confirmPassword: "Password123!" },
  }));
  assert.equal(secondVerify.status, 429);
  assert.equal(hashCalls, 1);

  const concurrentLogin = await h.emailLoginRoute.POST(makeReq({
    peerIp: "10.0.0.43",
    body: { email: "c1@school.test", password: "Password123!" },
  }));
  assert.equal(concurrentLogin.status, 429);
  assert.equal(compareCalls, 0);

  releaseHash();
  assert.equal((await firstVerify).status, 200);
  assert.equal(h.rateLimit.getActiveBcryptJobsForTest(), 0);
});

test("online mode reports email registration unavailable without mail provider, cleans up on send failure, keeps prior unexpired link on resend, and invalidates remaining links on verify", async t => {
  // 1. Online production origin without configured mail provider -> 503 unavailable (mock mailbox disabled).
  {
    const h = await setupHarness(t, { appOrigin: "https://timetable.example", nodeEnv: "production" });
    assert.equal(h.mail.isEmailRegistrationAvailable(new URL("https://timetable.example")), false);
    const unavailable = await h.registerRoute.POST(makeReq({
      body: { email: "online@school.test" },
    }));
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body.error, /ยังไม่พร้อมใช้งาน/);
    assert.equal(await h.root.pendingRegistration.count(), 0);
    assert.equal(h.mail.getMockMailbox().length, 0);
  }

  // 2. Online provider accepts delivery -> 202 (without leaking verificationUrl); provider failure -> 503 & cleans up token.
  {
    const h = await setupHarness(t, { appOrigin: "https://timetable.example", nodeEnv: "production" });
    const delivered = [];
    let shouldFail = true;
    h.mail.setMailTransport(async msg => {
      if (shouldFail) throw new Error("SMTP 550 temporary failure");
      delivered.push(msg);
    });
    assert.equal(h.mail.isEmailRegistrationAvailable(new URL("https://timetable.example")), true);

    // Send failure -> 503 and no pending token left behind.
    const failedRes = await h.registerRoute.POST(makeReq({
      peerIp: "10.0.0.61",
      body: { email: "fail-then-ok@school.test" },
    }));
    assert.equal(failedRes.status, 503);
    assert.equal(failedRes.body.ok, undefined);
    assert.equal(await h.root.pendingRegistration.count({ where: { email: "fail-then-ok@school.test" } }), 0);

    // Send success -> 202, delivered to provider, no verificationUrl exposed in response.
    shouldFail = false;
    const okRes = await h.registerRoute.POST(makeReq({
      peerIp: "10.0.0.62",
      body: { email: "fail-then-ok@school.test" },
    }));
    assert.equal(okRes.status, 202);
    assert.equal(okRes.body.verificationUrl, undefined);
    assert.equal(delivered.length, 1);

    // Resend creates a second link while keeping the first unexpired link usable!
    const resendRes = await h.registerRoute.POST(makeReq({
      peerIp: "10.0.0.63",
      body: { email: "fail-then-ok@school.test" },
    }));
    assert.equal(resendRes.status, 202);
    assert.equal(delivered.length, 2);

    const firstToken = new URL(delivered[0].verificationUrl).searchParams.get("token");
    const secondToken = new URL(delivered[1].verificationUrl).searchParams.get("token");
    assert.notEqual(firstToken, secondToken);

    // Verifying with the FIRST (older, still unexpired) link succeeds (200)...
    const verifyFirst = await h.verifyEmailRoute.POST(makeReq({
      peerIp: "10.0.0.64",
      body: { token: firstToken, password: "OwnerPassword1!", confirmPassword: "OwnerPassword1!" },
    }));
    assert.equal(verifyFirst.status, 200);

    // ...and automatically invalidates the remaining second link (409)!
    const verifySecond = await h.verifyEmailRoute.POST(makeReq({
      peerIp: "10.0.0.65",
      body: { token: secondToken, password: "OwnerPassword1!", confirmPassword: "OwnerPassword1!" },
    }));
    assert.equal(verifySecond.status, 409);
  }

  // 3. Concurrent verification using TWO DIFFERENT valid links for the same email succeeds only once.
  {
    const h = await setupHarness(t, { appOrigin: "https://timetable.example", nodeEnv: "production" });
    const delivered = [];
    h.mail.setMailTransport(async msg => { delivered.push(msg); });

    assert.equal((await h.registerRoute.POST(makeReq({ peerIp: "10.0.0.71", body: { email: "dual-link@school.test" } }))).status, 202);
    assert.equal((await h.registerRoute.POST(makeReq({ peerIp: "10.0.0.72", body: { email: "dual-link@school.test" } }))).status, 202);
    assert.equal(delivered.length, 2);

    const tokenA = new URL(delivered[0].verificationUrl).searchParams.get("token");
    const tokenB = new URL(delivered[1].verificationUrl).searchParams.get("token");

    const [resA, resB] = await Promise.all([
      h.verifyEmailRoute.POST(makeReq({
        peerIp: "10.0.0.73",
        body: { token: tokenA, password: "OwnerPassword1!", confirmPassword: "OwnerPassword1!" },
      })),
      h.verifyEmailRoute.POST(makeReq({
        peerIp: "10.0.0.74",
        body: { token: tokenB, password: "OwnerPassword2!", confirmPassword: "OwnerPassword2!" },
      })),
    ]);
    assert.deepEqual([resA.status, resB.status].sort((a, b) => a - b), [200, 409]);
    assert.equal(await h.root.userAccount.count({ where: { email: "dual-link@school.test" } }), 1);
    const unconsumed = await h.root.pendingRegistration.count({
      where: { email: "dual-link@school.test", consumedAt: null },
    });
    assert.equal(unconsumed, 0);
  }
});

test("mail webhook over real local HTTP handles 202, 503, 302->HTML 200 redirect rejection, and timeout", async t => {
  let mode = "202";
  let htmlTargetHits = 0;
  const receivedPayloads = [];
  const openTimers = new Set();

  const server = http.createServer((req, res) => {
    if (req.url === "/html-200") {
      htmlTargetHits += 1;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body>Fake Login Page</body></html>");
      return;
    }

    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      if (mode === "202") {
        receivedPayloads.push({
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        });
        res.writeHead(202, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ queued: true }));
      } else if (mode === "503") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "provider down" }));
      } else if (mode === "302") {
        const port = server.address().port;
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/html-200` });
        res.end();
      } else if (mode === "timeout") {
        const timer = setTimeout(() => {
          openTimers.delete(timer);
          if (!res.writableEnded) {
            res.writeHead(202);
            res.end();
          }
        }, 600);
        openTimers.add(timer);
        req.on("close", () => {
          clearTimeout(timer);
          openTimers.delete(timer);
        });
      }
    });
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(async () => {
    for (const timer of openTimers) clearTimeout(timer);
    await new Promise(resolve => server.close(resolve));
  });

  const h = await setupHarness(t, {
    appOrigin: "https://timetable.example",
    nodeEnv: "production",
    mailWebhookUrl: `http://127.0.0.1:${port}/send`,
    mailFrom: "noreply@timetable.example",
    mailApiKey: "fixture-webhook-key",
    mailWebhookTimeoutMs: 120,
  });

  // 1. Webhook returns 202 -> API returns 202, payload delivered, PendingRegistration kept.
  mode = "202";
  const res202 = await h.registerRoute.POST(makeReq({
    peerIp: "10.0.0.81",
    body: { email: "http-ok@school.test" },
  }));
  assert.equal(res202.status, 202);
  assert.equal(res202.body.ok, true);
  assert.equal(res202.body.verificationUrl, undefined);
  assert.equal(receivedPayloads.length, 1);
  assert.equal(receivedPayloads[0].auth, "Bearer fixture-webhook-key");
  assert.equal(receivedPayloads[0].body.to, "http-ok@school.test");
  assert.equal(receivedPayloads[0].body.from, "noreply@timetable.example");
  assert.ok(receivedPayloads[0].body.verificationUrl.startsWith("https://timetable.example/verify-email?token="));
  assert.equal(await h.root.pendingRegistration.count({ where: { email: "http-ok@school.test" } }), 1);

  // 2. Webhook returns 503 -> API returns 503 (never says sent) and deletes PendingRegistration.
  mode = "503";
  const res503 = await h.registerRoute.POST(makeReq({
    peerIp: "10.0.0.82",
    body: { email: "http-503@school.test" },
  }));
  assert.equal(res503.status, 503);
  assert.equal(res503.body.ok, undefined);
  assert.equal(await h.root.pendingRegistration.count({ where: { email: "http-503@school.test" } }), 0);

  // 3. Webhook returns 302 -> HTML 200: redirect MUST be rejected without following to /html-200, API returns 503 and cleans up.
  mode = "302";
  const res302 = await h.registerRoute.POST(makeReq({
    peerIp: "10.0.0.83",
    body: { email: "http-302@school.test" },
  }));
  assert.equal(res302.status, 503);
  assert.equal(res302.body.ok, undefined);
  assert.equal(htmlTargetHits, 0, "mail webhook fetch must not follow 302 redirects");
  assert.equal(await h.root.pendingRegistration.count({ where: { email: "http-302@school.test" } }), 0);

  // 4. Webhook hangs past MAIL_WEBHOOK_TIMEOUT_MS -> aborted on timeout, API returns 503 and cleans up.
  mode = "timeout";
  const t0 = Date.now();
  const resTimeout = await h.registerRoute.POST(makeReq({
    peerIp: "10.0.0.84",
    body: { email: "http-timeout@school.test" },
  }));
  const elapsed = Date.now() - t0;
  assert.equal(resTimeout.status, 503);
  assert.equal(resTimeout.body.ok, undefined);
  assert.ok(elapsed < 500, `expected timeout well before 600ms server delay, got ${elapsed}ms`);
  assert.equal(await h.root.pendingRegistration.count({ where: { email: "http-timeout@school.test" } }), 0);
});
