-- Migration 20261129_group_calendar_rules: ปรับ schema SQLite ตามลำดับการเปลี่ยนแปลงของระบบ.
ALTER TABLE "Subject" ADD COLUMN "subjectType" TEXT NOT NULL DEFAULT 'REGULAR'
  CHECK ("subjectType" IN ('REGULAR', 'INTERNSHIP'));
ALTER TABLE "ClassGroup" ADD COLUMN "closedWeekdays" INTEGER NOT NULL DEFAULT 0
  CHECK (typeof("closedWeekdays") = 'integer' AND "closedWeekdays" BETWEEN 0 AND 31);
ALTER TABLE "ClassGroup" ADD COLUMN "internshipMode" TEXT
  CHECK ("internshipMode" IN ('BLOCK', 'EXCLUDE'));
ALTER TABLE "ClassGroup" ADD COLUMN "holidayDates" TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid("holidayDates") AND json_type("holidayDates") = 'array');
