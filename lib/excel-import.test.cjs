// ชุดทดสอบนี้ตรวจการทำงานของ lib/excel-import.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const test = require("node:test");
const xlsx = require("xlsx");
const { parseImportRows, isImportType } = require("./excel-import-contract.ts");
const { scheduleWorkbook } = require("./excel-schedule-export.ts");

test("checks required headers, duplicate keys and numeric fields using Excel row numbers", () => {
  // เตรียม source และข้อมูลจำลองเพื่อทดสอบสัญญาการนำเข้า Excel.
  assert.equal(isImportType("__proto__"), false);
  const duplicateHeader = parseImportRows("rooms", ["name", "name"], []);
  assert.deepEqual(duplicateHeader.issues.map(issue => issue.row), [1]);
  const missingHeader = parseImportRows("subjects", ["code"], []);
  assert.deepEqual(missingHeader.issues.map(issue => issue.column), ["name", "periodsPerWeek"]);
  const result = parseImportRows("rooms", ["name", "capacity"], [
    { row: 2, values: { name: "Lab", capacity: "0" } },
    { row: 4, values: { name: " Lab ", capacity: "40" } },
  ]);
  assert.deepEqual(result.issues.map(({ row, column }) => [row, column]), [[2, "capacity"], [4, "name"]]);
});

test("keeps leading zeroes and recognizes Thai subject values", () => {
  const result = parseImportRows("subjects", ["code", "name", "periodsPerWeek", "isCommon"], [
    { row: 2, values: { code: "0005", name: "ภาษาไทย", periodsPerWeek: "03", isCommon: "สามัญ" } },
  ]);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.rows[0].values, { code: "0005", name: "ภาษาไทย", periodsPerWeek: "3", isCommon: "true", eligibleYears: "" });
  assert.equal(parseImportRows("rooms", ["name"], Array(501).fill({})), null);
});

test("exports Thai labels, exact times and codes, and stores formula-like text as text", () => {
  const book = scheduleWorkbook("ปวช.1/1", [
    { dayOfWeek: 1, period: { id: 1, periodNo: 2 }, subject: { code: "0005", name: "=ตัวอย่าง" }, room: { name: "ห้อง 1" }, teacher: null },
  ], [{ id: 1, startTime: "08:00", endTime: "09:00" }]);
  const read = xlsx.read(xlsx.write(book, { type: "buffer", bookType: "xlsx" }), { type: "buffer" });
  const sheet = read.Sheets["ตารางเรียน"];
  assert.deepEqual(xlsx.utils.sheet_to_json(sheet, { header: 1 })[1],
    ["ปวช.1/1", "วันจันทร์", 2, "08:00", "09:00", "0005", "=ตัวอย่าง", "ห้อง 1", ""]);
  assert.equal(sheet.G2.t, "s");
  assert.equal(sheet.G2.f, undefined);
});

test("normalizes subject year lists and rejects invalid years in Excel", () => {
  const headers = ["code", "name", "periodsPerWeek", "eligibleYears"];
  const result = parseImportRows("subjects", headers, [
    { row: 2, values: { code: "A", name: "ไทย", periodsPerWeek: "1", eligibleYears: "3, 1, 3" } },
    { row: 4, values: { code: "B", name: "อังกฤษ", periodsPerWeek: "2", eligibleYears: "4" } },
  ]);
  assert.equal(result.rows[0].values.eligibleYears, "1,3");
  assert.deepEqual(result.issues.map(({ row, column }) => [row, column]), [[4, "eligibleYears"]]);
});

test("requires all three group-subject fields and checks duplicate group-subject pairs", () => {
  const headers = ["groupName", "subjectCode", "periodsPerWeek"];
  const rule = { groupName: "ปวช.1", subjectCode: "0001", periodsPerWeek: "3" };
  const result = parseImportRows("requirements", headers, [
    { row: 2, values: rule },
    { row: 3, values: { ...rule, groupName: "ปวช.2" } },
    { row: 4, values: rule },
  ]);
  assert.deepEqual(result.issues.map(({ row, column }) => [row, column]), [[4, "subjectCode"]]);
  assert.equal(parseImportRows("requirements", headers.slice(0, 2), []).issues[0].column, "periodsPerWeek");
});

test("export preserves the selected week and closure notes without inventing lessons", () => {
  const workbook = scheduleWorkbook("ปวช.3", [], [], {1:"ฝึกงานเต็มภาค",2:"วันหยุด 2026-12-08"}, "2026-12-07");
  const read = xlsx.read(xlsx.write(workbook, { type:"buffer", bookType:"xlsx" }), { type:"buffer" });
  assert.deepEqual(xlsx.utils.sheet_to_json(read.Sheets["ปฏิทิน"], { header:1 }), [
    ["สัปดาห์เริ่ม","วัน","หมายเหตุ"],
    ["2026-12-07","วันจันทร์","ฝึกงานเต็มภาค"],
    ["2026-12-07","วันอังคาร","วันหยุด 2026-12-08"],
  ]);
  assert.equal(xlsx.utils.sheet_to_json(read.Sheets["ตารางเรียน"]).length,0);
});
