// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /schedules/replan/replan ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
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
function makeReq({
  method = "POST",
  body,
  userToken,
  adminToken,
  workspaceHeader,
  url = "https://timetable.example/api/schedules/replan/preview",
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
  const folder = mkdtempSync(join(tmpdir(), "phase7-replan-test-"));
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
        (30, 'sub-outsider', 'outsider@school.test', CURRENT_TIMESTAMP, 'Outsider');

      INSERT INTO Workspace (id, name, createdBy) VALUES (2, 'ชุดงาน Phase 7', 10);
      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 11, 'EDITOR'),
        (2, 12, 'VIEWER');

      -- Legacy workspace 1
      INSERT INTO Teacher (workspaceId, id, code, name, maxPeriodsPerDay) VALUES (1, 50, 'T050', 'ครูเดิม', 4);
      INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES (1, 50, 'ปวช.1 เดิม', 1);
      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES (1, 50, 'LEG101', 'วิชาเดิม', 1);
      INSERT INTO Room (workspaceId, id, name) VALUES (1, 50, 'R-LEG');
      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (1, 50, 1, '08:00', '09:00', 0),
        (1, 51, 2, '09:00', '10:00', 0);
      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked)
        VALUES (1, 50, 50, 50, 50, 50, 1, 50, 0);

      -- Google workspace 2
      INSERT INTO Teacher (workspaceId, id, code, name, maxPeriodsPerDay) VALUES
        (2, 101, 'T101', 'ครูสมชาย', 2),
        (2, 102, 'T102', 'ครูสมหญิง', 4),
        (2, 103, 'T103', 'ครูมานะ', 4);
      INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES (2, 20, 101);

      INSERT INTO ClassGroup (workspaceId, id, name, year, maxEndPeriod) VALUES
        (2, 101, 'ปวช.1/1', 1, 3),
        (2, 102, 'ปวช.1/2', 1, NULL);

      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek, isCommon, pairedMode) VALUES
        (2, 101, 'MATH101', 'คณิตศาสตร์', 1, 1, 'SHARED_ROOM'),
        (2, 102, 'ENG101', 'ภาษาอังกฤษ', 1, 0, NULL),
        (2, 103, 'SCI101', 'วิทยาศาสตร์', 1, 0, NULL);

      INSERT INTO Room (workspaceId, id, name) VALUES
        (2, 101, 'ห้อง 101'),
        (2, 102, 'ห้อง 102'),
        (2, 103, 'ห้อง 103');

      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (2, 101, 1, '08:00', '09:00', 0),
        (2, 102, 2, '09:00', '10:00', 0),
        (2, 103, 3, '10:00', '11:00', 0),
        (2, 104, 4, '11:00', '12:00', 1),
        (2, 105, 5, '13:00', '14:00', 0);

      -- Schedule 101: shared lesson (G101 + G102), T101, Mon P1, Room 101
      -- Schedule 102: G101 ENG101, T102, Mon P2, Room 102
      -- Schedule 103: G102 ENG101, T102, Tue P1, Room 101
      -- Schedule 104: G101 SCI101 (locked), T103, Wed P1, Room 101
      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES
        (2, 101, 101, 101, 101, 101, 1, 101, 0),
        (2, 102, 101, 102, 102, 102, 1, 102, 0),
        (2, 103, 102, 102, 102, 101, 2, 101, 0),
        (2, 104, 101, 103, 103, 101, 3, 101, 1);

      INSERT INTO ScheduleGroup (workspaceId, scheduleId, classGroupId, dayOfWeek, periodId) VALUES
        (2, 101, 102, 1, 101);

      -- Teacher 102 busy on Thu P1; LockedSlot for G101 on Thu P2
      INSERT INTO TeacherBusy (workspaceId, teacherId, dayOfWeek, periodId, reason) VALUES
        (2, 102, 4, 101, 'ประชุม');
      INSERT INTO LockedSlot (workspaceId, classGroupId, dayOfWeek, periodId, label) VALUES
        (2, 101, 4, 102, 'กิจกรรมโฮมรูม');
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
  const replan = transpile("lib/replan.ts", {
    "./school-calendar": schoolCal,
    "./publication": publication,
    "./room-rules": roomRules,
  });

  const deps = {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/publication": publication,
    "@/lib/term-scope": transpile("lib/term-scope.ts", {}),
    "@/lib/replan": replan,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
  };

  const routes = {
    preview: transpile("app/api/schedules/replan/preview/route.ts", deps),
    confirm: transpile("app/api/schedules/replan/confirm/route.ts", deps),
    drafts: transpile("app/api/publications/drafts/route.ts", deps),
    publish: transpile("app/api/publications/publish/route.ts", deps),
    teacherPublished: transpile("app/api/teacher/published-schedule/route.ts", deps),
    publishedTimetable: transpile("app/api/published-timetable/route.ts", deps),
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
  for (const [key, userId] of [["owner", 10], ["editor", 11], ["viewer", 12], ["teacher1", 20], ["outsider", 30]]) {
    await root.userSession.create({ data: { tokenHash: sha256(tokens[key]), userId, activeWorkspaceId: 2, expiresAt } });
  }

  return { root, dbPath, routes, tokens };
}

test("move to empty slot: preview is read-only, confirm updates atomically, and teacher published view stays unchanged", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Publish v1 first (need G102 to have SCI101 or set SCI101 optional via group req; publish after adding G102 SCI101)
  await root.schedule.create({
    data: { workspaceId: 2, classGroupId: 102, subjectId: 103, teacherId: 103, roomId: 102, dayOfWeek: 3, periodId: 102 },
  });
  const d1 = await routes.drafts.POST(makeReq({ userToken: tokens.owner, workspaceHeader: 2, body: { changeSummary: "v1" } }));
  assert.equal(d1.status, 201);
  const v1Id = d1.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    userToken: tokens.owner, workspaceHeader: 2, body: { versionId: v1Id, expectedPublishedVersionId: null },
  }))).status, 200);

  const versionsBefore = await root.scheduleVersion.count({ where: { workspaceId: 2 } });
  const auditsBefore = await root.auditEvent.count({ where: { workspaceId: 2 } });

  // Preview moving shared Schedule 101 (Mon P1 R101) -> Tue P2 R102 (empty)
  const preview = await routes.preview.POST(makeReq({
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: { scheduleId: 101, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 102 },
  }));
  assert.equal(preview.status, 200);
  assert.equal(preview.body.status, "READY");
  assert.equal(preview.body.canApplyDirect, true);
  assert.equal(preview.body.directPlan.moves.length, 1);
  assert.equal(preview.body.directPlan.affectedSchedules[0].groups.length, 2);

  // Preview MUST NOT modify Schedule, ScheduleVersion, or AuditEvent
  assert.equal((await root.schedule.findUnique({ where: { id: 101 } })).dayOfWeek, 1);
  assert.equal(await root.scheduleVersion.count({ where: { workspaceId: 2 } }), versionsBefore);
  assert.equal(await root.auditEvent.count({ where: { workspaceId: 2 } }), auditsBefore);

  // Confirm the move
  const confirmed = await routes.confirm.POST(makeReq({
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: {
      expectedStateHash: preview.body.stateHash,
      moves: preview.body.directPlan.moves,
      idempotencyKey: "move-empty-001",
    },
  }));
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.ok, true);
  assert.equal(confirmed.body.idempotentReplay, false);
  assert.equal(confirmed.body.version.status, "DRAFT");

  // Schedule 101 AND both its ScheduleGroup rows moved to Tue P2 R102
  const moved = await root.schedule.findUnique({ where: { id: 101 }, include: { groups: true } });
  assert.equal(moved.dayOfWeek, 2);
  assert.equal(moved.periodId, 102);
  assert.equal(moved.roomId, 102);
  assert.equal(moved.groups.length, 2);
  assert.ok(moved.groups.every(g => g.dayOfWeek === 2 && g.periodId === 102));

  // Teacher 1 & Viewer STILL see published v1 (Mon P1), NOT the uncommitted/unpublished draft!
  const teacherView = await routes.teacherPublished.GET(makeReq({
    method: "GET",
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacherView.status, 200);
  assert.equal(teacherView.body.version.id, v1Id);
  assert.equal(teacherView.body.schedules[0].dayOfWeek, 1);
  assert.equal(teacherView.body.schedules[0].periodNo, 1);
});

test("conflict preview proposes alternate room/slot first then swap/shift, and swap commits both schedules atomically", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // 1. Room-only conflict: move Schedule 103 (G102, T102, Tue P1 R101) -> Wed P1 R101 (occupied by locked Schedule 104 of G101, T103)
  // G102 & T102 are free on Wed P1, ONLY Room 101 is taken -> ALTERNATE_ROOM must appear first!
  const roomConflict = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 103, targetDayOfWeek: 3, targetPeriodId: 101, targetRoomId: 101 },
  }));
  assert.equal(roomConflict.status, 200);
  assert.equal(roomConflict.body.status, "CONFLICT");
  assert.equal(roomConflict.body.canApplyDirect, false);
  assert.ok(roomConflict.body.conflicts.some(c => c.code === "ROOM_CONFLICT"));
  assert.equal(roomConflict.body.alternatives[0].strategy, "ALTERNATE_ROOM");
  assert.equal(roomConflict.body.alternatives[0].moves.length, 1);

  // 2. Group+Room conflict on unlocked schedule: move shared Schedule 101 (Mon P1 R101) -> Mon P2 R102 (occupied by Schedule 102 of G101)
  const swapPreview = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 101, targetDayOfWeek: 1, targetPeriodId: 102, targetRoomId: 102 },
  }));
  assert.equal(swapPreview.status, 200);
  assert.equal(swapPreview.body.status, "CONFLICT");
  assert.ok(swapPreview.body.conflicts.some(c => c.code === "GROUP_CONFLICT"));
  assert.ok(swapPreview.body.conflicts.some(c => c.code === "ROOM_CONFLICT"));

  // Single-move alternatives MUST come before SWAP/SHIFT
  const firstAltIdx = swapPreview.body.alternatives.findIndex(a => a.strategy === "ALTERNATE_SLOT");
  const swapPlan = swapPreview.body.alternatives.find(a => a.strategy === "SWAP");
  assert.ok(firstAltIdx >= 0);
  assert.ok(swapPlan, "expected a SWAP alternative");
  assert.ok(firstAltIdx < swapPreview.body.alternatives.indexOf(swapPlan));
  assert.equal(swapPlan.moves.length, 2);
  assert.equal(swapPlan.affectedSchedules.length, 2);

  // Confirm the 2-schedule SWAP (tests SQLite two-phase unique constraint handling + shared lesson ScheduleGroup cascade!)
  const swapConfirm = await routes.confirm.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: {
      expectedStateHash: swapPreview.body.stateHash,
      moves: swapPlan.moves,
      idempotencyKey: "swap-101-102",
    },
  }));
  assert.equal(swapConfirm.status, 200);
  const s101 = await root.schedule.findUnique({ where: { id: 101 }, include: { groups: true } });
  const s102 = await root.schedule.findUnique({ where: { id: 102 }, include: { groups: true } });
  assert.equal(s101.dayOfWeek, 1);
  assert.equal(s101.periodId, 102);
  assert.equal(s101.roomId, 102);
  assert.ok(s101.groups.every(g => g.dayOfWeek === 1 && g.periodId === 102));
  assert.equal(s102.dayOfWeek, 1);
  assert.equal(s102.periodId, 101);
  assert.ok(s102.groups.every(g => g.dayOfWeek === 1 && g.periodId === 101));
});

test("hard rule violations (locked, lunch, holiday, maxEndPeriod, lockedSlot, teacherBusy, daily limit) and no-alternative BLOCKED state", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // 1. Locked schedule -> BLOCKED with no alternatives; confirm returns 422
  const lockedPreview = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 104, targetDayOfWeek: 3, targetPeriodId: 102, targetRoomId: 102 },
  }));
  assert.equal(lockedPreview.status, 200);
  assert.equal(lockedPreview.body.status, "BLOCKED");
  assert.deepEqual(lockedPreview.body.alternatives, []);
  assert.ok(lockedPreview.body.conflicts.some(c => c.code === "SCHEDULE_LOCKED"));

  const lockedConfirm = await routes.confirm.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: {
      expectedStateHash: lockedPreview.body.stateHash,
      moves: [{ scheduleId: 104, dayOfWeek: 3, periodId: 102, roomId: 102 }],
    },
  }));
  assert.equal(lockedConfirm.status, 422);
  assert.equal(lockedConfirm.body.code, "REPLAN_INVALID");

  // 2. Lunch period (P104), maxEndPeriod (P105 for G101 max=3), TeacherBusy (T102 Thu P1), LockedSlot (G101 Thu P2)
  for (const [schedId, day, pid, expectedCode] of [
    [102, 2, 104, "LUNCH_PERIOD"],
    [102, 2, 105, "GROUP_MAX_END_PERIOD"],
    [102, 4, 101, "TEACHER_BUSY"],
    [102, 4, 102, "LOCKED_SLOT_CONFLICT"],
  ]) {
    const res = await routes.preview.POST(makeReq({
      userToken: tokens.owner,
      workspaceHeader: 2,
      body: { scheduleId: schedId, targetDayOfWeek: day, targetPeriodId: pid, targetRoomId: 103 },
    }));
    assert.equal(res.status, 200);
    assert.equal(res.body.canApplyDirect, false);
    assert.ok(res.body.conflicts.some(c => c.code === expectedCode), `expected ${expectedCode}`);
  }

  // 2b. Teacher daily limit: Teacher 101 has maxPeriodsPerDay=2; add 2 lessons for T101 on Tue, then try moving Schedule 101 to Tue P3 -> TEACHER_DAILY_LIMIT
  await root.schedule.create({ data: { workspaceId: 2, classGroupId: 101, subjectId: 102, teacherId: 101, roomId: 102, dayOfWeek: 2, periodId: 101 } });
  await root.schedule.create({ data: { workspaceId: 2, classGroupId: 101, subjectId: 103, teacherId: 101, roomId: 102, dayOfWeek: 2, periodId: 102 } });
  const dailyLimitRes = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 101, targetDayOfWeek: 2, targetPeriodId: 103, targetRoomId: 103 },
  }));
  assert.equal(dailyLimitRes.status, 200);
  assert.equal(dailyLimitRes.body.canApplyDirect, false);
  assert.ok(dailyLimitRes.body.conflicts.some(c => c.code === "TEACHER_DAILY_LIMIT"));

  // 3. Weekly holiday + no-alternative BLOCKED state: close Tue..Fri (mask 30) for G101, lock Mon P3, lock Schedule 101, and mark T102 busy on Mon P2 so no room/slot is available
  await root.classGroup.update({ where: { id: 101 }, data: { closedWeekdays: 30 } }); // Tue, Wed, Thu, Fri closed
  await root.lockedSlot.create({ data: { workspaceId: 2, classGroupId: 101, dayOfWeek: 1, periodId: 103, label: "ล็อกคาบ 3" } });
  await root.schedule.update({ where: { id: 101 }, data: { isLocked: true } });
  await root.teacherBusy.create({ data: { workspaceId: 2, teacherId: 102, dayOfWeek: 1, periodId: 102, reason: "ติดภารกิจ" } });

  const noAlt = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 102, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 103 },
  }));
  assert.equal(noAlt.status, 200);
  assert.equal(noAlt.body.status, "BLOCKED");
  assert.ok(noAlt.body.conflicts.some(c => c.code === "GROUP_CALENDAR_CONFLICT"));
  assert.deepEqual(noAlt.body.alternatives, []);
});

test("multi-move failure mid-transaction rolls back all Schedule, ScheduleGroup, and ScheduleVersion writes", async t => {
  const { root, dbPath, routes, tokens } = await setupHarness(t);

  const preview = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 101, targetDayOfWeek: 1, targetPeriodId: 102, targetRoomId: 102 },
  }));
  const swapPlan = preview.body.alternatives.find(a => a.strategy === "SWAP");
  assert.ok(swapPlan);

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TRIGGER fail_replan_audit
      BEFORE INSERT ON AuditEvent
      WHEN NEW.action = 'VERSION_DRAFT_CREATED'
      BEGIN
        SELECT RAISE(ABORT, 'simulated mid-tx failure');
      END;
    `);
  } finally {
    db.close();
  }

  const res = await routes.confirm.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { expectedStateHash: preview.body.stateHash, moves: swapPlan.moves },
  }));
  assert.equal(res.status, 500);

  const dbDrop = new DatabaseSync(dbPath);
  try {
    dbDrop.exec("DROP TRIGGER fail_replan_audit;");
  } finally {
    dbDrop.close();
  }

  // Both schedules and their ScheduleGroups MUST remain at their original slots, with 0 versions created
  const s101 = await root.schedule.findUnique({ where: { id: 101 }, include: { groups: true } });
  const s102 = await root.schedule.findUnique({ where: { id: 102 }, include: { groups: true } });
  assert.equal(s101.dayOfWeek, 1);
  assert.equal(s101.periodId, 101);
  assert.equal(s101.roomId, 101);
  assert.ok(s101.groups.every(g => g.dayOfWeek === 1 && g.periodId === 101));
  assert.equal(s102.dayOfWeek, 1);
  assert.equal(s102.periodId, 102);
  assert.equal(s102.roomId, 102);
  assert.equal(await root.scheduleVersion.count({ where: { workspaceId: 2 } }), 0);
});

test("stale state (409), idempotent repeat & concurrent confirm, and idempotency conflict (409)", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // 1. Stale state: preview, then change calendar rule -> confirm returns 409 STALE_STATE
  const p1 = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 102, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 102 },
  }));
  assert.equal(p1.status, 200);
  await root.classGroup.update({ where: { id: 101 }, data: { closedWeekdays: 16 } }); // Friday closed

  const staleRes = await routes.confirm.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { expectedStateHash: p1.body.stateHash, moves: p1.body.directPlan.moves },
  }));
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.body.code, "STALE_STATE");

  // 2. Concurrent confirm WITH same idempotencyKey -> both return 200, only 1 draft & 1 audit created!
  const p2 = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 102, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 102 },
  }));
  const [cA, cB] = await Promise.all([
    routes.confirm.POST(makeReq({
      userToken: tokens.owner,
      workspaceHeader: 2,
      body: { expectedStateHash: p2.body.stateHash, moves: p2.body.directPlan.moves, idempotencyKey: "idem-concurrent-1" },
    })),
    routes.confirm.POST(makeReq({
      userToken: tokens.owner,
      workspaceHeader: 2,
      body: { expectedStateHash: p2.body.stateHash, moves: p2.body.directPlan.moves, idempotencyKey: "idem-concurrent-1" },
    })),
  ]);
  assert.deepEqual([cA.status, cB.status], [200, 200]);
  assert.equal([cA.body.idempotentReplay, cB.body.idempotentReplay].filter(Boolean).length, 1);
  assert.equal(await root.scheduleVersion.count({ where: { workspaceId: 2 } }), 1);
  assert.equal(await root.auditEvent.count({ where: { workspaceId: 2 } }), 1);

  // Reusing same idempotencyKey with DIFFERENT moves -> 409 IDEMPOTENCY_CONFLICT
  const conflictKey = await routes.confirm.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: {
      expectedStateHash: cA.body.stateHash,
      moves: [{ scheduleId: 102, dayOfWeek: 2, periodId: 103, roomId: 102 }],
      idempotencyKey: "idem-concurrent-1",
    },
  }));
  assert.equal(conflictKey.status, 409);
  assert.equal(conflictKey.body.code, "IDEMPOTENCY_CONFLICT");

  // 3. Concurrent confirm WITHOUT idempotencyKey -> [200, 409], only 1 additional draft & audit!
  const p3 = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 102, targetDayOfWeek: 2, targetPeriodId: 103, targetRoomId: 102 },
  }));
  const [cC, cD] = await Promise.all([
    routes.confirm.POST(makeReq({
      userToken: tokens.owner,
      workspaceHeader: 2,
      body: { expectedStateHash: p3.body.stateHash, moves: p3.body.directPlan.moves },
    })),
    routes.confirm.POST(makeReq({
      userToken: tokens.owner,
      workspaceHeader: 2,
      body: { expectedStateHash: p3.body.stateHash, moves: p3.body.directPlan.moves },
    })),
  ]);
  assert.deepEqual([cC.status, cD.status].sort((a, b) => a - b), [200, 409]);
  assert.equal(await root.scheduleVersion.count({ where: { workspaceId: 2 } }), 2);
  assert.equal(await root.auditEvent.count({ where: { workspaceId: 2 } }), 2);
});

test("permissions (Viewer, Teacher, Outsider denied 403; workspace switch 409; cross-workspace scheduleId 404; Legacy Admin allowed on legacy workspace)", async t => {
  const { routes, tokens } = await setupHarness(t);

  const payload = { scheduleId: 102, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 102 };

  // Viewer, Teacher, Outsider denied 403 on both preview & confirm
  for (const token of [tokens.viewer, tokens.teacher1, tokens.outsider]) {
    assert.equal((await routes.preview.POST(makeReq({ userToken: token, workspaceHeader: 2, body: payload }))).status, 403);
    assert.equal((await routes.confirm.POST(makeReq({
      userToken: token,
      workspaceHeader: 2,
      body: { expectedStateHash: "a".repeat(64), moves: [{ scheduleId: 102, dayOfWeek: 2, periodId: 102, roomId: 102 }] },
    }))).status, 403);
  }

  // Workspace switched in another tab (header != active workspace) -> 409
  const mismatch = await routes.preview.POST(makeReq({ userToken: tokens.owner, workspaceHeader: 1, body: payload }));
  assert.equal(mismatch.status, 409);

  // Cross-workspace scheduleId (Owner on workspace 2 tries to touch workspace 1's scheduleId 50) -> 404
  const crossWs = await routes.preview.POST(makeReq({
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { scheduleId: 50, targetDayOfWeek: 2, targetPeriodId: 102, targetRoomId: 102 },
  }));
  assert.equal(crossWs.status, 404);

  // Legacy Admin allowed on legacy workspace 1
  const legPreview = await routes.preview.POST(makeReq({
    adminToken: tokens.admin,
    workspaceHeader: 1,
    body: { scheduleId: 50, targetDayOfWeek: 2, targetPeriodId: 51, targetRoomId: 50 },
  }));
  assert.equal(legPreview.status, 200);
  assert.equal(legPreview.body.status, "READY");
  const legConfirm = await routes.confirm.POST(makeReq({
    adminToken: tokens.admin,
    workspaceHeader: 1,
    body: { expectedStateHash: legPreview.body.stateHash, moves: legPreview.body.directPlan.moves },
  }));
  assert.equal(legConfirm.status, 200);
});
