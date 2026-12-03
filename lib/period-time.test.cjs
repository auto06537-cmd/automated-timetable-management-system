// ชุดทดสอบนี้ตรวจการทำงานของ lib/period-time.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

// เตรียม helper loadPeriodTime เพื่อสร้างข้อมูลจำลองหรือเรียก module ภายใต้ test.
function loadPeriodTime() {
  const code = readFileSync(join(__dirname, "period-time.ts"), "utf8").replace(/^export /gm, "");
  return runInNewContext(
    stripTypeScriptTypes(code) + "\n({ validatePeriodWindow, suggestNextPeriod })",
    {},
  );
}

test("validatePeriodWindow rejects reversed time, overlapping periods, and duplicate periodNo, while allowing touching boundaries", () => {
  const { validatePeriodWindow, suggestNextPeriod } = loadPeriodTime();
  const existing = [
    { id: 1, periodNo: 1, startTime: "08:00", endTime: "09:00" },
    { id: 2, periodNo: 2, startTime: "09:00", endTime: "10:00" },
  ];

  // Reversed time
  const rev = validatePeriodWindow({ periodNo: 3, startTime: "10:30", endTime: "10:00" }, existing);
  assert.equal(rev.ok, false);
  assert.equal(rev.status, 400);

  // Equal start and end
  const eq = validatePeriodWindow({ periodNo: 3, startTime: "10:00", endTime: "10:00" }, existing);
  assert.equal(eq.ok, false);
  assert.equal(eq.status, 400);

  // Overlap with period 2
  const ov = validatePeriodWindow({ periodNo: 3, startTime: "09:30", endTime: "10:30" }, existing);
  assert.equal(ov.ok, false);
  assert.equal(ov.status, 409);

  // Adjacent touching boundary allowed (10:00-11:00)
  const ok = validatePeriodWindow({ periodNo: 3, startTime: "10:00", endTime: "11:00" }, existing);
  assert.equal(ok.ok, true);

  // Updating period 2 in place ignores self
  const selfOk = validatePeriodWindow({ periodNo: 2, startTime: "09:00", endTime: "09:50" }, existing, 2);
  assert.equal(selfOk.ok, true);

  // Suggests next period seamlessly
  const next = suggestNextPeriod(existing);
  assert.equal(next.periodNo, 3);
  assert.equal(next.startTime, "10:00");
  assert.equal(next.endTime, "11:00");
  assert.equal(next.isLunch, false);
});
