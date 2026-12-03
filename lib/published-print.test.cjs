// ชุดทดสอบนี้ตรวจการทำงานของ lib/published-print.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const projectRoot = resolve(__dirname, "..");

// แปลง TypeScript module เป็น CommonJS สำหรับโหลดใน test.
function transpile(relPath) {
  // เตรียมตารางจำลองเพื่อทดสอบเนื้อหาและรูปแบบหน้าพิมพ์.
  const source = readFileSync(join(projectRoot, relPath), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported = {};
  new Function("exports", "require", output)(exported, require);
  return exported;
}

const printLib = transpile("lib/published-print.ts");

test("extractSnapshotGroups and filterSnapshotEntries preserve snapshot names and shared lessons", () => {
  const entries = [
    {
      id: 1, dayOfWeek: 1, periodNo: 1, startTime: "08:00", endTime: "09:00",
      subjectCode: "MATH101", subjectName: "คณิตศาสตร์พื้นฐานช่างอุตสาหกรรม", roomName: "ห้อง 101",
      teacherName: "อาจารย์สมชาย วัฒนากูลประเสริฐ",
      groups: [
        { groupOrder: 0, classGroupId: 101, classGroupName: "ปวช.1/1 ช่างไฟฟ้ากำลัง" },
        { groupOrder: 1, classGroupId: 102, classGroupName: "ปวช.1/2 ช่างอิเล็กทรอนิกส์" },
      ],
    },
    {
      id: 2, dayOfWeek: 2, periodNo: 2, startTime: "09:00", endTime: "10:00",
      subjectCode: "ENG101", subjectName: "ภาษาอังกฤษเพื่อการสื่อสาร", roomName: "ห้อง 102",
      teacherName: "อาจารย์สมหญิง",
      groups: [{ groupOrder: 0, classGroupId: 102, classGroupName: "ปวช.1/2 ช่างอิเล็กทรอนิกส์" }],
    },
  ];

  const groups = printLib.extractSnapshotGroups(entries);
  assert.equal(groups.length, 2);
  assert.equal(printLib.filterSnapshotEntries(entries, "id:101").length, 1);
  assert.equal(printLib.filterSnapshotEntries(entries, "id:102").length, 2);
  assert.match(printLib.formatEntryGroupsLabel(entries[0]), /เรียนร่วม 2 กลุ่ม/);
  assert.equal(printLib.formatEntryGroupsLabel(entries[1]), "ปวช.1/2 ช่างอิเล็กทรอนิกส์");
});

test("evaluatePrintVersionStatus distinguishes current, version changed, and unpublished states", () => {
  const same = printLib.evaluatePrintVersionStatus(1, { published: true, version: { versionNo: 1 } });
  assert.equal(same.state, "CURRENT");
  assert.match(same.message, /ฉบับที่ 1/);

  const changed = printLib.evaluatePrintVersionStatus(1, { published: true, version: { versionNo: 2 } });
  assert.equal(changed.state, "VERSION_CHANGED");
  assert.equal(changed.loadedVersionNo, 1);
  assert.equal(changed.latestVersionNo, 2);
  assert.match(changed.message, /ฉบับที่ 1.*ฉบับที่ 2/);

  const unpub = printLib.evaluatePrintVersionStatus(1, { published: false, version: null });
  assert.equal(unpub.state, "UNPUBLISHED");
  assert.match(unpub.message, /ฉบับที่ 1/);
});
