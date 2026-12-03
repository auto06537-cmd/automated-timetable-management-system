// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /publications/publication ตาม test ด้านล่าง.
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
  adminToken,
  workspaceHeader,
  url = "https://timetable.example/api/publications",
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
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

// เตรียมฐานข้อมูลชั่วคราว session และ dependency mock.
async function setupHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), "phase6-pub-test-"));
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
        (21, 'sub-t2', 'teacher2@school.test', CURRENT_TIMESTAMP, 'ครูสมหญิง'),
        (30, 'sub-outsider', 'outsider@school.test', CURRENT_TIMESTAMP, 'Outsider');

      INSERT INTO Workspace (id, name, createdBy) VALUES
        (2, 'ชุดงานหลัก 2569', 10);

      INSERT INTO WorkspaceMember (workspaceId, userId, role) VALUES
        (2, 10, 'OWNER'),
        (2, 11, 'EDITOR'),
        (2, 12, 'VIEWER');

      -- Legacy workspace (1) minimal valid timetable for legacy admin test
      INSERT INTO Teacher (workspaceId, id, code, name) VALUES (1, 50, 'T050', 'ครูชุดเดิม');
      INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES (1, 50, 'ปวช.1 เดิม', 1);
      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES (1, 50, 'LEG101', 'วิชาเดิม', 1);
      INSERT INTO Room (workspaceId, id, name) VALUES (1, 50, 'R-LEG');
      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES (1, 50, 1, '08:00', '09:00', 0);
      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked)
        VALUES (1, 50, 50, 50, 50, 50, 1, 50, 0);

      -- Google workspace (2) valid timetable with 1 shared lesson (G101 + G102) + 2 individual lessons
      INSERT INTO Teacher (workspaceId, id, code, name) VALUES
        (2, 101, 'T101', 'ครูสมชาย'),
        (2, 102, 'T102', 'ครูสมหญิง'),
        (2, 103, 'T103', 'ครูสำรอง');

      INSERT INTO TeacherAccount (workspaceId, userId, teacherId) VALUES
        (2, 20, 101),
        (2, 21, 102);

      INSERT INTO ClassGroup (workspaceId, id, name, year) VALUES
        (2, 101, 'ปวช.1/1', 1),
        (2, 102, 'ปวช.1/2', 1);

      INSERT INTO Subject (workspaceId, id, code, name, periodsPerWeek) VALUES
        (2, 101, 'MATH101', 'คณิตศาสตร์', 1),
        (2, 102, 'ENG101', 'ภาษาอังกฤษ', 1);

      INSERT INTO Room (workspaceId, id, name) VALUES
        (2, 101, 'ห้อง 101'),
        (2, 102, 'ห้อง 102');

      INSERT INTO Period (workspaceId, id, periodNo, startTime, endTime, isLunch) VALUES
        (2, 101, 1, '08:00', '09:00', 0),
        (2, 102, 2, '09:00', '10:00', 0);

      -- Shared lesson: Schedule 101 taught by T101 in Room 101 on Mon P1 for both G101 and G102
      INSERT INTO Schedule (workspaceId, id, classGroupId, subjectId, teacherId, roomId, dayOfWeek, periodId, isLocked) VALUES
        (2, 101, 101, 101, 101, 101, 1, 101, 0),
        (2, 102, 101, 102, 102, 102, 1, 102, 0),
        (2, 103, 102, 102, 102, 101, 2, 101, 0);

      INSERT INTO ScheduleGroup (workspaceId, scheduleId, classGroupId, dayOfWeek, periodId) VALUES
        (2, 101, 102, 1, 101);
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

  const termScope = transpile("lib/term-scope.ts", {});
  const routeDeps = {
    "next/server": nextServer,
    "@/lib/authorization": authzExports,
    "@/lib/prisma": { prisma: root },
    "@/lib/publication": publication,
    "@/lib/term-scope": termScope,
    "@/app/api/validate/validation": validation,
    "@/lib/request-json": reqJson,
    "@/app/api/schedules/data": schedData,
    "../schedules/data": schedData,
    "@/lib/workspace-clone": { cloneWorkspaceData: async () => {} },
    "@/lib/workspace-session": wsExports,
    "@/lib/workspace-prisma": wp,
    "@/lib/auth": auth,
  };

  const routes = {
    publications: transpile("app/api/publications/route.ts", routeDeps),
    drafts: transpile("app/api/publications/drafts/route.ts", routeDeps),
    versionDetail: transpile("app/api/publications/versions/[id]/route.ts", routeDeps),
    publish: transpile("app/api/publications/publish/route.ts", routeDeps),
    rollback: transpile("app/api/publications/rollback/route.ts", routeDeps),
    publishedTimetable: transpile("app/api/published-timetable/route.ts", routeDeps),
    teacherPublished: transpile("app/api/teacher/published-schedule/route.ts", routeDeps),
    workspaces: transpile("app/api/workspaces/route.ts", routeDeps),
    legacyTeacherSchedule: transpile("app/api/teacher-schedule/route.ts", routeDeps),
  };

  const expiresAt = new Date(Date.now() + 3_600_000);
  // สร้าง token สำหรับ session หรือ invitation ใน test.
  const genToken = () => randomBytes(32).toString("base64url");
  const tokens = {
    admin: genToken(),
    owner: genToken(),
    editor: genToken(),
    viewer: genToken(),
    teacher1: genToken(),
    teacher2: genToken(),
    outsider: genToken(),
  };

  await root.adminSession.create({ data: { tokenHash: sha256(tokens.admin), adminId: 1, activeWorkspaceId: 1, expiresAt } });
  for (const [key, userId, activeWorkspaceId] of [
    ["owner", 10, 2],
    ["editor", 11, 2],
    ["viewer", 12, 2],
    ["teacher1", 20, 2],
    ["teacher2", 21, 2],
    ["outsider", 30, 2],
  ]) {
    await root.userSession.create({
      data: { tokenHash: sha256(tokens[key]), userId, activeWorkspaceId, expiresAt },
    });
  }

  return { root, dbPath, routes, tokens };
}

test("first publish, second publish, shared lesson snapshot, and snapshot immutability", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Before any publication: Viewer and Teacher receive published=false
  const preViewer = await routes.publishedTimetable.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }));
  assert.equal(preViewer.status, 200);
  assert.equal(preViewer.body.published, false);
  assert.equal(preViewer.body.entries.length, 0);

  const preTeacher = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(preTeacher.status, 200);
  assert.equal(preTeacher.body.published, false);
  assert.equal(preTeacher.body.total, 0);

  // Editor creates draft v1
  const draft1Res = await routes.drafts.POST(makeReq({
    method: "POST",
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: { changeSummary: "ฉบับแรกของภาคเรียน" },
  }));
  assert.equal(draft1Res.status, 201);
  assert.equal(draft1Res.body.version.versionNo, 1);
  assert.equal(draft1Res.body.version.status, "DRAFT");
  assert.equal(draft1Res.body.version.entryCount, 3);
  assert.equal(draft1Res.body.version.validationSummary.ready, true);
  const v1Id = draft1Res.body.version.id;

  // Shared lesson stored as 1 ScheduleVersionEntry linked to both G101 and G102
  const v1Detail = await routes.versionDetail.GET(
    makeReq({ userToken: tokens.editor, workspaceHeader: 2 }),
    { params: { id: String(v1Id) } },
  );
  assert.equal(v1Detail.status, 200);
  assert.equal(v1Detail.body.entries.length, 3);
  const sharedEntry = v1Detail.body.entries.find(e => e.subjectCode === "MATH101");
  assert.ok(sharedEntry);
  assert.deepEqual(
    sharedEntry.groups.map(g => g.classGroupName),
    ["ปวช.1/1", "ปวช.1/2"],
  );

  // Editor cannot publish (403)
  const editorPublish = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null },
  }));
  assert.equal(editorPublish.status, 403);

  // Owner publishes v1
  const pub1 = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null, expectedContentHash: draft1Res.body.version.contentHash },
  }));
  assert.equal(pub1.status, 200);
  assert.equal(pub1.body.publishedVersionId, v1Id);
  assert.equal(pub1.body.versionNo, 1);

  // Mutate master data (teacher name, subject name, room name, group name, period time)
  await root.teacher.update({ where: { id: 101 }, data: { name: "ครูสมชาย (เปลี่ยนชื่อ)" } });
  await root.subject.update({ where: { id: 101 }, data: { name: "คณิตศาสตร์ประยุกต์ใหม่" } });
  await root.room.update({ where: { id: 101 }, data: { name: "ห้อง 101-ปรับปรุง" } });
  await root.classGroup.update({ where: { id: 101 }, data: { name: "ปวช.1/1-ใหม่" } });
  await root.period.update({ where: { id: 101 }, data: { startTime: "08:30", endTime: "09:30" } });

  // Snapshot immutability check: Viewer & Teacher & Version Detail STILL see original v1 values!
  const viewerV1 = await routes.publishedTimetable.GET(makeReq({
    userToken: tokens.viewer,
    workspaceHeader: 2,
    url: "https://timetable.example/api/published-timetable?classGroupId=102",
  }));
  assert.equal(viewerV1.status, 200);
  assert.equal(viewerV1.body.published, true);
  assert.equal(viewerV1.body.version.id, v1Id);
  assert.equal(viewerV1.body.entries.length, 2); // shared MATH101 + G102's ENG101
  const viewerShared = viewerV1.body.entries.find(e => e.subjectCode === "MATH101");
  assert.equal(viewerShared.teacherName, "ครูสมชาย");
  assert.equal(viewerShared.subjectName, "คณิตศาสตร์");
  assert.equal(viewerShared.roomName, "ห้อง 101");
  assert.equal(viewerShared.startTime, "08:00");
  assert.equal(viewerShared.endTime, "09:00");
  assert.deepEqual(viewerShared.groups.map(g => g.classGroupName), ["ปวช.1/1", "ปวช.1/2"]);

  const teacher1V1 = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacher1V1.status, 200);
  assert.equal(teacher1V1.body.published, true);
  assert.equal(teacher1V1.body.total, 1); // shared lesson counted ONCE
  assert.equal(teacher1V1.body.schedules[0].teacherName, "ครูสมชาย");
  assert.equal(teacher1V1.body.schedules[0].startTime, "08:00");
  assert.deepEqual(teacher1V1.body.schedules[0].groups.map(g => g.classGroupName), ["ปวช.1/1", "ปวช.1/2"]);

  // Create draft v2 capturing updated master data and publish as second publication
  const draft2Res = await routes.drafts.POST(makeReq({
    method: "POST",
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: { changeSummary: "ปรับปรุงชื่อห้องและเวลาคาบ 1" },
  }));
  assert.equal(draft2Res.status, 201);
  const v2Id = draft2Res.body.version.id;

  const pub2 = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: v2Id, expectedPublishedVersionId: v1Id },
  }));
  assert.equal(pub2.status, 200);
  assert.equal(pub2.body.publishedVersionId, v2Id);
  assert.equal(pub2.body.previousVersionId, v1Id);

  // History shows v2 PUBLISHED, v1 ARCHIVED; v1 still keeps original labels while v2 has new labels
  const listRes = await routes.publications.GET(makeReq({ userToken: tokens.editor, workspaceHeader: 2 }));
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.activePublishedVersionId, v2Id);
  const byId = new Map(listRes.body.versions.map(v => [v.id, v]));
  assert.equal(byId.get(v2Id).status, "PUBLISHED");
  assert.equal(byId.get(v1Id).status, "ARCHIVED");
  assert.ok(listRes.body.auditEvents.some(e => e.action === "VERSION_PUBLISHED" && e.targetVersionId === v2Id));

  const teacher1V2 = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacher1V2.body.schedules[0].teacherName, "ครูสมชาย (เปลี่ยนชื่อ)");
  assert.equal(teacher1V2.body.schedules[0].startTime, "08:30");

  const v1HistoryAfterV2 = await routes.versionDetail.GET(
    makeReq({ userToken: tokens.owner, workspaceHeader: 2 }),
    { params: { id: String(v1Id) } },
  );
  assert.equal(v1HistoryAfterV2.body.version.status, "ARCHIVED");
  assert.equal(
    v1HistoryAfterV2.body.entries.find(e => e.subjectCode === "MATH101").teacherName,
    "ครูสมชาย",
  );
});

test("valid rollback creates draft with restoredFromVersionId, preserves active version until published, and keeps original history readable", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Publish v1
  const d1 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  const v1Id = d1.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null },
  }))).status, 200);

  // Switch ENG101 to Teacher 103 (keep Teacher 102 existing), rename Teacher 101 & Period 1, then publish v2
  await root.schedule.updateMany({ where: { workspaceId: 2, teacherId: 102 }, data: { teacherId: 103 } });
  await root.teacher.update({ where: { id: 101 }, data: { name: "ครูสมชาย-ชื่อใหม่" } });
  await root.period.update({ where: { id: 101 }, data: { startTime: "08:30", endTime: "09:30" } });

  const d2 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: { changeSummary: "เปลี่ยนครูภาษาอังกฤษ" } }));
  const v2Id = d2.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v2Id, expectedPublishedVersionId: v1Id },
  }))).status, 200);

  // Modify the live working Schedule (making it invalid/empty) to prove rollback validates its OWN entries, not live Schedule
  await root.schedule.deleteMany({ where: { workspaceId: 2 } });

  // Editor rolls back to v1 -> creates draft v3 with ready=true, active publication stays v2!
  const rb = await routes.rollback.POST(makeReq({
    method: "POST",
    userToken: tokens.editor,
    workspaceHeader: 2,
    body: { sourceVersionId: v1Id, changeSummary: "ย้อนกลับใช้ฉบับ 1" },
  }));
  assert.equal(rb.status, 201);
  assert.equal(rb.body.version.status, "DRAFT");
  assert.equal(rb.body.version.restoredFromVersionId, v1Id);
  assert.equal(rb.body.version.validationSummary.ready, true);
  assert.equal(rb.body.activePublishedVersionId, v2Id);
  assert.deepEqual(rb.body.reconciliationWarnings, []);

  // Viewer & Teacher MUST still see v2 until v3 is explicitly published
  const viewerBeforePublish = await routes.publishedTimetable.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }));
  assert.equal(viewerBeforePublish.body.version.id, v2Id);
  const teacherBeforePublish = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacherBeforePublish.body.version.id, v2Id);
  assert.equal(teacherBeforePublish.body.schedules[0].teacherName, "ครูสมชาย-ชื่อใหม่");

  // Owner publishes valid rollback draft v3 -> Viewer & Teacher now see v3 (restored from v1)
  const v3Id = rb.body.version.id;
  const pub3 = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: v3Id, expectedPublishedVersionId: v2Id },
  }));
  assert.equal(pub3.status, 200);
  assert.equal(pub3.body.publishedVersionId, v3Id);

  const viewerAfterPublish = await routes.publishedTimetable.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }));
  assert.equal(viewerAfterPublish.body.version.id, v3Id);
  assert.equal(viewerAfterPublish.body.version.restoredFromVersionId, v1Id);
  assert.ok(viewerAfterPublish.body.entries.some(e => e.teacherName === "ครูสมหญิง"));

  // Original v1 history still retains v1's saved teacher name and period time
  const v1History = await routes.versionDetail.GET(
    makeReq({ userToken: tokens.owner, workspaceHeader: 2 }),
    { params: { id: String(v1Id) } },
  );
  const v1Math = v1History.body.entries.find(e => e.subjectCode === "MATH101");
  assert.equal(v1Math.teacherName, "ครูสมชาย");
  assert.equal(v1Math.startTime, "08:00");
  assert.equal(v1Math.endTime, "09:00");
});

test("rollback draft conflicting with current weekly holiday or internship policy returns 422 and keeps active publication", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Publish v1 containing Monday (dayOfWeek=1) lessons for G101 and G102
  const d1 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: { changeSummary: "ฉบับ 1 มีคาบวันจันทร์" } }));
  const v1Id = d1.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null },
  }))).status, 200);

  // Configure Monday (bit 0 -> closedWeekdays = 1) as weekly holiday for G101 and move Monday lessons to Wednesday (dayOfWeek = 3)
  await root.classGroup.update({ where: { id: 101 }, data: { closedWeekdays: 1 } });
  await root.schedule.update({ where: { id: 101 }, data: { dayOfWeek: 3 } });
  await root.schedule.update({ where: { id: 102 }, data: { dayOfWeek: 3 } });

  // Publish v2 (valid under Monday holiday)
  const d2 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: { changeSummary: "ฉบับ 2 หยุดวันจันทร์" } }));
  assert.equal(d2.body.version.validationSummary.ready, true);
  const v2Id = d2.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v2Id, expectedPublishedVersionId: v1Id },
  }))).status, 200);

  // Roll back to v1 (has Monday lessons!) -> creates draft v3 marked NOT ready with GROUP_CALENDAR_CONFLICT
  const rbMonday = await routes.rollback.POST(makeReq({
    method: "POST", userToken: tokens.editor, workspaceHeader: 2,
    body: { sourceVersionId: v1Id, changeSummary: "ลองย้อนกลับไปฉบับ 1" },
  }));
  assert.equal(rbMonday.status, 201);
  assert.equal(rbMonday.body.version.restoredFromVersionId, v1Id);
  assert.equal(rbMonday.body.version.validationSummary.ready, false);
  assert.ok(rbMonday.body.version.validationSummary.blockers.includes("VALIDATION_ERRORS"));
  assert.ok(rbMonday.body.validation.issues.some(i => i.code === "GROUP_CALENDAR_CONFLICT" && i.groupId === 101));

  // Publishing rollback draft v3 MUST fail with 422 and keep v2 active
  const pubMonday = await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: rbMonday.body.version.id, expectedPublishedVersionId: v2Id },
  }));
  assert.equal(pubMonday.status, 422);
  assert.equal(pubMonday.body.code, "VALIDATION_FAILED");
  assert.ok(pubMonday.body.blockers.includes("VALIDATION_ERRORS"));
  assert.ok(pubMonday.body.issues.some(i => i.code === "GROUP_CALENDAR_CONFLICT" && i.groupId === 101));

  // Teacher 1 MUST still see v2 (Wednesday lesson, NOT Monday)
  const teacherAfterRejected = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacherAfterRejected.status, 200);
  assert.equal(teacherAfterRejected.body.version.id, v2Id);
  assert.equal(teacherAfterRejected.body.schedules[0].dayOfWeek, 3);

  // Also test policy change AFTER rollback draft was created: clear Monday holiday, create valid rollback draft v4,
  // then set G101 to full-term internship (BLOCK) -> publish MUST re-validate inside transaction and return 422!
  await root.classGroup.update({ where: { id: 101 }, data: { closedWeekdays: 0 } });
  const rbBeforePolicy = await routes.rollback.POST(makeReq({
    method: "POST", userToken: tokens.editor, workspaceHeader: 2,
    body: { sourceVersionId: v1Id },
  }));
  assert.equal(rbBeforePolicy.status, 201);
  assert.equal(rbBeforePolicy.body.version.validationSummary.ready, true);

  await root.classGroup.update({ where: { id: 101 }, data: { internshipMode: "BLOCK" } });
  const pubInternship = await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: rbBeforePolicy.body.version.id, expectedPublishedVersionId: v2Id },
  }));
  assert.equal(pubInternship.status, 422);
  assert.equal(pubInternship.body.code, "VALIDATION_FAILED");
  assert.ok(pubInternship.body.issues.some(i => i.code === "GROUP_CALENDAR_CONFLICT" && i.groupId === 101));
  assert.equal((await root.workspacePublication.findUnique({ where: { workspaceId: 2 } })).versionId, v2Id);
});

test("rollback draft with missing periods or deleted master-data references returns 422 with actionable details", async t => {
  const { root, routes, tokens } = await setupHarness(t);

  // Publish v1
  const d1 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  const v1Id = d1.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v1Id, expectedPublishedVersionId: null },
  }))).status, 200);

  // 1. Missing periods: increase MATH101 periodsPerWeek from 1 -> 2, roll back to v1 -> publish returns 422 MISSING_PERIODS
  await root.subject.update({ where: { id: 101 }, data: { periodsPerWeek: 2 } });
  const rbMissingPeriods = await routes.rollback.POST(makeReq({
    method: "POST", userToken: tokens.editor, workspaceHeader: 2,
    body: { sourceVersionId: v1Id },
  }));
  assert.equal(rbMissingPeriods.status, 201);
  assert.equal(rbMissingPeriods.body.version.validationSummary.ready, false);
  assert.ok(rbMissingPeriods.body.version.validationSummary.blockers.includes("MISSING_PERIODS"));

  const pubMissingPeriods = await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: rbMissingPeriods.body.version.id, expectedPublishedVersionId: v1Id },
  }));
  assert.equal(pubMissingPeriods.status, 422);
  assert.equal(pubMissingPeriods.body.code, "VALIDATION_FAILED");
  assert.ok(pubMissingPeriods.body.blockers.includes("MISSING_PERIODS"));
  assert.ok(pubMissingPeriods.body.missingPeriods >= 2);
  assert.ok(pubMissingPeriods.body.issues.some(i => i.code === "MISSING_PERIODS" && i.subjectId === 101));

  // Restore periodsPerWeek = 1
  await root.subject.update({ where: { id: 101 }, data: { periodsPerWeek: 1 } });

  // 2. Deleted master-data references: delete teacher 102, room 102, subject 102, period 102, and classGroup 102
  await root.schedule.deleteMany({ where: { workspaceId: 2 } });
  await root.teacher.delete({ where: { id: 102 } });
  await root.room.delete({ where: { id: 102 } });
  await root.subject.delete({ where: { id: 102 } });
  await root.period.delete({ where: { id: 102 } });
  await root.classGroup.delete({ where: { id: 102 } });

  const rbMissingRefs = await routes.rollback.POST(makeReq({
    method: "POST", userToken: tokens.editor, workspaceHeader: 2,
    body: { sourceVersionId: v1Id },
  }));
  assert.equal(rbMissingRefs.status, 201);
  assert.equal(rbMissingRefs.body.version.validationSummary.ready, false);
  assert.ok(rbMissingRefs.body.reconciliationWarnings.some(w => w.includes("ครูสมหญิง")));
  assert.ok(rbMissingRefs.body.reconciliationWarnings.some(w => w.includes("ห้อง 102")));
  assert.ok(rbMissingRefs.body.reconciliationWarnings.some(w => w.includes("ภาษาอังกฤษ")));
  assert.ok(rbMissingRefs.body.reconciliationWarnings.some(w => w.includes("ปวช.1/2")));

  const pubMissingRefs = await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: rbMissingRefs.body.version.id, expectedPublishedVersionId: v1Id },
  }));
  assert.equal(pubMissingRefs.status, 422);
  assert.equal(pubMissingRefs.body.code, "VALIDATION_FAILED");
  assert.ok(pubMissingRefs.body.blockers.includes("VALIDATION_ERRORS"));
  assert.ok(pubMissingRefs.body.blockers.includes("MISSING_REFERENCES"));
  const missingTypes = new Set(pubMissingRefs.body.missingReferences.map(r => r.referenceType));
  assert.deepEqual([...missingTypes].sort(), ["classGroup", "period", "room", "subject", "teacher"]);
  assert.ok(pubMissingRefs.body.issues.some(i => i.code === "MISSING_REFERENCE" && i.referenceType === "teacher" && i.referenceId === 102));

  // Active publication and v1 history remain untouched
  assert.equal((await root.workspacePublication.findUnique({ where: { workspaceId: 2 } })).versionId, v1Id);
  const v1History = await routes.versionDetail.GET(
    makeReq({ userToken: tokens.owner, workspaceHeader: 2 }),
    { params: { id: String(v1Id) } },
  );
  assert.equal(v1History.status, 200);
  assert.equal(v1History.body.entries.length, 3);
});

test("validation blockers (422), stale draft/page (409), concurrent publish ([200, 409]), and transaction rollback on failure", async t => {
  const { root, dbPath, routes, tokens } = await setupHarness(t);

  // 1. Validation blocker: delete schedule 103 so G102 is missing ENG101
  await root.schedule.delete({ where: { id: 103 } });
  const incompleteDraft = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  assert.equal(incompleteDraft.status, 201);
  assert.equal(incompleteDraft.body.version.validationSummary.ready, false);
  assert.ok(incompleteDraft.body.version.validationSummary.blockers.includes("MISSING_PERIODS"));

  const blockedPub = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: incompleteDraft.body.version.id, expectedPublishedVersionId: null },
  }));
  assert.equal(blockedPub.status, 422);
  assert.equal(blockedPub.body.code, "VALIDATION_FAILED");
  assert.ok(blockedPub.body.blockers.includes("MISSING_PERIODS"));
  assert.equal(await root.workspacePublication.findUnique({ where: { workspaceId: 2 } }), null);

  // Restore schedule 103
  await root.schedule.create({
    data: {
      id: 103, workspaceId: 2, classGroupId: 102, subjectId: 102, teacherId: 102, roomId: 101, dayOfWeek: 2, periodId: 101,
    },
  });

  // 2. Stale draft: create valid draft, then mutate live schedule -> publish returns 409 STALE_DRAFT
  const staleDraft = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  assert.equal(staleDraft.status, 201);
  await root.schedule.update({ where: { id: 103 }, data: { dayOfWeek: 3 } });

  const staleDraftRes = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: staleDraft.body.version.id, expectedPublishedVersionId: null },
  }));
  assert.equal(staleDraftRes.status, 409);
  assert.equal(staleDraftRes.body.code, "STALE_DRAFT");

  // 3. Concurrent publish: create fresh valid draft and fire two publish requests simultaneously
  const validDraft = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  assert.equal(validDraft.status, 201);
  const validId = validDraft.body.version.id;

  const [rA, rB] = await Promise.all([
    routes.publish.POST(makeReq({
      method: "POST", userToken: tokens.owner, workspaceHeader: 2,
      body: { versionId: validId, expectedPublishedVersionId: null },
    })),
    routes.publish.POST(makeReq({
      method: "POST", userToken: tokens.owner, workspaceHeader: 2,
      body: { versionId: validId, expectedPublishedVersionId: null },
    })),
  ]);
  assert.deepEqual([rA.status, rB.status].sort((a, b) => a - b), [200, 409]);

  const pubAuditCount = await root.auditEvent.count({
    where: { workspaceId: 2, action: "VERSION_PUBLISHED", targetVersionId: validId },
  });
  assert.equal(pubAuditCount, 1);

  // 4. Stale page (wrong expectedPublishedVersionId) returns 409 STALE_PUBLICATION
  const nextDraft = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  const nextId = nextDraft.body.version.id;
  const stalePageRes = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: nextId, expectedPublishedVersionId: null },
  }));
  assert.equal(stalePageRes.status, 409);
  assert.equal(stalePageRes.body.code, "STALE_PUBLICATION");
  assert.equal(stalePageRes.body.currentPublishedVersionId, validId);

  // 5. Transaction rollback on DB failure during AuditEvent insert: pointer & publishedAt must stay intact
  const triggerDb = new DatabaseSync(dbPath);
  try {
    triggerDb.exec(`
      CREATE TRIGGER fail_publish_audit
      BEFORE INSERT ON AuditEvent
      WHEN NEW.action = 'VERSION_PUBLISHED'
      BEGIN
        SELECT RAISE(ABORT, 'simulated audit insert failure');
      END;
    `);
  } finally {
    triggerDb.close();
  }

  const failedTxRes = await routes.publish.POST(makeReq({
    method: "POST",
    userToken: tokens.owner,
    workspaceHeader: 2,
    body: { versionId: nextId, expectedPublishedVersionId: validId },
  }));
  assert.equal(failedTxRes.status, 500);

  const dropDb = new DatabaseSync(dbPath);
  try {
    dropDb.exec("DROP TRIGGER fail_publish_audit;");
  } finally {
    dropDb.close();
  }

  const activeAfterFail = await root.workspacePublication.findUnique({ where: { workspaceId: 2 } });
  assert.equal(activeAfterFail.versionId, validId);
  const nextVersionAfterFail = await root.scheduleVersion.findUnique({ where: { id: nextId } });
  assert.equal(nextVersionAfterFail.publishedAt, null);
});

test("permission matrix across Legacy Admin, Owner, Editor, Viewer, Teacher, and Outsider + legacy endpoints intact", async t => {
  const { routes, tokens } = await setupHarness(t);

  // Owner publishes workspace 2 so read endpoints have published data
  const d2 = await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.owner, workspaceHeader: 2, body: {} }));
  const v2Id = d2.body.version.id;
  assert.equal((await routes.publish.POST(makeReq({
    method: "POST", userToken: tokens.owner, workspaceHeader: 2,
    body: { versionId: v2Id, expectedPublishedVersionId: null },
  }))).status, 200);

  // Legacy Admin: allowed on workspace 1 (draft + publish + legacy /api/teacher-schedule), denied on workspace 2
  const legDraft = await routes.drafts.POST(makeReq({ method: "POST", adminToken: tokens.admin, workspaceHeader: 1, body: {} }));
  assert.equal(legDraft.status, 201);
  const legPub = await routes.publish.POST(makeReq({
    method: "POST", adminToken: tokens.admin, workspaceHeader: 1,
    body: { versionId: legDraft.body.version.id, expectedPublishedVersionId: null },
  }));
  assert.equal(legPub.status, 200);
  const legTeacherRes = await routes.legacyTeacherSchedule.GET(makeReq({
    adminToken: tokens.admin,
    workspaceHeader: 1,
    url: "https://timetable.example/api/teacher-schedule?teacherId=50",
  }));
  assert.equal(legTeacherRes.status, 200);
  assert.equal(legTeacherRes.body.total, 1);

  // Legacy Admin cannot select Google workspace 2, gets 409 on mismatched workspace header, 404 on workspace 2 version, and 403 on teacher self-service
  const legSelectWs2 = await routes.workspaces.POST(makeReq({
    method: "POST", adminToken: tokens.admin, url: "https://timetable.example/api/workspaces",
    body: { action: "select", id: 2 },
  }));
  assert.equal(legSelectWs2.status, 404);
  assert.equal((await routes.publications.GET(makeReq({ adminToken: tokens.admin, workspaceHeader: 2 }))).status, 409);
  assert.equal((await routes.versionDetail.GET(makeReq({ adminToken: tokens.admin, workspaceHeader: 1 }), { params: { id: String(v2Id) } })).status, 404);
  assert.equal((await routes.teacherPublished.GET(makeReq({ adminToken: tokens.admin, workspaceHeader: 1, url: "https://timetable.example/api/teacher/published-schedule" }))).status, 403);

  // Viewer: can read published-timetable, denied on drafts/history/publish/rollback/teacher self-service
  assert.equal((await routes.publishedTimetable.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }))).status, 200);
  assert.equal((await routes.publications.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.versionDetail.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2 }), { params: { id: String(v2Id) } })).status, 403);
  assert.equal((await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.viewer, workspaceHeader: 2, body: {} }))).status, 403);
  assert.equal((await routes.publish.POST(makeReq({ method: "POST", userToken: tokens.viewer, workspaceHeader: 2, body: { versionId: v2Id, expectedPublishedVersionId: v2Id } }))).status, 403);
  assert.equal((await routes.rollback.POST(makeReq({ method: "POST", userToken: tokens.viewer, workspaceHeader: 2, body: { sourceVersionId: v2Id } }))).status, 403);
  assert.equal((await routes.teacherPublished.GET(makeReq({ userToken: tokens.viewer, workspaceHeader: 2, url: "https://timetable.example/api/teacher/published-schedule" }))).status, 403);

  // Teacher (linked ONLY via TeacherAccount): sees workspace in /api/workspaces, selects it, reads ONLY own published lessons
  const teacherWsList = await routes.workspaces.GET(makeReq({ userToken: tokens.teacher1, url: "https://timetable.example/api/workspaces" }));
  assert.equal(teacherWsList.status, 200);
  assert.ok(teacherWsList.body.workspaces.some(w => w.id === 2 && w.role === "TEACHER"));

  const teacherSelect = await routes.workspaces.POST(makeReq({
    method: "POST",
    userToken: tokens.teacher1,
    url: "https://timetable.example/api/workspaces",
    body: { action: "select", id: 2 },
  }));
  assert.equal(teacherSelect.status, 200);

  const teacherOwn = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule",
  }));
  assert.equal(teacherOwn.status, 200);
  assert.equal(teacherOwn.body.teacherId, 101);
  assert.equal(teacherOwn.body.total, 1);

  const teacherOwnExplicit = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule?teacherId=101",
  }));
  assert.equal(teacherOwnExplicit.status, 200);

  // Foreign teacherId MUST return 403
  const teacherForeign = await routes.teacherPublished.GET(makeReq({
    userToken: tokens.teacher1,
    workspaceHeader: 2,
    url: "https://timetable.example/api/teacher/published-schedule?teacherId=102",
  }));
  assert.equal(teacherForeign.status, 403);

  // Teacher cannot access workspace-wide published timetable or draft/management routes
  assert.equal((await routes.publishedTimetable.GET(makeReq({ userToken: tokens.teacher1, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.publications.GET(makeReq({ userToken: tokens.teacher1, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.teacher1, workspaceHeader: 2, body: {} }))).status, 403);
  assert.equal((await routes.publish.POST(makeReq({ method: "POST", userToken: tokens.teacher1, workspaceHeader: 2, body: { versionId: v2Id, expectedPublishedVersionId: v2Id } }))).status, 403);
  assert.equal((await routes.rollback.POST(makeReq({ method: "POST", userToken: tokens.teacher1, workspaceHeader: 2, body: { sourceVersionId: v2Id } }))).status, 403);

  // Outsider denied everywhere (403)
  assert.equal((await routes.publishedTimetable.GET(makeReq({ userToken: tokens.outsider, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.teacherPublished.GET(makeReq({ userToken: tokens.outsider, workspaceHeader: 2, url: "https://timetable.example/api/teacher/published-schedule" }))).status, 403);
  assert.equal((await routes.publications.GET(makeReq({ userToken: tokens.outsider, workspaceHeader: 2 }))).status, 403);
  assert.equal((await routes.drafts.POST(makeReq({ method: "POST", userToken: tokens.outsider, workspaceHeader: 2, body: {} }))).status, 403);
});
