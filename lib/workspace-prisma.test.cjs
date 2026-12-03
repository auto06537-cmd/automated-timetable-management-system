// ชุดทดสอบนี้ตรวจการทำงานของ lib/workspace-prisma.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { PrismaClient } = require("@prisma/client");
const ts = require("typescript");

const migrations = [
  "0000_baseline", "0001_paired_schedule_groups", "0002_admin_session",
  "0003_workspace_foundation", "0004_class_group_subject_requirements", "0005_workspace_data_scope", "0006_subject_year_eligibility", "20261129_group_calendar_rules",
];
// เตรียม helper apply เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
function apply(db, name) {
  // เตรียม Prisma mock เพื่อตรวจว่า query ถูกจำกัดด้วย workspace.
  db.exec(readFileSync(join(__dirname, "../prisma/migrations", name, "migration.sql"), "utf8"));
}

test("migrates existing shared lessons and rejects references across workspaces", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrations.slice(0, 5).forEach(name => apply(db, name));
  db.exec(`
    INSERT INTO ClassGroup (id,name) VALUES (1,'A'),(2,'B');
    INSERT INTO Subject (id,code,name,periodsPerWeek) VALUES (1,'S','วิชาเดิม',1);
    INSERT INTO Room (id,name) VALUES (1,'ห้องเดิม');
    INSERT INTO Period (id,periodNo,startTime,endTime) VALUES (1,1,'08:00','09:00');
    INSERT INTO Teacher (id,code,name) VALUES (1,'T','ครูเดิม');
    INSERT INTO ClassGroupSubject VALUES (1,1,1);
    INSERT INTO Schedule (id,dayOfWeek,classGroupId,subjectId,roomId,periodId,teacherId) VALUES (1,1,1,1,1,1,1);
    INSERT INTO ScheduleGroup (scheduleId,classGroupId,dayOfWeek,periodId) VALUES (1,2,1,1);
  `);
  migrations.slice(5).forEach(name => apply(db, name));
  assert.equal(db.prepare("SELECT count(*) AS total FROM ScheduleGroup WHERE workspaceId=1").get().total, 2);
  assert.equal(db.prepare("SELECT workspaceId FROM ClassGroupSubject WHERE classGroupId=1").get().workspaceId, 1);
  db.exec(`
    INSERT INTO Workspace (id,name) VALUES (2,'ชุดสอง');
    INSERT INTO Subject (workspaceId,id,code,name,periodsPerWeek) VALUES (2,2,'S','วิชาชุดสอง',1);
    INSERT INTO ClassGroup (workspaceId,id,name) VALUES (2,3,'A');
    INSERT INTO Room (workspaceId,id,name) VALUES (2,2,'ห้องเดิม');
    INSERT INTO Period (workspaceId,id,periodNo,startTime,endTime) VALUES (2,2,1,'08:00','09:00');
    INSERT INTO Teacher (workspaceId,id,code,name) VALUES (2,2,'T','ครูชุดสอง');
  `);
  assert.throws(() => db.exec("INSERT INTO ClassGroupSubject (workspaceId,classGroupId,subjectId,periodsPerWeek) VALUES (1,2,2,1)"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO TeacherSubject (workspaceId,teacherId,subjectId) VALUES (2,2,1)"), /FOREIGN KEY/);
  assert.throws(() => db.exec("UPDATE Schedule SET teacherId=2 WHERE id=1"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO SubjectYear (workspaceId,subjectId,year) VALUES (1,2,1)"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO SubjectYear (workspaceId,subjectId,year) VALUES (2,2,4)"), /CHECK/);
  db.exec("INSERT INTO SubjectYear (workspaceId,subjectId,year) VALUES (2,2,2)");
  assert.throws(() => db.exec("INSERT INTO ScheduleGroup (workspaceId,scheduleId,classGroupId,dayOfWeek,periodId) VALUES (1,1,3,1,1)"), /FOREIGN KEY/);
  db.exec("INSERT INTO Schedule (workspaceId,dayOfWeek,classGroupId,subjectId,roomId,periodId,teacherId) VALUES (2,1,3,2,2,2,2)");
  assert.equal(db.prepare("SELECT count(*) AS total FROM ScheduleGroup WHERE workspaceId=2 AND classGroupId=3").get().total, 1);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("scoped Prisma reads and writes stay in the same workspace, including inside transactions", async t => {
  const folder = mkdtempSync(join(tmpdir(), "workspace-prisma-"));
  const path = join(folder, "fixture.db");
  const sqlite = new DatabaseSync(path);
  try {
    migrations.forEach(name => apply(sqlite, name));
    sqlite.exec("INSERT INTO Workspace (id,name) VALUES (2,'ชุดที่สอง')");
  } finally { sqlite.close(); }

  const root = new PrismaClient({ datasources: { db: { url: "file:" + path.replaceAll("\\", "/") } } });
  t.after(async () => {
    await root.$disconnect();
    for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
    rmdirSync(folder);
  });
  const source = readFileSync(join(__dirname, "workspace-prisma.ts"), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exported = {};
  new Function("exports", "require", output)(exported, name => {
    assert.equal(name, "./prisma");
    return { prisma: root };
  });
  const one = exported.workspacePrisma(1);
  const two = exported.workspacePrisma(2);
  const a = await one.subject.create({ data: { workspaceId: 2, code: "S", name: "วิชาชุดแรก", periodsPerWeek: 1 } });
  const b = await two.subject.create({ data: { code: "S", name: "วิชาชุดสอง", periodsPerWeek: 1 } });
  assert.equal(a.workspaceId, 1);
  assert.equal(b.workspaceId, 2);
  assert.deepEqual((await one.subject.findMany()).map(row => row.id), [a.id]);
  assert.equal(await one.subject.findUnique({ where: { id: b.id } }), null);
  assert.equal(await one.subject.count({ where: { workspaceId: 2 } }), 1);
  assert.equal((await one.subject.findMany({ where: { workspaceId: 2, id: b.id } })).length, 0);
  await one.$transaction(async tx => {
    assert.equal((await tx.subject.deleteMany({ where: { id: b.id } })).count, 0);
    assert.equal(await tx.subject.findUnique({ where: { id: b.id } }), null);
    const row = await tx.subject.upsert({
      where: { workspaceId_code: { workspaceId: 1, code: "S" } },
      create: { code: "S", name: "unexpected", periodsPerWeek: 1 },
      update: { name: "แก้ชุดแรก" },
    });
    assert.equal(row.id, a.id);
  });
  assert.equal((await two.subject.findUnique({ where: { id: b.id } })).name, "วิชาชุดสอง");
  await assert.rejects(one.$queryRawUnsafe("SELECT * FROM Subject"), /Outside workspace data scope/);
  await assert.rejects(one.workspace.findMany(), /Outside workspace data scope/);
});
