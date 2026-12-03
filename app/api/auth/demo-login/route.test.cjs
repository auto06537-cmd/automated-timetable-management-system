// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /auth/demo-login ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

// transpile และโหลด TypeScript ก่อนเรียก route handler.
function loadTs(relPath, bindings, expr) {
  const code = readFileSync(join(__dirname, relPath), "utf8")
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?/gm, "")
    .replace(/^export /gm, "");
  return runInNewContext(stripTypeScriptTypes(code) + "\n" + expr, bindings);
}

test("isLocalDemoModeEnabled is off by default and strictly rejects Staging/Production origins", () => {
  const { isLocalDemoModeEnabled } = loadTs(
    "../../../../lib/local-demo.ts",
    { URL, process: { env: {} } },
    "({ isLocalDemoModeEnabled })",
  );

  assert.equal(isLocalDemoModeEnabled({}), false);
  assert.equal(isLocalDemoModeEnabled({ APP_ORIGIN: "http://localhost:3104" }), false);
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "https://staging.example.com", DATABASE_URL: "file:./qa.db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "https://localhost:3104", DATABASE_URL: "file:./qa.db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://localhost:3104", DATABASE_URL: "postgres://user:pass@host/db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://localhost:3104", DATABASE_URL: "file:./qa.db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://localhost:3104", LOCAL_DEMO_DATABASE_URL: "file:./qa.db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://localhost:3104", DATABASE_URL: "file:./different.db", LOCAL_DEMO_DATABASE_URL: "file:./qa.db" }),
    false,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://localhost:3104", DATABASE_URL: "file:./qa.db", LOCAL_DEMO_DATABASE_URL: "file:./qa.db" }),
    true,
  );
  assert.equal(
    isLocalDemoModeEnabled({ ENABLE_LOCAL_DEMO_MODE: "true", APP_ORIGIN: "http://127.0.0.1:3104", DATABASE_URL: "file:./qa.db", LOCAL_DEMO_DATABASE_URL: "file:./qa.db" }),
    true,
  );
});

test("POST /api/auth/demo-login refuses when disabled or foreign origin and issues session only when enabled on localhost", async () => {
  let demoEnabled = false;
  let cookiesSet = 0;
  const bindings = {
    NextResponse: {
      json: (body, init) => ({ body, status: init?.status ?? 200, headers: init?.headers ?? {} }),
    },
    isLocalDemoModeEnabled: () => demoEnabled,
    getAppOrigin: () => new URL("http://localhost:3104"),
    ensureLocalDemoWorkspace: async () => ({ userId: 99, workspaceId: 88 }),
    createUserSession: async (uid, _req, wid) => {
      assert.equal(uid, 99);
      assert.equal(wid, 88);
      return { token: "tok-demo", expiresAt: new Date(Date.now() + 3600_000) };
    },
    setAdminSessionCookie: () => {},
    setUserSessionCookie: () => { cookiesSet++; },
    prisma: {},
  };
  const POST = loadTs("route.ts", bindings, "POST");

  // Disabled (Staging/Production default) -> 404 and NO cookie
  const disabledRes = await POST({ headers: new Headers({ origin: "http://localhost:3104" }) });
  assert.equal(disabledRes.status, 404);
  assert.equal(cookiesSet, 0);

  // Enabled but foreign Origin -> 403 and NO cookie
  demoEnabled = true;
  const csrfRes = await POST({ headers: new Headers({ origin: "https://evil.example" }) });
  assert.equal(csrfRes.status, 403);
  assert.equal(cookiesSet, 0);

  // Enabled on matching localhost Origin -> 200 and issues UserSession cookie
  const okRes = await POST({ headers: new Headers({ origin: "http://localhost:3104" }) });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.equal(okRes.body.redirectTo, "/");
  assert.equal(cookiesSet, 1);
});
