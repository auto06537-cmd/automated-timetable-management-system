// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /generate-all ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const generationSeed = require("../../../lib/schedule-seed.ts");

const source = readFileSync(__filename.replace(/\.test\.cjs$/, ".ts"), "utf8")
  .replace(/import \{([^}]+)\} from "([^"]+)";/g, (_, bindings, name) => `const {${bindings}} = use("${name}");`)
  .replace("export async function POST", "exports.POST = async function POST");

// สร้างข้อมูลตั้งต้นสำหรับ test case.
function fixture(groupSpecs, options = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE ClassGroup (id INTEGER PRIMARY KEY, name TEXT, year INTEGER, pairKey TEXT, internshipMode TEXT);
    CREATE TABLE Schedule (id INTEGER PRIMARY KEY AUTOINCREMENT, classGroupId INTEGER, pairKey TEXT, internshipMode TEXT);
    CREATE TABLE ScheduleGroup (scheduleId INTEGER, classGroupId INTEGER);
  `);
  const insertGroup = db.prepare("INSERT INTO ClassGroup VALUES (?, ?, ?, ?, ?)");
  groupSpecs.forEach((group, index) => insertGroup.run(index + 1, group.name, group.year ?? 1, group.pairKey ?? null, group.internshipMode ?? null));

  // คืนรายการทั้งหมดจากฐานข้อมูลจำลอง.
  const all = (sql) => db.prepare(sql).all();
  // คืนกลุ่มเรียนจำลองที่ test กำหนดไว้.
  const groups = () => db.prepare("SELECT id, name, year, pairKey, internshipMode FROM ClassGroup ORDER BY year, name, id").all();
  // เติมผลจัดตารางในฐานข้อมูลจำลองตาม plan.
  const insertPlan = (plan) => {
    const saved = new Set();
    for (const [groupId, rows] of plan) {
      for (const row of rows) {
        if (saved.has(row.token)) continue;
        saved.add(row.token);
        const result = db.prepare("INSERT INTO Schedule (classGroupId, pairKey) VALUES (?, ?)")
          .run(row.groupIds[0] ?? groupId, row.pairKey ?? null);
        for (const linkedGroup of row.groupIds) {
          db.prepare("INSERT INTO ScheduleGroup VALUES (?, ?)").run(result.lastInsertRowid, linkedGroup);
        }
      }
    }
  };

  const prisma = { classGroup: { findMany: async () => groups() } };
  const seenSeeds = [];
  const scheduler = {
    // เตรียม helper generateSchedulePaired เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
    async generateSchedulePaired(pairs, db, seed) {
      seenSeeds.push(seed);
      const plan = new Map();
      const unplaced = [];
      for (const pair of pairs) {
        const failed = pair.some((id) => options.failedIds?.has(id));
        if (failed) unplaced.push({ groupIds: pair, subjectId: 1, subjectName: "S", missingPeriods: 1, reason: "fixture failure" });
        const sharedRow = { token: `pair-${pair.join("-")}`, pairKey: "paired", groupIds: pair };
        for (const id of pair) plan.set(id, failed ? [] : [sharedRow]);
      }
      plan.unplaced = unplaced;
      return plan;
    },
    // เตรียม helper saveAllSchedules เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
    async saveAllSchedules(plan) {
      if (options.throwSavePaired) throw new Error("injected save failure");
      insertPlan(plan);
    },
    // เตรียม helper generateSchedule เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
    async generateSchedule(groupId, db, seed) {
      seenSeeds.push(seed);
      const plan = options.failedIds?.has(groupId) ? [] : [{ token: `solo-${groupId}`, groupIds: [groupId] }];
      plan.unplaced = options.failedIds?.has(groupId)
        ? [{ groupIds: [groupId], subjectId: 2, subjectName: "N", missingPeriods: 1, reason: "fixture failure" }]
        : [];
      return plan;
    },
    // เตรียม helper saveSchedule เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
    async saveSchedule(groupId, plan) { insertPlan(new Map([[groupId, plan]])); },
  };

  const exports = {};
  // ติดตั้งหรือเรียก middleware ของ Prisma mock.
  const use = (name) => {
    if (name === "next/server") return { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } };
    if (name === "@/lib/authorization") return { authorizeWorkspaceAccess: async () => ({ ok: true, prisma, workspaceId: 1 }) };
    if (name === "@/lib/scheduler") return scheduler;
    if (name === "@/lib/schedule-seed") return generationSeed;
    if (name === "@/lib/term-scope") return require("../../../lib/term-scope.ts");
    if (name === "@/lib/school-calendar") return require("../../../lib/school-calendar.ts");
    if (name === "../schedules/data") return {
      isObject: (value) => value !== null && typeof value === "object" && !Array.isArray(value),
      positiveInt: (value) => Number.isInteger(value) && value > 0 ? value : undefined,
    };
    throw new Error(`Unexpected import ${name}`);
  };
  runInNewContext(stripTypeScriptTypes(source), { exports, use, console });
  return { POST: exports.POST, all, db, seenSeeds };
}

// สร้าง request test ที่แนบ method, body และข้อมูล session.
const req = (body = {}) => ({ text: async () => JSON.stringify(body) });
// กำหนดข้อกำหนดตารางที่ใช้เป็น input ของ test.
const specs = (count, pairKey = "A") => Array.from({ length: count }, (_, index) => ({ name: `G${index + 1}`, pairKey }));

test("two groups with one pairKey form one complete pair", async (t) => {
  const { POST, all, db } = fixture(specs(2));
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 200);
  assert.equal(response.body.status, "success");
  assert.equal(response.body.successCount, 2);
  assert.equal(all("SELECT * FROM Schedule").length, 1);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 2);
});

test("four groups with one pairKey form two pairs", async (t) => {
  const { POST, all, db } = fixture(specs(4));
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 200);
  assert.equal(response.body.successCount, 4);
  assert.equal(all("SELECT * FROM Schedule").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 4);
});

test("three groups with one pairKey fail the unmatched member without solo generation", async (t) => {
  const { POST, all, db } = fixture(specs(3));
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 207);
  assert.equal(response.body.status, "partial_success");
  assert.equal(response.body.ok, false);
  assert.equal(response.body.successCount, 2);
  assert.equal(response.body.failureCount, 1);
  assert.match(response.body.results[2].error, /จับคู่ไม่ครบ/);
  assert.equal(all("SELECT * FROM Schedule").length, 1);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 2);
});

test("an incomplete pairKey does not block a separate complete pair", async (t) => {
  const { POST, all, db } = fixture([
    { name: "A1", pairKey: "A" }, { name: "A2", pairKey: "A" }, { name: "A3", pairKey: "A" },
    { name: "B1", pairKey: "B" }, { name: "B2", pairKey: "B" },
  ]);
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 207);
  assert.equal(response.body.successCount, 4);
  assert.equal(response.body.failureCount, 1);
  assert.equal(all("SELECT * FROM Schedule").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 4);
});

test("groups without pairKey remain ordinary groups", async (t) => {
  const { POST, all, db } = fixture([
    { name: "A1", pairKey: "A" }, { name: "A2", pairKey: "A" },
    { name: "Solo", pairKey: null },
  ]);
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 200);
  assert.equal(response.body.successCount, 3);
  assert.equal(all("SELECT * FROM Schedule").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 3);
});

test("usePairing=false preserves solo generation even for groups with pairKey", async (t) => {
  const { POST, all, db } = fixture(specs(2));
  t.after(() => db.close());
  const response = await POST(req({ year: 1, usePairing: false }));
  assert.equal(response.status, 200);
  assert.equal(response.body.successCount, 2);
  assert.equal(all("SELECT * FROM Schedule").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 2);
});

test("all groups succeed reports complete success", async (t) => {
  const { POST, db } = fixture([{ name: "Solo", pairKey: null }]);
  t.after(() => db.close());
  const response = await POST(req({}));
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.status, "success");
});

test("all groups failing to place returns failure and preserves existing schedules", async (t) => {
  const { POST, all, db } = fixture([{ name: "Solo", pairKey: null }], { failedIds: new Set([1]) });
  t.after(() => db.close());
  db.exec("INSERT INTO Schedule (classGroupId, pairKey) VALUES (1, 'existing')");
  const before = all("SELECT * FROM Schedule");
  const response = await POST(req({}));
  assert.equal(response.status, 422);
  assert.equal(response.body.status, "failure");
  assert.equal(response.body.ok, false);
  assert.deepEqual(all("SELECT * FROM Schedule"), before);
});

test("a successful pair and a failed independent group return explicit partial status", async (t) => {
  const { POST, all, db } = fixture([
    { name: "A1", pairKey: "A" }, { name: "A2", pairKey: "A" }, { name: "Solo", pairKey: null },
  ], { failedIds: new Set([3]) });
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 207);
  assert.equal(response.body.status, "partial_success");
  assert.equal(response.body.ok, false);
  assert.equal(response.body.successCount, 2);
  assert.equal(response.body.failureCount, 1);
  assert.equal(response.body.results.find((item) => item.classGroup === "Solo").success, false);
  assert.equal(all("SELECT * FROM Schedule").length, 1);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 2);
});

test("a failed group with an existing schedule keeps that schedule", async (t) => {
  const { POST, all, db } = fixture([{ name: "Solo", pairKey: null }], { failedIds: new Set([1]) });
  t.after(() => db.close());
  db.exec("INSERT INTO Schedule (classGroupId, pairKey) VALUES (1, 'existing')");
  const before = all("SELECT * FROM Schedule");
  const response = await POST(req({}));
  assert.equal(response.body.results[0].success, false);
  assert.deepEqual(all("SELECT * FROM Schedule"), before);
});

test("an odd pairKey alongside an unpaired group does not generate the unmatched member solo", async (t) => {
  const { POST, all, db } = fixture([
    { name: "A1", pairKey: "A" }, { name: "A2", pairKey: "A" }, { name: "A3", pairKey: "A" },
    { name: "Solo", pairKey: null },
  ]);
  t.after(() => db.close());
  const response = await POST(req({ year: 1, usePairing: true }));
  assert.equal(response.status, 207);
  assert.equal(response.body.successCount, 3);
  assert.equal(response.body.failureCount, 1);
  assert.equal(all("SELECT * FROM Schedule").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup").length, 3);
});

test("pair generation runtime failure reports all paired groups as failed", async (t) => {
  const { POST, all, db } = fixture(specs(2), { throwSavePaired: true });
  t.after(() => db.close());
  const response = await POST(req({ year: 1 }));
  assert.equal(response.status, 500);
  assert.equal(response.body.status, "failure");
  assert.equal(response.body.ok, false);
  assert.equal(response.body.failureCount, 2);
  assert.equal(all("SELECT * FROM Schedule").length, 0);
});

test("passes the supplied seed to generation and echoes it in the result", async t => {
  const { POST, db, seenSeeds } = fixture(specs(2));
  t.after(() => db.close());
  const response = await POST(req({ year: 1, seed: 12345 }));
  assert.equal(response.status, 200);
  assert.equal(response.body.seed, 12345);
  assert.deepEqual(seenSeeds, [12345]);
});

test("rejects malformed seed values before scheduling", async t => {
  const { POST, db, seenSeeds } = fixture(specs(2));
  t.after(() => db.close());
  for (const seed of [null, "123", 0, -1, 2.5, 2147483648]) {
    assert.equal((await POST(req({ year: 1, seed }))).status, 400);
  }
  assert.deepEqual(seenSeeds, []);
});

test("bulk generation skips internship groups and can still schedule their former pair mate", async t => {
  const { POST, db, all } = fixture([{name:"A",pairKey:"P",internshipMode:"BLOCK"},{name:"B",pairKey:"P"}]);
  t.after(() => db.close());
  const response = await POST(req({year:1, usePairing:true}));
  assert.equal(response.status,200);
  assert.equal(response.body.results[0].skipped,true);
  assert.equal(response.body.results[1].success,true);
  assert.equal(all("SELECT classGroupId FROM Schedule")[0].classGroupId, 2);
});
