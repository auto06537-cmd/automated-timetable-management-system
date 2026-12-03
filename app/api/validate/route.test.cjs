// ชุดทดสอบนี้ตรวจพฤติกรรม สิทธิ์ และกรณีผิดพลาดของ API /validate ตาม test ด้านล่าง.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const requirements = require("../../../lib/group-subject-requirements.ts");

// โหลด source module หรือข้อมูลตั้งต้นที่ test ต้องใช้.
function load(file, bindings, exported) {
  const source = readFileSync(join(__dirname, file), "utf8")
    .replace(/^import .*$/gm, "").replace(/^export /gm, "");
  return runInNewContext(stripTypeScriptTypes(source) + "\n" + exported, bindings);
}

const helpers = load("../schedules/data.ts", {}, "({ positiveInt, scheduleInclude })");
const groups = [
  { id: 1, name: "1A", year: 1, pairKey: "A" },
  { id: 2, name: "1B", year: 1, pairKey: "A" },
  { id: 3, name: "2A", year: 2, pairKey: "A" },
  { id: 4, name: "2B", year: 2, pairKey: "A" },
];
const subject = { id: 1, name: "Common", isCommon: true, periodsPerWeek: 2 };

// เตรียม helper lesson เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
function lesson(group, periodId, linked = [], teacherId = 1) {
  return {
    classGroupId: group.id, classGroup: group, subjectId: subject.id,
    roomId: group.id, room: { name: group.name },
    periodId, period: { periodNo: periodId }, dayOfWeek: 1,
    teacherId, teacher: { name: "Teacher" },
    groups: linked.map(classGroup => ({ classGroupId: classGroup.id, classGroup })),
  };
}

// สร้างข้อมูลตั้งต้นสำหรับ test case.
function fixture(schedules, classGroups = groups, subjects = [subject]) {
  let scheduleReads = 0;
  const bindings = {
    URL, ...helpers, ...requirements, ...require("../../../lib/room-rules.ts"), ...require("../../../lib/school-calendar.ts"), ...require("../../../lib/term-scope.ts"),
    denyUnlessAdmin: async () => null,
    NextResponse: { json: (body, init) => ({ ...body, status: init?.status ?? 200 }) },
    prisma: {
      schedule: { findMany: async ({ where, include }) => {
        scheduleReads++;
        assert.ok(where === undefined || (Object.keys(where).length === 1 && where.termId === null));
        assert.equal(include.teacher, true);
        return schedules;
      } },
      subject: { findMany: async () => subjects },
      classGroup: { findMany: async () => classGroups },
      period: { findMany: async () => [] },
      lockedSlot: { findMany: async () => [] },
    },
  };
  bindings.authorizeWorkspaceAccess = async () => ({ ok: true, prisma: bindings.prisma, workspaceId: 1 });
  bindings.validateTimetable = load("validation.ts", bindings, "validateTimetable");
  const get = load("route.ts", bindings, "GET");
  return {
    get: query => get({ url: `https://timetable.example/api/validate${query}` }),
    reads: () => scheduleReads,
  };
}

test("shared lessons count for both groups and do not raise a false pairing warning", async () => {
  const result = await fixture([lesson(groups[0], 1, [groups[0], groups[1]])]).get("?classGroupId=2");
  assert.equal(result.errors, 0);
  assert.equal(result.warnings, 1);
  assert.match(result.issues[0].message, /1B.*1\/2/);
});

test("a selected group sees teacher conflicts with other groups in its timetable slots", async () => {
  const shared = lesson(groups[0], 1, [groups[1]]);
  const conflicting = lesson(groups[2], 1);
  const result = await fixture([shared, conflicting]).get("?classGroupId=2");
  assert.equal(result.valid, false);
  assert.equal(result.errors, 1);
  assert.match(result.issues[0].detail, /1A, 1B, 2A/);
  assert.equal((await fixture([shared, conflicting]).get("?classGroupId=4")).errors, 0);
});

test("identical pairing keys in different years are checked separately", async () => {
  const result = await fixture([
    lesson(groups[0], 1, [groups[1]]), lesson(groups[2], 2), lesson(groups[3], 3),
  ]).get("");
  const pairingIssues = result.issues.filter(issue => issue.detail === "2A vs 2B");
  assert.equal(pairingIssues.length, 1);
});

test("malformed IDs are rejected before any schedule query", async () => {
  const f = fixture([]);
  for (const id of ["", "0", "1e2", "2147483648"]) {
    assert.equal((await f.get(`?classGroupId=${id}`)).status, 400);
  }
  assert.equal(f.reads(), 0);
  assert.equal((await f.get("?classGroupId=99")).status, 404);
});

test("reports zero scheduled periods as incomplete with an exact missing count", async () => {
  const result = await fixture([]).get("?classGroupId=1");
  assert.equal(result.valid, true);
  assert.equal(result.complete, false);
  assert.equal(result.missingPeriods, 2);
  const issue = result.issues[0];
  assert.equal(issue.code, "MISSING_PERIODS");
  assert.equal(issue.groupId, 1);
  assert.equal(issue.subjectId, 1);
  assert.equal(issue.scheduledPeriods, 0);
  assert.equal(issue.requiredPeriods, 2);
  assert.match(issue.detail, /ยังไม่มีคาบ.*ขาด 2 คาบ/);
});

test("a distinct lesson overlapping a shared member is a group conflict and does not inflate the count", async () => {
  const shared = lesson(groups[0], 1, [groups[0], groups[1]], 1);
  const duplicate = lesson(groups[1], 1, [], 2);
  const result = await fixture([shared, duplicate]).get("?classGroupId=2");
  assert.equal(result.valid, false);
  assert.equal(result.missingPeriods, 1);
  assert.equal(result.errors, 1);
  assert.equal(result.issues.find(issue => issue.code === "GROUP_CONFLICT").groupId, 2);
  assert.equal(result.issues.find(issue => issue.code === "MISSING_PERIODS").scheduledPeriods, 1);
});

test("two distinct shared slots satisfy both groups without counting membership twice", async () => {
  const result = await fixture([
    lesson(groups[0], 1, [groups[0], groups[1]]),
    lesson(groups[0], 2, [groups[0], groups[1]]),
  ]).get("?classGroupId=2");
  assert.equal(result.valid, true);
  assert.equal(result.complete, true);
  assert.equal(result.missingPeriods, 0);
});

test("uses the configured weekly requirement and reports paired mismatches", async () => {
  const configured = groups.map(group => ({ ...group, subjectRequirements: [
    { subjectId: 1, periodsPerWeek: group.id === 1 ? 1 : 3 },
  ] }));
  const result = await fixture([lesson(groups[0], 1, [groups[1]])], configured).get("?classGroupId=2");
  assert.equal(result.issues.find(item => item.code === "MISSING_PERIODS").missingPeriods, 2);
  assert.equal(result.issues.find(item => item.code === "PAIRED_REQUIREMENT_MISMATCH").type, "error");
  assert.equal(result.valid, false);
});

test("does not require year-restricted subjects for legacy groups, but flags old out-of-year slots", async () => {
  const restricted = { ...subject, eligibleYears: [{ year: 2 }] };
  const empty = await fixture([], groups, [restricted]).get("?classGroupId=1");
  assert.equal(empty.complete, true);
  const old = await fixture([lesson(groups[0], 1, [groups[1]])], groups, [restricted]).get("?classGroupId=1");
  assert.equal(old.valid, false);
  assert.equal(old.issues[0].code, "SUBJECT_YEAR_MISMATCH");
  assert.equal(old.missingPeriods, 0);
});

test("reports stored lessons on a weekly closure rather than rewriting them", async () => {
  const configured = groups.map(group => group.id === 1 ? { ...group, closedWeekdays: 1 } : group);
  const result = await fixture([lesson(groups[0], 1)], configured).get("?classGroupId=1");
  assert.equal(result.issues.find(item => item.code === "GROUP_CALENDAR_CONFLICT").type, "error");
});

test("publication readiness uses the whole workspace and distinguishes empty and incomplete timetables", async () => {
  const first = lesson(groups[0], 1, [groups[1]]);
  const second = lesson(groups[0], 2, [groups[1]]);
  const classGroups = groups.slice(0, 2);
  const empty = await fixture([], classGroups, []).get("");
  assert.equal(empty.complete, true);
  assert.equal(empty.publicationReadiness.ready, false);
  assert.deepEqual(Array.from(empty.publicationReadiness.blockers), ["EMPTY_TIMETABLE"]);

  const incomplete = await fixture([first], classGroups).get("");
  assert.equal(incomplete.publicationReadiness.ready, false);
  assert.deepEqual(Array.from(incomplete.publicationReadiness.blockers), ["MISSING_PERIODS"]);

  const completed = fixture([first, second], classGroups);
  const workspace = await completed.get("");
  assert.equal(workspace.publicationReadiness.ready, true);
  assert.equal(workspace.publicationReadiness.blockers.length, 0);
  assert.equal("publicationReadiness" in await completed.get("?classGroupId=1"), false);
});

test("publication readiness blocks conflicting timetables even when required periods are complete", async () => {
  const first = lesson(groups[0], 1, [groups[1]]);
  const second = lesson(groups[0], 2, [groups[1]]);
  const conflicting = lesson(groups[1], 1);
  const result = await fixture([first, second, conflicting], groups.slice(0, 2)).get("");
  assert.equal(result.complete, true);
  assert.equal(result.publicationReadiness.ready, false);
  assert.deepEqual(Array.from(result.publicationReadiness.blockers), ["VALIDATION_ERRORS"]);
});
