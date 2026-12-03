// ชุดทดสอบนี้ตรวจการทำงานของ lib/scheduler.save.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const requirements = require("./group-subject-requirements.ts");
const roomRules = require("./room-rules.ts");
const { generationRandom } = require("./schedule-seed.ts");
const calendar = require("./school-calendar.ts");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "scheduler.ts"), "utf8")
  .replace(/^import .*$/gm, "")
  .replaceAll("export async function", "async function");
const scheduler = stripTypeScriptTypes(source) +
  "\n;({ generateSchedule, generateSchedulePaired, saveSchedule, saveAllSchedules })";

// สร้างข้อมูลตั้งต้นสำหรับ test case.
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const name of ["0000_baseline", "0001_paired_schedule_groups", "0004_class_group_subject_requirements", "20261129_group_calendar_rules"]) {
    db.exec(readFileSync(join(__dirname, "../prisma/migrations", name, "migration.sql"), "utf8"));
  }
  db.exec(`
    INSERT INTO Subject (id, code, name, periodsPerWeek, isCommon, pairedMode)
      VALUES (1, 'S', 'Common', 1, 1, 'SHARED_ROOM'), (2, 'N', 'Ordinary', 1, 0, NULL);
    INSERT INTO ClassGroup (id, name) VALUES (1, 'A'), (2, 'B'), (3, 'C');
    INSERT INTO Room (id, name) VALUES (1, 'R1'), (2, 'R2'), (3, 'R3');
    INSERT INTO Teacher (id, code, name, maxPeriodsPerDay)
      VALUES (1, 'T1', 'One', 1), (2, 'T2', 'Two', 2);
    INSERT INTO TeacherSubject (teacherId, subjectId) VALUES (1, 1), (2, 1);
    INSERT INTO Period (id, periodNo, startTime, endTime) VALUES
      (1, 1, '08:00', '09:00'), (2, 2, '09:00', '10:00');
  `);
  // คืนรายการทั้งหมดจากฐานข้อมูลจำลอง.
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  // คืนชุดข้อมูลที่ test เลือกเพื่อจำลอง query.
  const selected = (table, key, ids) => all(
    `SELECT * FROM "${table}" WHERE "${key}" IN (${ids.map(() => "?").join(",")})`, ...ids);
  const years = [];
  const writes = [];
  // เพิ่ม fixture row ลงฐานข้อมูลทดสอบ.
  const insert = ({ classGroupId, subjectId, roomId, periodId, dayOfWeek, isLocked, teacherId }) =>
    db.prepare(`INSERT INTO Schedule (classGroupId, subjectId, roomId, periodId, dayOfWeek, isLocked, teacherId)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(classGroupId, subjectId, roomId, periodId, dayOfWeek, Number(isLocked ?? false), teacherId ?? null);
  const prisma = {
    classGroup: { findMany: async () => all("SELECT * FROM ClassGroup").map(row => ({ ...row, subjectRequirements: all("SELECT * FROM ClassGroupSubject WHERE classGroupId = ?", row.id) })) },
    subject: { findMany: async () => all("SELECT * FROM Subject").map(row => ({
      ...row, teacherSubjects: all("SELECT * FROM TeacherSubject WHERE subjectId = ?", row.id),
      eligibleYears: row.id === 1 ? years : [],
    })) },
    room: { findMany: async () => all("SELECT * FROM Room") },
    period: { findMany: async () => all("SELECT * FROM Period ORDER BY periodNo") },
    teacher: { findMany: async () => all("SELECT * FROM Teacher").map(row => ({
      ...row, teacherBusy: all("SELECT * FROM TeacherBusy WHERE teacherId = ?", row.id),
    })) },
    lockedSlot: { findMany: async ({ where }) => selected("LockedSlot", "classGroupId", where.classGroupId.in) },
    schedule: {
      findMany: async () => all("SELECT * FROM Schedule").map(row => ({
        ...row, groups: all("SELECT * FROM ScheduleGroup WHERE scheduleId = ?", row.id),
      })),
      // ลบ record ที่ตรงเงื่อนไขจาก store จำลอง.
      async deleteMany({ where }) {
        writes.push("delete");
        const ids = where.id.in;
        db.prepare(`DELETE FROM Schedule WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
      },
      // เพิ่ม record ใน store จำลองตามข้อมูลจาก route.
      async create({ data }) {
        writes.push("schedule");
        return { id: insert(data).lastInsertRowid };
      },
      // เพิ่มหลาย record ลง store จำลองในครั้งเดียว.
      async createMany({ data }) {
        writes.push("batch");
        data.forEach(insert);
      },
    },
    scheduleGroup: {
      // เพิ่ม record ใน store จำลองตามข้อมูลจาก route.
      async create({ data }) {
        writes.push("membership");
        db.prepare("INSERT INTO ScheduleGroup VALUES (?, ?, ?, ?)").run(
          data.scheduleId, data.classGroupId, data.dayOfWeek, data.periodId);
      },
    },
    // รัน callback ด้วย transaction client จำลองของ test.
    async $transaction(callback) {
      db.exec("BEGIN");
      try {
        await callback(prisma);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const math = Object.create(Math);
  math.random = () => 0.99;
  return { ...runInNewContext(scheduler, { prisma, Math: math, generationRandom, ...calendar, ...requirements, ...roomRules }), db, all, writes, years };
}

test("shared mode stores one lesson and links both groups without double-counting teacher load", async (t) => {
  const { generateSchedulePaired, saveAllSchedules, all, db } = fixture(t);
  db.exec("UPDATE Subject SET periodsPerWeek=2 WHERE id=1; DELETE FROM TeacherSubject WHERE teacherId=2;");
  const plan = await generateSchedulePaired([[1, 2]]);
  assert.equal(plan.unplaced.length, 0);
  const shared = plan.get(1).filter(row => row.subjectId === 1);
  assert.equal(shared.length, 2);
  assert.notEqual(shared[0].dayOfWeek, shared[1].dayOfWeek);
  assert.equal(plan.get(2)[0], shared[0]);
  for (const rows of plan.values()) {
    assert.equal(new Set(rows.map(row => `${row.dayOfWeek}-${row.periodId}`)).size, rows.length);
  }
  await saveAllSchedules(plan);
  assert.equal(all("SELECT id FROM Schedule WHERE subjectId=1").length, 2);
  assert.equal(all("SELECT * FROM ScheduleGroup WHERE scheduleId IN (SELECT id FROM Schedule WHERE subjectId=1)").length, 4);
});

test("separate mode finds one slot with two available distinct teachers and rooms", async (t) => {
  const { generateSchedulePaired, saveAllSchedules, all, db } = fixture(t);
  db.exec(`
    UPDATE Subject SET pairedMode='SEPARATE_ROOMS' WHERE id=1;
    INSERT INTO TeacherBusy (teacherId, dayOfWeek, periodId) VALUES (2, 1, 1);
    INSERT INTO LockedSlot (classGroupId, dayOfWeek, periodId, label) VALUES (2, 1, 2, 'Locked');
  `);
  const plan = await generateSchedulePaired([[1, 2]]);
  await saveAllSchedules(plan);
  const rows = all("SELECT * FROM Schedule WHERE subjectId=1");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dayOfWeek, 2);
  assert.equal(rows[0].dayOfWeek, rows[1].dayOfWeek);
  assert.equal(rows[0].periodId, rows[1].periodId);
  assert.notEqual(rows[0].roomId, rows[1].roomId);
  assert.notEqual(rows[0].teacherId, rows[1].teacherId);
});

test("ordinary mode counts existing lessons for other groups and preserves their rows", async (t) => {
  const { generateSchedule, saveSchedule, db, all } = fixture(t);
  db.exec(`
    DELETE FROM TeacherSubject WHERE teacherId=2;
    INSERT INTO Schedule (id, classGroupId, subjectId, roomId, dayOfWeek, periodId, teacherId)
      VALUES (10, 3, 1, 1, 1, 2, 1), (11, 1, 2, 2, 1, 1, NULL);
  `);
  const rows = await generateSchedule(1);
  assert.equal(rows.unplaced.length, 0);
  assert.equal(rows.find(row => row.subjectId === 1).dayOfWeek, 2);
  assert.equal(rows.find(row => row.subjectId === 2).teacherId, undefined);
  await saveSchedule(1, rows);
  assert.equal(all("SELECT id FROM Schedule WHERE id=10").length, 1);
  assert.equal(all("SELECT id FROM Schedule WHERE id=11").length, 0);
});

test("reports unset format and insufficient teachers without replacing old schedules", async (t) => {
  const { generateSchedulePaired, saveAllSchedules, db, all, writes } = fixture(t);
  db.exec(`
    UPDATE Subject SET pairedMode=NULL WHERE id=1;
    INSERT INTO Schedule (classGroupId, subjectId, roomId, dayOfWeek, periodId)
      VALUES (1, 2, 1, 1, 1);
  `);
  const before = all("SELECT * FROM Schedule");
  let plan = await generateSchedulePaired([[1, 2]]);
  assert.match(plan.unplaced[0].reason, /เลือกรูปแบบ/);
  await assert.rejects(saveAllSchedules(plan), /ขาด 1 คาบ/);
  db.exec("UPDATE Subject SET pairedMode='SEPARATE_ROOMS' WHERE id=1; DELETE FROM TeacherSubject WHERE teacherId=2;");
  plan = await generateSchedulePaired([[1, 2]]);
  assert.match(plan.unplaced[0].reason, /ครูผู้สอนอย่างน้อย 2 คน/);
  await assert.rejects(saveAllSchedules(plan), /จัดตารางไม่ครบ/);
  assert.deepEqual(writes, []);
  assert.deepEqual(all("SELECT * FROM Schedule"), before);
});

test("transaction revalidates a stale plan and protects shared rows outside its scope", async (t) => {
  const { generateSchedule, saveSchedule, db, all, writes } = fixture(t);
  db.exec(`
    INSERT INTO Schedule (id, classGroupId, subjectId, roomId, dayOfWeek, periodId, teacherId)
      VALUES (10, 3, 1, 1, 1, 1, 1);
    INSERT INTO ScheduleGroup VALUES (10, 1, 1, 1);
  `);
  const rows = await generateSchedule(1);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].periodId, 1);
  const row = rows[0];
  db.prepare("INSERT INTO LockedSlot (classGroupId, dayOfWeek, periodId, label) VALUES (1, ?, ?, 'New lock')")
    .run(row.dayOfWeek, row.periodId);
  await assert.rejects(saveSchedule(1, rows), /Schedule conflict/);
  assert.deepEqual(writes, []);
  db.exec("DELETE FROM LockedSlot");
  await saveSchedule(1, rows);
  assert.equal(all("SELECT * FROM ScheduleGroup WHERE scheduleId=10").length, 2);
});

test("failed shared membership insert rolls back all writes", async (t) => {
  const { generateSchedulePaired, saveAllSchedules, db, all, writes } = fixture(t);
  db.exec(`
    INSERT INTO Schedule (classGroupId, subjectId, roomId, dayOfWeek, periodId)
      VALUES (1, 2, 1, 1, 1), (2, 2, 2, 1, 1);
    CREATE TRIGGER fail_link BEFORE INSERT ON ScheduleGroup
      WHEN NEW.classGroupId=2 BEGIN SELECT RAISE(ABORT, 'injected link failure'); END;
  `);
  const before = all("SELECT * FROM Schedule");
  const linked = all("SELECT * FROM ScheduleGroup");
  const plan = await generateSchedulePaired([[1, 2]]);
  await assert.rejects(saveAllSchedules(plan), /injected link failure/);
  assert.deepEqual(writes, ["delete", "schedule", "membership"]);
  assert.deepEqual(all("SELECT * FROM Schedule"), before);
  assert.deepEqual(all("SELECT * FROM ScheduleGroup"), linked);
});

test("changing a paired mode after generation invalidates the pending plan", async (t) => {
  const { generateSchedulePaired, saveAllSchedules, db, writes } = fixture(t);
  db.exec("UPDATE Subject SET pairedMode='SEPARATE_ROOMS' WHERE id=1");
  const plan = await generateSchedulePaired([[1, 2]]);
  db.exec("UPDATE Subject SET pairedMode='SHARED_ROOM' WHERE id=1");
  await assert.rejects(saveAllSchedules(plan), /Schedule conflict/);
  assert.deepEqual(writes, []);
});

test("a long gap is allowed when the only eligible slot respects all hard rules", async (t) => {
  const { generateSchedule, saveSchedule, db, all } = fixture(t);
  db.exec(`
    DELETE FROM Subject WHERE id=2;
    DELETE FROM TeacherSubject WHERE teacherId=2;
    INSERT INTO Period (id, periodNo, startTime, endTime) VALUES
      (3, 3, '10:00', '11:00'), (4, 4, '11:00', '12:00'), (5, 5, '12:00', '13:00');
    INSERT INTO LockedSlot (classGroupId, dayOfWeek, periodId, label) VALUES (1, 1, 1, 'กิจกรรม');
    WITH days(day) AS (VALUES (1), (2), (3), (4), (5))
    INSERT INTO TeacherBusy (teacherId, dayOfWeek, periodId)
      SELECT 1, day, id FROM days CROSS JOIN Period WHERE day <> 1 OR id <> 5;
  `);
  const plan = await generateSchedule(1);
  assert.equal(plan.unplaced.length, 0);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].dayOfWeek, 1);
  assert.equal(plan[0].periodId, 5);
  await saveSchedule(1, plan);
  assert.equal(all("SELECT * FROM LockedSlot").length, 1);
  assert.equal(all("SELECT * FROM Schedule")[0].periodId, 5);
});

test("each group can request a different count and skip subjects outside its list", async t => {
  const { db, generateSchedule, saveSchedule, all } = fixture(t);
  db.exec("INSERT INTO ClassGroupSubject VALUES (1,2,2), (2,2,1)");
  const first = await generateSchedule(1);
  assert.equal(first.unplaced.length, 0);
  assert.deepEqual(Array.from(first, item => item.subjectId), [2, 2]);
  await saveSchedule(1, first);
  const second = await generateSchedule(2);
  assert.deepEqual(Array.from(second, item => item.subjectId), [2]);
  assert.equal(all("SELECT * FROM Schedule WHERE classGroupId=1").length, 2);
  const legacy = await generateSchedule(3);
  assert.deepEqual(Array.from(legacy, item => item.subjectId).sort(), [1, 2]);
});

test("paired groups with different shared course requirements preserve the old timetable", async t => {
  const { db, generateSchedulePaired, saveAllSchedules, all, writes } = fixture(t);
  db.exec(`
    INSERT INTO ClassGroupSubject VALUES (1,1,2), (2,1,1);
    INSERT INTO Schedule (classGroupId,subjectId,roomId,dayOfWeek,periodId) VALUES (1,2,1,1,1);
  `);
  const before = all("SELECT * FROM Schedule");
  const plan = await generateSchedulePaired([[1,2]]);
  assert.deepEqual(Array.from(plan.unplaced, row => row.missingPeriods), [2, 1]);
  assert.ok(plan.unplaced.every(row => row.reason === requirements.pairedRequirementMismatch));
  await assert.rejects(saveAllSchedules(plan), /จัดตารางไม่ครบ/);
  assert.deepEqual(all("SELECT * FROM Schedule"), before);
  assert.deepEqual(writes, []);
});

test("a requirement edit invalidates a generated plan before any write", async t => {
  const { db, generateSchedule, saveSchedule, writes } = fixture(t);
  db.exec("INSERT INTO ClassGroupSubject VALUES (1,2,1)");
  const plan = await generateSchedule(1);
  db.exec("UPDATE ClassGroupSubject SET periodsPerWeek=2 WHERE classGroupId=1 AND subjectId=2");
  await assert.rejects(saveSchedule(1, plan), /Schedule requirements changed/);
  assert.deepEqual(writes, []);
});

test("legacy groups schedule only subjects eligible for their year", async t => {
  const { generateSchedule, db, years } = fixture(t);
  years.push({ year: 2 }, { year: 3 });
  db.exec("UPDATE ClassGroup SET year=2 WHERE id=2");
  const yearOne = await generateSchedule(1);
  const yearTwo = await generateSchedule(2);
  assert.deepEqual(Array.from(yearOne, row => row.subjectId), [2]);
  assert.deepEqual(Array.from(yearTwo, row => row.subjectId).sort(), [1, 2]);
  assert.equal(yearOne.unplaced.length, 0);
  assert.equal(yearTwo.unplaced.length, 0);
});

test("invalid configured years block generation and a rule edit invalidates an existing plan", async t => {
  const { generateSchedule, saveSchedule, db, years, writes } = fixture(t);
  db.exec("INSERT INTO ClassGroupSubject VALUES (1,1,1)");
  const plan = await generateSchedule(1);
  years.push({ year: 2 });
  const invalid = await generateSchedule(1);
  assert.equal(invalid.length, 0);
  assert.equal(invalid.unplaced[0].reason, requirements.subjectYearMismatch);
  await assert.rejects(saveSchedule(1, plan), /Schedule requirements changed/);
  assert.deepEqual(writes, []);
});

test("the same seed reproduces the same plan including shared slots and resource choices", async t => {
  const { generateSchedulePaired } = fixture(t);
  // เก็บค่าก่อนเปลี่ยนแปลงไว้เปรียบเทียบหลังเรียก handler.
  const snapshot = plan => JSON.stringify({ rows: [...plan.entries()], unplaced: plan.unplaced });
  const first = await generateSchedulePaired([[1, 2]], undefined, 12345);
  const second = await generateSchedulePaired([[1, 2]], undefined, 12345);
  assert.equal(first.unplaced.length, 0);
  assert.equal(snapshot(first), snapshot(second));
  const another = await generateSchedulePaired([[1, 2]], undefined, 54321);
  assert.notEqual(snapshot(first), snapshot(another));
});

test("weekly holidays cannot receive new lessons and a changed policy rejects an existing plan", async t => {
  const { db, generateSchedule, saveSchedule, writes } = fixture(t);
  db.exec("UPDATE ClassGroup SET closedWeekdays=1 WHERE id=1");
  const plan = await generateSchedule(1);
  assert.ok(plan.length > 0);
  assert.ok(plan.every(row => row.dayOfWeek !== 1));
  db.exec("UPDATE ClassGroup SET closedWeekdays=31 WHERE id=1");
  const blocked = await generateSchedule(1);
  assert.equal(blocked.length, 0);
  assert.ok(blocked.unplaced.every(row => row.reason === calendar.noClassroomDays));
  await assert.rejects(saveSchedule(1, plan), /Schedule requirements changed/);
  assert.deepEqual(writes, []);
});

test("internship is explicit and a full-term internship preserves stored lessons", async t => {
  const { db, generateSchedule, saveSchedule, all } = fixture(t);
  db.exec(`
    UPDATE Subject SET subjectType='INTERNSHIP' WHERE id=1;
    INSERT INTO ClassGroupSubject VALUES (1,1,1);
    INSERT INTO Schedule (classGroupId,subjectId,roomId,dayOfWeek,periodId) VALUES (1,2,1,1,1);
  `);
  const regular = await generateSchedule(2);
  assert.ok(regular.every(row => row.subjectId !== 1));
  const invalid = await generateSchedule(1);
  assert.equal(invalid.unplaced[0].reason, calendar.internshipNeedsPolicy);
  const before = all("SELECT * FROM Schedule");
  for (const mode of ["EXCLUDE", "BLOCK"]) {
    db.prepare("UPDATE ClassGroup SET internshipMode=? WHERE id=1").run(mode);
    const plan = await generateSchedule(1);
    assert.equal(plan.length, 0);
    assert.equal(plan.unplaced.length, 0);
    await saveSchedule(1, plan);
    assert.deepEqual(all("SELECT * FROM Schedule"), before);
  }
});
