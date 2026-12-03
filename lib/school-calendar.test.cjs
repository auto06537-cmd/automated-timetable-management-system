// ชุดทดสอบนี้ตรวจการทำงานของ lib/school-calendar.ts และกรณีขอบของโมดูล.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { calendarInput, calendarNote, isMonday, noClassroomTimetable } = require("./school-calendar.ts");

test("date-specific closures apply only in the selected week", () => {
  // ตรวจการคำนวณวันเรียนและวันหยุดด้วยตัวอย่างปฏิทิน.
  const policy = calendarInput({ closedDays:[2], internshipMode:null, holidayDates:["2026-12-07"] });
  assert.equal(isMonday("2026-12-07"),true);
  assert.equal(isMonday("2026-12-08"),false);
  assert.equal(calendarNote(policy, 1),"");
  assert.equal(calendarNote(policy, 1, "2026-11-30"),"");
  assert.equal(calendarNote(policy, 1, "2026-12-07"),"วันหยุด 2026-12-07");
  assert.equal(calendarNote(policy, 2, "2026-11-30"),"วันหยุดประจำสัปดาห์");
});

test("rejects impossible dates and supports both internship choices", () => {
  assert.equal(calendarInput({ closedDays:[], internshipMode:null, holidayDates:["2026-02-30"] }),null);
  assert.equal(calendarInput({ closedDays:[6], internshipMode:null, holidayDates:[] }),null);
  assert.equal(noClassroomTimetable({internshipMode:"BLOCK"}),true);
  assert.equal(calendarNote({internshipMode:"BLOCK"},1),"ฝึกงานเต็มภาค");
  assert.equal(calendarNote({internshipMode:"EXCLUDE"},1),"งดจัดตารางสำหรับกลุ่มฝึกงาน");
});
