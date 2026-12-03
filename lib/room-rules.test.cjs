// ชุดทดสอบนี้ตรวจการทำงานของ lib/room-rules.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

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
  "20261202_academic_terms_and_offerings",
  "20261203_schedule_version_term_fk",
  "20261204_subject_room_rules",
];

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
function makeReq({
  method = "GET",
  body,
  userToken,
  workspaceHeader,
  url = "https://timetable.example/api/room-rules",
  origin = "https://timetable.example",
} = {}) {
  const cookiesMap = new Map();
  if (userToken) cookiesMap.set("user_session", { value: userToken });
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  if (workspaceHeader !== undefined && workspaceHeader !== null) {
    headers.set("x-timetable-workspace", String(workspaceHeader));
  }
  return {
    method,
    url,
    nextUrl: new URL(url),
    headers,
    cookies: { get: name => cookiesMap.get(name) },
    json: async () => body,
  };
}

// คำนวณ SHA-256 ของ token เพื่อค้นหา session โดยไม่เก็บ token ดิบ.
function hashToken(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "room-rules-test-"));
  const dbPath = join(folder, "test.db");
  const db = new DatabaseSync(dbPath);
  for (const name of migrations) {
    db.exec(readFileSync(join(projectRoot, "prisma/migrations", name, "migration.sql"), "utf8"));
  }
  db.close();

  const root = new PrismaClient({
    datasources: { db: { url: `file:${dbPath.replace(/\\/g, "/")}` } },
  });
  await root.$connect();
  t.after(async () => {
    await root.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  });

  const prevOrigin = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "https://timetable.example";
  t.after(() => {
    if (prevOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevOrigin;
  });

  const nextServer = { NextResponse: makeNextResponse() };
  const roomRulesMod = transpile("lib/room-rules.ts", {});
  const schoolCalendarMod = transpile("lib/school-calendar.ts", {});
  const scheduleSeedMod = transpile("lib/schedule-seed.ts", {});
  const groupReqsMod = transpile("lib/group-subject-requirements.ts", {});
  const workspacePrismaMod = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
  const authMod = transpile("lib/auth.ts", { "./prisma": { prisma: root }, "next/server": nextServer });
  const workspaceSessionMod = {};
  const authorizationMod = {};
  new Function("exports", "require", ts.transpileModule(readFileSync(join(projectRoot, "lib/workspace-session.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(workspaceSessionMod, name => ({
    "./prisma": { prisma: root },
    "./auth": authMod,
    "./workspace-prisma": workspacePrismaMod,
    "./authorization": authorizationMod,
  }[name] ?? require(name)));
  new Function("exports", "require", ts.transpileModule(readFileSync(join(projectRoot, "lib/authorization.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(authorizationMod, name => ({
    "next/server": nextServer,
    "./auth": authMod,
    "./prisma": { prisma: root },
    "./workspace-prisma": workspacePrismaMod,
    "./workspace-session": workspaceSessionMod,
  }[name] ?? require(name)));
  const schedulesDataMod = transpile("app/api/schedules/data.ts", {});
  const validationMod = transpile("app/api/validate/validation.ts", {
    "@/lib/group-subject-requirements": groupReqsMod,
    "@/lib/room-rules": roomRulesMod,
    "@/lib/school-calendar": schoolCalendarMod,
    "../schedules/data": schedulesDataMod,
  });
  const publicationMod = transpile("lib/publication.ts", {
    "@/app/api/validate/validation": validationMod,
    "./workspace-prisma": workspacePrismaMod,
    "./prisma": { prisma: root },
  });
  const schedulerMod = transpile("lib/scheduler.ts", {
    "./school-calendar": schoolCalendarMod,
    "./schedule-seed": scheduleSeedMod,
    "./workspace-prisma": workspacePrismaMod,
    "./group-subject-requirements": groupReqsMod,
    "./room-rules": roomRulesMod,
  });
  const replanMod = transpile("lib/replan.ts", {
    "./school-calendar": schoolCalendarMod,
    "./publication": publicationMod,
    "./room-rules": roomRulesMod,
  });
  const cloneMod = transpile("lib/workspace-clone.ts", {});
  const roomRulesRoute = transpile("app/api/room-rules/route.ts", {
    "@/lib/authorization": authorizationMod,
    "@/lib/room-rules": roomRulesMod,
    "next/server": nextServer,
    "../schedules/data": schedulesDataMod,
  });
  const scheduleEditRoute = transpile("app/api/schedules/[id]/route.ts", {
    "@/lib/school-calendar": schoolCalendarMod,
    "@/lib/authorization": authorizationMod,
    "@/lib/room-rules": roomRulesMod,
    "next/server": nextServer,
    "../data": schedulesDataMod,
  });

  // Seed workspace 1 (primary) and workspace 2 (foreign)
  const ws1 = await root.workspace.create({ data: { name: "WS1" } });
  const ws2 = await root.workspace.create({ data: { name: "WS2" } });

  const owner = await root.userAccount.create({
    data: { googleSubject: "sub-owner", email: "owner@example.com", emailVerifiedAt: new Date() },
  });
  const viewer = await root.userAccount.create({
    data: { googleSubject: "sub-viewer", email: "viewer@example.com", emailVerifiedAt: new Date() },
  });
  await root.workspaceMember.createMany({
    data: [
      { workspaceId: ws1.id, userId: owner.id, role: "OWNER" },
      { workspaceId: ws1.id, userId: viewer.id, role: "VIEWER" },
      { workspaceId: ws2.id, userId: owner.id, role: "OWNER" },
    ],
  });

  const ownerToken = randomBytes(32).toString("base64url");
  const viewerToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 3600_000);
  await root.userSession.createMany({
    data: [
      { tokenHash: hashToken(ownerToken), userId: owner.id, activeWorkspaceId: ws1.id, expiresAt },
      { tokenHash: hashToken(viewerToken), userId: viewer.id, activeWorkspaceId: ws1.id, expiresAt },
    ],
  });

  const db1 = workspacePrismaMod.workspacePrisma(ws1.id);
  const db2 = workspacePrismaMod.workspacePrisma(ws2.id);

  // Periods, rooms, groups, teachers, subjects in WS1
  const p1 = await db1.period.create({ data: { periodNo: 1, startTime: "08:00", endTime: "09:00", isLunch: false } });
  const p2 = await db1.period.create({ data: { periodNo: 2, startTime: "09:00", endTime: "10:00", isLunch: false } });
  const p3 = await db1.period.create({ data: { periodNo: 3, startTime: "10:00", endTime: "11:00", isLunch: false } });

  const r101 = await db1.room.create({ data: { name: "Room 101", capacity: 40 } });
  const rLab1 = await db1.room.create({ data: { name: "Lab 1", capacity: 40 } });
  const rLab2 = await db1.room.create({ data: { name: "Lab 2", capacity: 40 } });

  const g1 = await db1.classGroup.create({ data: { name: "1ชทส1", year: 1, pairKey: "1A" } });
  const g2 = await db1.classGroup.create({ data: { name: "1ชทส2", year: 1, pairKey: "1A" } });
  const g3 = await db1.classGroup.create({ data: { name: "1ชทส3", year: 1 } });

  const t1 = await db1.teacher.create({ data: { code: "T1", name: "ครูหนึ่ง", maxPeriodsPerDay: 6 } });
  const t2 = await db1.teacher.create({ data: { code: "T2", name: "ครูสอง", maxPeriodsPerDay: 6 } });

  const sProg = await db1.subject.create({ data: { code: "CS101", name: "เขียนโปรแกรม", periodsPerWeek: 2, isCommon: false } });
  const sMath = await db1.subject.create({ data: { code: "MA101", name: "คณิตศาสตร์", periodsPerWeek: 2, isCommon: false } });
  const sCommon = await db1.subject.create({ data: { code: "EN101", name: "อังกฤษพื้นฐาน", periodsPerWeek: 1, isCommon: true, pairedMode: "SHARED_ROOM" } });

  await db1.teacherSubject.createMany({
    data: [
      { teacherId: t1.id, subjectId: sProg.id },
      { teacherId: t2.id, subjectId: sMath.id },
      { teacherId: t1.id, subjectId: sCommon.id },
      { teacherId: t2.id, subjectId: sCommon.id },
    ],
  });

  // Foreign workspace 2 entities
  const foreignSubject = await db2.subject.create({ data: { code: "F101", name: "Foreign Subject", periodsPerWeek: 1 } });
  const foreignRoom = await db2.room.create({ data: { name: "Foreign Room", capacity: 40 } });

  return {
    root, ws1, ws2, db1, db2, owner, ownerToken, viewerToken,
    periods: { p1, p2, p3 },
    rooms: { r101, rLab1, rLab2, foreignRoom },
    groups: { g1, g2, g3 },
    teachers: { t1, t2 },
    subjects: { sProg, sMath, sCommon, foreignSubject },
    scheduler: schedulerMod,
    replan: replanMod,
    validation: validationMod,
    cloneWorkspaceData: cloneMod.cloneWorkspaceData,
    roomRulesRoute,
    scheduleEditRoute,
  };
}

test("no room rules preserves default scheduling behavior", async (t) => {
  const h = await setupHarness(t);
  await h.db1.classGroupSubject.createMany({
    data: [
      { classGroupId: h.groups.g3.id, subjectId: h.subjects.sProg.id, periodsPerWeek: 2 },
      { classGroupId: h.groups.g3.id, subjectId: h.subjects.sMath.id, periodsPerWeek: 2 },
    ],
  });

  const plan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 42);
  assert.equal(plan.unplaced.length, 0);
  assert.equal(plan.length, 4);
  await h.scheduler.saveSchedule(h.groups.g3.id, plan, h.db1);

  const val = await h.validation.validateTimetable(h.db1, h.groups.g3.id);
  assert.equal(val.valid, true);
  assert.equal(val.errors, 0);
});

test("subject locked to a single room places all periods in that room, and room reserved for a subject excludes other subjects", async (t) => {
  const h = await setupHarness(t);
  await h.db1.classGroupSubject.createMany({
    data: [
      { classGroupId: h.groups.g3.id, subjectId: h.subjects.sProg.id, periodsPerWeek: 2 },
      { classGroupId: h.groups.g3.id, subjectId: h.subjects.sMath.id, periodsPerWeek: 2 },
    ],
  });

  // Lock sProg -> rLab1, and reserve rLab1 & rLab2 exclusively for sProg
  await h.db1.subjectRoomRule.createMany({
    data: [
      { ownerType: "SUBJECT", mode: "ANY_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab1.id },
      { ownerType: "ROOM", mode: "ALLOW_ANY", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab1.id },
      { ownerType: "ROOM", mode: "ALLOW_ANY", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab2.id },
    ],
  });

  const plan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 77);
  assert.equal(plan.unplaced.length, 0);
  const progRows = plan.filter(r => r.subjectId === h.subjects.sProg.id);
  const mathRows = plan.filter(r => r.subjectId === h.subjects.sMath.id);
  assert.equal(progRows.length, 2);
  assert.ok(progRows.every(r => r.roomId === h.rooms.rLab1.id), "sProg must only use Lab 1");
  assert.equal(mathRows.length, 2);
  assert.ok(mathRows.every(r => r.roomId === h.rooms.r101.id), "sMath must not use reserved labs");

  await h.scheduler.saveSchedule(h.groups.g3.id, plan, h.db1);
  const val = await h.validation.validateTimetable(h.db1, h.groups.g3.id);
  assert.equal(val.valid, true);
});

test("multi-room ANY_OF picks an available allowed room when the first allowed room is occupied", async (t) => {
  const h = await setupHarness(t);
  await h.db1.classGroupSubject.create({
    data: { classGroupId: h.groups.g3.id, subjectId: h.subjects.sProg.id, periodsPerWeek: 1 },
  });
  await h.db1.subjectRoomRule.createMany({
    data: [
      { ownerType: "SUBJECT", mode: "ANY_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab1.id },
      { ownerType: "SUBJECT", mode: "ANY_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab2.id },
    ],
  });
  // Block rLab1 on every day & period using locked schedules for g1
  const blockRows = [];
  for (let day = 1; day <= 5; day++) {
    for (const p of [h.periods.p1, h.periods.p2, h.periods.p3]) {
      blockRows.push({
        classGroupId: h.groups.g1.id,
        subjectId: h.subjects.sMath.id,
        roomId: h.rooms.rLab1.id,
        dayOfWeek: day,
        periodId: p.id,
        isLocked: true,
      });
    }
  }
  await h.db1.schedule.createMany({ data: blockRows });

  const plan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 99);
  assert.equal(plan.unplaced.length, 0);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].roomId, h.rooms.rLab2.id);
});

test("multi-room ALL_OF uses every required room, and reports clear reason when busy, conflicting, or zero capacity", async (t) => {
  const h = await setupHarness(t);
  await h.db1.classGroupSubject.create({
    data: { classGroupId: h.groups.g3.id, subjectId: h.subjects.sProg.id, periodsPerWeek: 2 },
  });
  await h.db1.subjectRoomRule.createMany({
    data: [
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab1.id },
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab2.id },
    ],
  });

  // 1) Normal ALL_OF covers both Lab 1 and Lab 2
  const plan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 101);
  assert.equal(plan.unplaced.length, 0);
  const usedRooms = new Set(plan.map(r => r.roomId));
  assert.equal(usedRooms.has(h.rooms.rLab1.id), true);
  assert.equal(usedRooms.has(h.rooms.rLab2.id), true);

  // 2) Conflicting rule: reserve Lab 2 exclusively for sMath while sProg requires ALL_OF [Lab 1, Lab 2]
  await h.db1.subjectRoomRule.create({
    data: { ownerType: "ROOM", mode: "ALLOW_ANY", subjectId: h.subjects.sMath.id, roomId: h.rooms.rLab2.id },
  });
  const conflictPlan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 101);
  assert.equal(conflictPlan.unplaced.length, 1);
  assert.match(conflictPlan.unplaced[0].reason, /กฎห้องขัดแย้งกัน/);

  // 3) Invalid capacity (capacity = 0 on required room)
  await h.db1.subjectRoomRule.deleteMany({ where: { ownerType: "ROOM" } });
  await h.db1.room.update({ where: { id: h.rooms.rLab2.id }, data: { capacity: 0 } });
  const capPlan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 101);
  assert.equal(capPlan.unplaced.length, 1);
  assert.match(capPlan.unplaced[0].reason, /ความจุไม่เพียงพอ/);

  // 4) Required room completely occupied -> clear unplaced reason
  await h.db1.room.update({ where: { id: h.rooms.rLab2.id }, data: { capacity: 40 } });
  const blockRows = [];
  for (let day = 1; day <= 5; day++) {
    for (const p of [h.periods.p1, h.periods.p2, h.periods.p3]) {
      blockRows.push({
        classGroupId: h.groups.g1.id,
        subjectId: h.subjects.sMath.id,
        roomId: h.rooms.rLab2.id,
        dayOfWeek: day,
        periodId: p.id,
        isLocked: true,
      });
    }
  }
  await h.db1.schedule.createMany({ data: blockRows });
  const busyPlan = await h.scheduler.generateSchedule(h.groups.g3.id, h.db1, 101);
  assert.equal(busyPlan.unplaced.length, 1);
  assert.match(busyPlan.unplaced[0].reason, /Lab 2/);
});

test("paired SHARED_ROOM and SEPARATE_ROOMS obey room rules and report conflicts explicitly", async (t) => {
  const h = await setupHarness(t);
  await h.db1.classGroupSubject.createMany({
    data: [
      { classGroupId: h.groups.g1.id, subjectId: h.subjects.sCommon.id, periodsPerWeek: 1 },
      { classGroupId: h.groups.g2.id, subjectId: h.subjects.sCommon.id, periodsPerWeek: 1 },
    ],
  });

  // Lock sCommon to Lab 1 only
  await h.db1.subjectRoomRule.create({
    data: { ownerType: "SUBJECT", mode: "ANY_OF", subjectId: h.subjects.sCommon.id, roomId: h.rooms.rLab1.id },
  });

  // SHARED_ROOM succeeds in Lab 1
  const sharedPlan = await h.scheduler.generateSchedulePaired([[h.groups.g1.id, h.groups.g2.id]], h.db1, 123);
  assert.equal(sharedPlan.unplaced.length, 0);
  assert.equal(sharedPlan.get(h.groups.g1.id)[0].roomId, h.rooms.rLab1.id);

  // SEPARATE_ROOMS with only 1 allowed room must fail clearly
  await h.db1.subject.update({ where: { id: h.subjects.sCommon.id }, data: { pairedMode: "SEPARATE_ROOMS" } });
  const sepFail = await h.scheduler.generateSchedulePaired([[h.groups.g1.id, h.groups.g2.id]], h.db1, 123);
  assert.equal(sepFail.unplaced.length, 1);
  assert.match(sepFail.unplaced[0].reason, /ต้องใช้ 2 ห้องพร้อมกัน/);

  // Adding Lab 2 with ALL_OF allows SEPARATE_ROOMS to use both Lab 1 and Lab 2 simultaneously
  await h.db1.subjectRoomRule.deleteMany({ where: { ownerType: "SUBJECT", subjectId: h.subjects.sCommon.id } });
  await h.db1.subjectRoomRule.createMany({
    data: [
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sCommon.id, roomId: h.rooms.rLab1.id },
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sCommon.id, roomId: h.rooms.rLab2.id },
    ],
  });
  const sepOk = await h.scheduler.generateSchedulePaired([[h.groups.g1.id, h.groups.g2.id]], h.db1, 123);
  assert.equal(sepOk.unplaced.length, 0);
  await h.scheduler.saveAllSchedules(sepOk, h.db1);
  const saved = await h.db1.schedule.findMany({ where: { subjectId: h.subjects.sCommon.id } });
  assert.equal(saved.length, 2);
  assert.deepEqual(saved.map(r => r.roomId).sort((a, b) => a - b), [h.rooms.rLab1.id, h.rooms.rLab2.id].sort((a, b) => a - b));
  const val = await h.validation.validateTimetable(h.db1);
  assert.equal(val.valid, true);
});

test("manual edit PUT /api/schedules/[id] and replan reject violating rooms and preserve required coverage", async (t) => {
  const h = await setupHarness(t);
  await h.db1.subjectRoomRule.createMany({
    data: [
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab1.id },
      { ownerType: "SUBJECT", mode: "ALL_OF", subjectId: h.subjects.sProg.id, roomId: h.rooms.rLab2.id },
    ],
  });

  const s1 = await h.db1.schedule.create({
    data: {
      classGroupId: h.groups.g3.id,
      subjectId: h.subjects.sProg.id,
      roomId: h.rooms.rLab1.id,
      dayOfWeek: 1,
      periodId: h.periods.p1.id,
      teacherId: h.teachers.t1.id,
    },
  });
  await h.db1.schedule.create({
    data: {
      classGroupId: h.groups.g3.id,
      subjectId: h.subjects.sProg.id,
      roomId: h.rooms.rLab2.id,
      dayOfWeek: 2,
      periodId: h.periods.p1.id,
      teacherId: h.teachers.t1.id,
    },
  });

  // Manual edit to disallowed room r101 -> 409
  const badRoomRes = await h.scheduleEditRoute.PUT(
    makeReq({
      method: "PUT",
      userToken: h.ownerToken,
      workspaceHeader: h.ws1.id,
      url: `https://timetable.example/api/schedules/${s1.id}`,
      body: { dayOfWeek: 1, periodId: h.periods.p2.id, roomId: h.rooms.r101.id },
    }),
    { params: { id: String(s1.id) } },
  );
  assert.equal(badRoomRes.status, 409);
  assert.match(badRoomRes.body.error, /ไม่สามารถใช้ห้อง/);

  // Manual edit from rLab1 -> rLab2 drops coverage of rLab1 under ALL_OF -> 409
  const dropCoverageRes = await h.scheduleEditRoute.PUT(
    makeReq({
      method: "PUT",
      userToken: h.ownerToken,
      workspaceHeader: h.ws1.id,
      url: `https://timetable.example/api/schedules/${s1.id}`,
      body: { dayOfWeek: 1, periodId: h.periods.p2.id, roomId: h.rooms.rLab2.id },
    }),
    { params: { id: String(s1.id) } },
  );
  assert.equal(dropCoverageRes.status, 409);
  assert.match(dropCoverageRes.body.error, /บังคับให้วิชา/);

  // Replan preview to disallowed room r101 -> conflict ROOM_RULE_VIOLATION, no alternative uses r101
  const previewBad = await h.replan.previewScheduleMove(h.root, h.ws1.id, {
    scheduleId: s1.id,
    targetDayOfWeek: 1,
    targetPeriodId: h.periods.p2.id,
    targetRoomId: h.rooms.r101.id,
  });
  assert.equal(previewBad.canApplyDirect, false);
  assert.ok(previewBad.conflicts.some(c => c.code === "ROOM_RULE_VIOLATION"));
  assert.ok(previewBad.alternatives.every(alt => alt.moves.every(m => m.roomId !== h.rooms.r101.id)));

  // Replan confirm with disallowed room r101 must throw REPLAN_INVALID (422)
  await assert.rejects(
    h.replan.confirmScheduleReplan(
      h.root,
      h.ws1.id,
      { actorKind: "user", actorId: h.owner.id },
      {
        expectedStateHash: previewBad.stateHash,
        moves: [{ scheduleId: s1.id, dayOfWeek: 1, periodId: h.periods.p2.id, roomId: h.rooms.r101.id }],
      },
    ),
    err => err.status === 422 && err.code === "REPLAN_INVALID",
  );
});

test("/api/room-rules enforces auth, RBAC, origin, cross-workspace protection, and workspace clone copies rules safely", async (t) => {
  const h = await setupHarness(t);

  // Unauthenticated -> 401
  const unauth = await h.roomRulesRoute.GET(makeReq({ method: "GET" }));
  assert.equal(unauth.status, 401);

  // VIEWER mutation -> 403
  const viewerPut = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.viewerToken,
    workspaceHeader: h.ws1.id,
    body: { ownerType: "SUBJECT", subjectId: h.subjects.sProg.id, mode: "ANY_OF", roomIds: [h.rooms.rLab1.id] },
  }));
  assert.equal(viewerPut.status, 403);

  // Foreign origin -> 403
  const badOrigin = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    origin: "https://evil.example",
    body: { ownerType: "SUBJECT", subjectId: h.subjects.sProg.id, mode: "ANY_OF", roomIds: [h.rooms.rLab1.id] },
  }));
  assert.equal(badOrigin.status, 403);

  // Cross-workspace roomId -> 400
  const crossRoom = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    body: { ownerType: "SUBJECT", subjectId: h.subjects.sProg.id, mode: "ANY_OF", roomIds: [h.rooms.foreignRoom.id] },
  }));
  assert.equal(crossRoom.status, 400);

  // Cross-workspace subjectId -> 404
  const crossSubj = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    body: { ownerType: "SUBJECT", subjectId: h.subjects.foreignSubject.id, mode: "ANY_OF", roomIds: [h.rooms.rLab1.id] },
  }));
  assert.equal(crossSubj.status, 404);

  // Valid PUT for SUBJECT and ROOM
  const okSubj = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    body: { ownerType: "SUBJECT", subjectId: h.subjects.sProg.id, mode: "ALL_OF", roomIds: [h.rooms.rLab1.id, h.rooms.rLab2.id] },
  }));
  assert.equal(okSubj.status, 200);

  const okRoom = await h.roomRulesRoute.PUT(makeReq({
    method: "PUT",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    body: { ownerType: "ROOM", roomId: h.rooms.rLab1.id, mode: "ALLOW_ANY", subjectIds: [h.subjects.sProg.id] },
  }));
  assert.equal(okRoom.status, 200);

  // GET returns all 3 rules in WS1
  const listRes = await h.roomRulesRoute.GET(makeReq({
    method: "GET",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
  }));
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.length, 3);

  // Clone WS1 -> WS3 preserves all 3 rules remapped to WS3 IDs
  const ws3 = await h.root.workspace.create({ data: { name: "WS3 Clone" } });
  await h.root.$transaction(async tx => {
    await h.cloneWorkspaceData(tx, h.ws1.id, ws3.id);
  });
  const ws3Rules = await h.root.subjectRoomRule.findMany({
    where: { workspaceId: ws3.id },
    include: { subject: true, room: true },
  });
  assert.equal(ws3Rules.length, 3);
  assert.ok(ws3Rules.every(r => r.subject.workspaceId === ws3.id && r.room.workspaceId === ws3.id));
  assert.ok(ws3Rules.every(r => r.subjectId !== h.subjects.sProg.id && r.roomId !== h.rooms.rLab1.id));

  // DELETE by ownerType + subjectId clears only SUBJECT rules
  const delRes = await h.roomRulesRoute.DELETE(makeReq({
    method: "DELETE",
    userToken: h.ownerToken,
    workspaceHeader: h.ws1.id,
    url: `https://timetable.example/api/room-rules?ownerType=SUBJECT&subjectId=${h.subjects.sProg.id}`,
  }));
  assert.equal(delRes.status, 200);
  const remaining = await h.db1.subjectRoomRule.findMany();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].ownerType, "ROOM");
});
