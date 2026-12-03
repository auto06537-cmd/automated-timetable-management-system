// ชุดทดสอบนี้ตรวจการทำงานของ lib/term-draft-isolation.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const ts = require("typescript");

const projectRoot = join(__dirname, "..");

// แปลง TypeScript module เป็น CommonJS สำหรับโหลดใน test.
function transpile(relPath, mocks) {
  const src = readFileSync(join(projectRoot, relPath), "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", js);
  fn(mod.exports, (name) => (name in mocks ? mocks[name] : require(name)), mod);
  return mod.exports;
}

test("2-term isolation: generating, locking, moving, and publishing in Term 2 leaves Term 1 draft, locks, and publication 100% unchanged", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "term-draft-iso-"));
  const dbPath = join(folder, "iso.db");
  new DatabaseSync(dbPath).close();
  const dbUrl = "file:" + dbPath.replaceAll("\\", "/");
  const npxBin = process.platform === "win32" ? "npx.cmd" : "npx";

  execFileSync(npxBin, ["prisma", "migrate", "deploy"], {
    cwd: projectRoot,
    env: { ...process.env, DATABASE_URL: dbUrl },
    encoding: "utf8",
    shell: process.platform === "win32",
  });

  const { PrismaClient } = require(join(projectRoot, "node_modules/@prisma/client"));
  const root = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  t.after(async () => {
    await root.$disconnect();
    rmSync(folder, { recursive: true, force: true });
  });

  const wp = transpile("lib/workspace-prisma.ts", { "./prisma": { prisma: root } });
  const schoolCal = transpile("lib/school-calendar.ts", {});
  const seedLib = transpile("lib/schedule-seed.ts", {});
  const groupReqs = transpile("lib/group-subject-requirements.ts", {});
  const roomRules = transpile("lib/room-rules.ts", {});
  const schedData = transpile("app/api/schedules/data.ts", {});
  const validation = transpile("app/api/validate/validation.ts", {
    "@/lib/group-subject-requirements": groupReqs,
    "@/lib/room-rules": roomRules,
    "@/lib/school-calendar": schoolCal,
    "../schedules/data": schedData,
  });
  const scheduler = transpile("lib/scheduler.ts", {
    "./school-calendar": schoolCal,
    "./schedule-seed": seedLib,
    "./workspace-prisma": wp,
    "./group-subject-requirements": groupReqs,
    "./room-rules": roomRules,
  });
  const publication = transpile("lib/publication.ts", {
    "@/app/api/validate/validation": validation,
    "./school-calendar": schoolCal,
  });
  const replan = transpile("lib/replan.ts", {
    "./school-calendar": schoolCal,
    "./publication": publication,
    "./room-rules": roomRules,
  });

  // Seed workspace, admin, rooms, periods, teachers, paired groups, and 2 distinct subjects
  const admin = await root.admin.create({ data: { username: "admin-iso", password: "x" } });
  const ws = await root.workspace.create({ data: { name: "WS Iso" } });
  const wsId = ws.id;
  const scopedDb = wp.workspacePrisma(wsId, root);
  const actor = { kind: "LEGACY_ADMIN", id: admin.id };

  const periods = [];
  for (let i = 1; i <= 5; i++) {
    periods.push(await scopedDb.period.create({
      data: { periodNo: i, startTime: `0${7 + i}:00`, endTime: `0${8 + i}:00`, isLunch: false },
    }));
  }
  const room1 = await scopedDb.room.create({ data: { name: "ห้อง 101", capacity: 40 } });
  const room2 = await scopedDb.room.create({ data: { name: "ห้อง 102", capacity: 40 } });
  const teacher1 = await scopedDb.teacher.create({ data: { code: "T1", name: "ครูเทอม 1", maxPeriodsPerDay: 5 } });
  const teacher2 = await scopedDb.teacher.create({ data: { code: "T2", name: "ครูเทอม 2", maxPeriodsPerDay: 5 } });
  const grp1 = await scopedDb.classGroup.create({ data: { name: "ปวช.1/1", year: 1, pairKey: "P1" } });
  const grp2 = await scopedDb.classGroup.create({ data: { name: "ปวช.1/2", year: 1, pairKey: "P1" } });

  const subjT1 = await scopedDb.subject.create({
    data: { code: "M101", name: "คณิตศาสตร์เทอม 1", periodsPerWeek: 2, isCommon: true, pairedMode: "SHARED_ROOM" },
  });
  const subjT2 = await scopedDb.subject.create({
    data: { code: "P201", name: "โปรแกรมเทอม 2", periodsPerWeek: 2, isCommon: false },
  });
  await scopedDb.teacherSubject.create({ data: { teacherId: teacher1.id, subjectId: subjT1.id } });
  await scopedDb.teacherSubject.create({ data: { teacherId: teacher2.id, subjectId: subjT2.id } });

  // Create Term 1 (active) & Term 2 (inactive) with DIFFERENT SubjectOfferings
  const term1 = await scopedDb.academicTerm.create({
    data: { academicYear: 2569, termNo: 1, label: "ภาคเรียนที่ 1/2569", isActive: true },
  });
  const term2 = await scopedDb.academicTerm.create({
    data: { academicYear: 2569, termNo: 2, label: "ภาคเรียนที่ 2/2569", isActive: false },
  });
  await scopedDb.subjectOffering.create({ data: { termId: term1.id, subjectId: subjT1.id, year: 1 } });
  await scopedDb.subjectOffering.create({ data: { termId: term2.id, subjectId: subjT2.id, year: 1 } });

  // ===== STEP A: Term 1 — lock, generate, publish =====
  await scopedDb.lockedSlot.create({
    data: { termId: term1.id, dayOfWeek: 1, periodId: periods[0].id, classGroupId: grp1.id, label: "กิจกรรมเทอม 1" },
  });
  const planT1 = await scheduler.generateSchedulePaired([[grp1.id, grp2.id]], scopedDb, 1001, term1.id);
  assert.equal(planT1.unplaced.length, 0, `Term 1 unplaced: ${JSON.stringify(planT1.unplaced)}`);
  await scheduler.saveAllSchedules(planT1, scopedDb, term1.id);

  const draftT1 = await publication.createDraftVersion(root, wsId, actor, { changeSummary: "ร่างเทอม 1", termId: term1.id });
  assert.equal(draftT1.validation.publicationReadiness.ready, true, `Term 1 not ready: ${JSON.stringify(draftT1.validation.issues)}`);
  const pubT1 = await publication.publishDraftVersion(root, wsId, actor, {
    versionId: draftT1.version.id,
    expectedPublishedVersionId: null,
    expectedContentHash: draftT1.version.contentHash,
  });
  assert.equal(pubT1.publishedVersionId, draftT1.version.id);

  // Snapshot ALL Term 1 state before touching Term 2
  const t1SchedulesBefore = await root.schedule.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: { id: "asc" } });
  const t1GroupsBefore = await root.scheduleGroup.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: [{ scheduleId: "asc" }, { classGroupId: "asc" }] });
  const t1LocksBefore = await root.lockedSlot.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: { id: "asc" } });
  const t1PubBefore = await root.termPublication.findUnique({ where: { workspaceId_termId: { workspaceId: wsId, termId: term1.id } } });
  const t1PubEntriesBefore = await root.scheduleVersionEntry.findMany({ where: { workspaceId: wsId, versionId: t1PubBefore.versionId }, orderBy: { id: "asc" } });

  assert.equal(t1SchedulesBefore.length, 2, "Term 1 should have 2 shared M101 lessons");
  assert.ok(t1SchedulesBefore.every(s => s.subjectId === subjT1.id), "Term 1 must only contain M101");
  assert.equal(t1GroupsBefore.length, 4, "2 shared lessons x 2 groups = 4 ScheduleGroup rows");
  assert.equal(t1PubEntriesBefore.length, 2);

  // ===== STEP B: Switch to Term 2 — lock (same slot!), generate, move lesson, publish =====
  await scopedDb.academicTerm.update({ where: { id: term1.id }, data: { isActive: false } });
  await scopedDb.academicTerm.update({ where: { id: term2.id }, data: { isActive: true } });

  // Lock the EXACT same (Mon, P1, grp1) slot in Term 2 with a different label, plus Tue P1!
  await scopedDb.lockedSlot.create({
    data: { termId: term2.id, dayOfWeek: 1, periodId: periods[0].id, classGroupId: grp1.id, label: "โฮมรูมเทอม 2" },
  });
  await scopedDb.lockedSlot.create({
    data: { termId: term2.id, dayOfWeek: 2, periodId: periods[0].id, classGroupId: grp2.id, label: "กิจกรรมเทอม 2" },
  });

  for (const g of [grp1, grp2]) {
    const planT2 = await scheduler.generateSchedule(g.id, scopedDb, 2002, term2.id);
    assert.equal(planT2.unplaced.length, 0, `Term 2 unplaced for ${g.name}: ${JSON.stringify(planT2.unplaced)}`);
    await scheduler.saveSchedule(g.id, planT2, scopedDb, term2.id);
  }

  const t2SchedulesBeforeMove = await root.schedule.findMany({ where: { workspaceId: wsId, termId: term2.id }, orderBy: { id: "asc" } });
  assert.equal(t2SchedulesBeforeMove.length, 4, "Term 2 should have 4 P201 lessons (2 per group)");
  assert.ok(t2SchedulesBeforeMove.every(s => s.subjectId === subjT2.id), "Term 2 must only contain P201");

  // Move a lesson in Term 2 via replan preview + confirm to an open slot (Fri, Period 5, room2)
  const targetMoveSched = t2SchedulesBeforeMove[0];
  const moveDay = targetMoveSched.dayOfWeek === 5 ? 4 : 5;
  const movePeriodId = periods[4].id;
  const moveRoomId = room2.id;
  const preview = await replan.previewScheduleMove(root, wsId, {
    scheduleId: targetMoveSched.id,
    targetDayOfWeek: moveDay,
    targetPeriodId: movePeriodId,
    targetRoomId: moveRoomId,
  });
  assert.equal(preview.canApplyDirect, true, `Term 2 move preview should be READY: ${JSON.stringify(preview.conflicts)}`);
  const confirm = await replan.confirmScheduleReplan(root, wsId, actor, {
    expectedStateHash: preview.stateHash,
    moves: [{ scheduleId: targetMoveSched.id, dayOfWeek: moveDay, periodId: movePeriodId, roomId: moveRoomId }],
    changeSummary: "ย้ายคาบเทอม 2",
  });
  assert.equal(confirm.ok, true);

  const movedRow = await root.schedule.findUnique({ where: { id: targetMoveSched.id } });
  assert.equal(movedRow.dayOfWeek, moveDay);
  assert.equal(movedRow.periodId, movePeriodId);
  assert.equal(movedRow.termId, term2.id);

  // Publish Term 2 (using the draft version just created by replan confirm!)
  const pubT2 = await publication.publishDraftVersion(root, wsId, actor, {
    versionId: confirm.version.id,
    expectedPublishedVersionId: null,
    expectedContentHash: confirm.version.contentHash,
  });
  assert.equal(pubT2.publishedVersionId, confirm.version.id);

  // ===== STEP C: Verify Term 1 draft, locks, and publication are 100% UNCHANGED =====
  const t1SchedulesAfter = await root.schedule.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: { id: "asc" } });
  const t1GroupsAfter = await root.scheduleGroup.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: [{ scheduleId: "asc" }, { classGroupId: "asc" }] });
  const t1LocksAfter = await root.lockedSlot.findMany({ where: { workspaceId: wsId, termId: term1.id }, orderBy: { id: "asc" } });
  const t1PubAfter = await root.termPublication.findUnique({ where: { workspaceId_termId: { workspaceId: wsId, termId: term1.id } } });
  const t1PubEntriesAfter = await root.scheduleVersionEntry.findMany({ where: { workspaceId: wsId, versionId: t1PubAfter.versionId }, orderBy: { id: "asc" } });
  const t2PubAfter = await root.termPublication.findUnique({ where: { workspaceId_termId: { workspaceId: wsId, termId: term2.id } } });

  assert.deepEqual(t1SchedulesAfter, t1SchedulesBefore, "Term 1 draft Schedule rows must be unchanged after Term 2 generate/lock/move/publish");
  assert.deepEqual(t1GroupsAfter, t1GroupsBefore, "Term 1 draft ScheduleGroup rows must be unchanged");
  assert.deepEqual(t1LocksAfter, t1LocksBefore, "Term 1 LockedSlot rows must be unchanged");
  assert.equal(t1PubAfter.versionId, t1PubBefore.versionId, "Term 1 TermPublication must still point to Term 1 version");
  assert.deepEqual(t1PubEntriesAfter, t1PubEntriesBefore, "Term 1 published entries must be unchanged");
  assert.notEqual(t1PubAfter.versionId, t2PubAfter.versionId, "Term 1 and Term 2 publications must be distinct");
  assert.equal((await publication.findTermPublication(root, wsId, term1.id)).versionId, t1PubBefore.versionId);
  assert.equal((await publication.findTermPublication(root, wsId, term2.id)).versionId, t2PubAfter.versionId);
});
