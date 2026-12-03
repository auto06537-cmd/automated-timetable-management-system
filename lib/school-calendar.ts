// โมดูลนี้จัดการวันปิดเรียนและหมายเหตุปฏิทิน.
export type InternshipMode = "BLOCK" | "EXCLUDE";
export type CalendarPolicy = {
  closedWeekdays?: number;
  internshipMode?: string | null;
  holidayDates?: string;
};

export const internshipNeedsPolicy = "วิชาฝึกงานต้องกำหนดรูปแบบฝึกงานของกลุ่มก่อนจัดตาราง";
export const noClassroomDays = "กลุ่มนี้ไม่มีวันเรียนในห้องตามกฎปฏิทิน";

// ตรวจว่านโยบายปฏิทินระบุวันหรือช่วงที่ไม่มีการเรียนหรือไม่
export function noClassroomTimetable(group: CalendarPolicy) {
  // คำนวณช่วงวันที่และวันเรียนโดยใช้วันหยุดของกลุ่ม.
  return group.internshipMode === "BLOCK" || group.internshipMode === "EXCLUDE";
}

// ตรวจว่าวันในสัปดาห์ถูกกำหนดเป็นวันปิดเรียนหรือไม่
export function isWeeklyClosed(group: CalendarPolicy, weekday: number) {
  return weekday >= 1 && weekday <= 5 && Boolean((group.closedWeekdays ?? 0) & (1 << (weekday - 1)));
}

// แปลงวันที่เป็นรูปแบบ ISO ที่ใช้เก็บและเปรียบเทียบ
export function isoCalendarDate(date: unknown): date is string {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number(date.slice(0, 4)) < 1900) return false;
  const timestamp = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}

// ตรวจว่าวันที่ระบุเป็นวันจันทร์หรือไม่
export function isMonday(date: unknown): date is string {
  return isoCalendarDate(date) && new Date(date + "T00:00:00Z").getUTCDay() === 1;
}

// สร้างรายการวันที่ปิดเรียนจากนโยบายปฏิทินและช่วงวันที่
export function datesFromPolicy(group: CalendarPolicy): string[] {
  try {
    const dates: unknown = JSON.parse(group.holidayDates ?? "[]");
    return Array.isArray(dates) ? dates.filter(isoCalendarDate) : [];
  } catch {
    return [];
  }
}

// เลือกหมายเหตุปฏิทินที่ตรงกับวันเรียนที่ระบุ
export function calendarNote(group: CalendarPolicy, day: number, monday?: string) {
  if (group.internshipMode === "BLOCK") return "ฝึกงานเต็มภาค";
  if (group.internshipMode === "EXCLUDE") return "งดจัดตารางสำหรับกลุ่มฝึกงาน";
  if (isWeeklyClosed(group, day)) return "วันหยุดประจำสัปดาห์";
  if (isMonday(monday) && day >= 1 && day <= 5) {
    const date = new Date(Date.parse(monday + "T00:00:00Z") + (day - 1) * 86400000).toISOString().slice(0, 10);
    if (datesFromPolicy(group).includes(date)) return `วันหยุด ${date}`;
  }
  return "";
}

// ตรวจและจัดรูปแบบข้อมูลปฏิทินที่รับจากคำขอ
export function calendarInput(value: unknown) {
  if (typeof value !== "object" || value === null || !("closedDays" in value) || !("holidayDates" in value) ||
      !("internshipMode" in value)) return null;
  const { closedDays, holidayDates, internshipMode } = value;
  if (!Array.isArray(closedDays) || closedDays.length > 5 ||
      !closedDays.every(day => Number.isInteger(day) && day >= 1 && day <= 5) ||
      !Array.isArray(holidayDates) || holidayDates.length > 120 || !holidayDates.every(isoCalendarDate) ||
      (internshipMode !== null && internshipMode !== "BLOCK" && internshipMode !== "EXCLUDE")) return null;
  return {
    closedWeekdays: closedDays.reduce((mask, day) => mask | (1 << (day - 1)), 0),
    internshipMode,
    holidayDates: JSON.stringify([...new Set(holidayDates)].sort()),
  };
}
