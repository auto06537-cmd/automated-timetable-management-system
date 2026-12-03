// โมดูลนี้สร้างไฟล์ Excel จากตารางและ snapshot ที่เผยแพร่.
import * as XLSX from "xlsx";

type ScheduleRow = {
  dayOfWeek: number;
  period: { id: number; periodNo: number };
  subject: { code: string; name: string };
  room: { name: string };
  teacher: { name: string } | null;
};
type TimeSlot = { id: number; startTime: string; endTime: string };

const dayNames = ["", "วันจันทร์", "วันอังคาร", "วันพุธ", "วันพฤหัสบดี", "วันศุกร์"];

export type PublishedSnapshotEntry = {
  dayOfWeek: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  roomName: string;
  teacherCode: string | null;
  teacherName: string | null;
  primaryClassGroupName: string;
  groups: Array<{ classGroupName: string }>;
};

export type PublishedExportMeta = {
  workspaceName: string;
  versionNo: number;
  publishedAt: Date | string | null;
  scopeLabel: string;
  changeSummary?: string | null;
};

// ป้องกันข้อความในเซลล์ Excel ถูกตีความเป็นสูตรเมื่อเปิดไฟล์.
function enforceTextCells(sheet: XLSX.WorkSheet) {
  for (const [address, raw] of Object.entries(sheet)) {
    if (address.startsWith("!")) continue;
    const cell = raw as XLSX.CellObject;
    if (typeof cell.v === "string") {
      cell.t = "s";
      delete cell.f;
      delete cell.F;
    }
  }
}

// สร้างสมุดงาน Excel จาก snapshot ตารางเรียนฉบับเผยแพร่
export function publishedScheduleWorkbook(entries: PublishedSnapshotEntry[], meta: PublishedExportMeta) {
  const rows = [...entries]
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.periodNo - b.periodNo || a.subjectCode.localeCompare(b.subjectCode))
    .map(entry => {
      const groupNames = entry.groups.length > 0
        ? entry.groups.map(g => g.classGroupName).join(", ")
        : entry.primaryClassGroupName;
      return [
        groupNames,
        dayNames[entry.dayOfWeek] ?? "",
        entry.periodNo,
        entry.startTime,
        entry.endTime,
        entry.subjectCode,
        entry.subjectName,
        entry.roomName,
        entry.teacherName ?? "",
      ];
    });

  // aoa_to_sheet writes JS strings as text cells (t='s') without formulas; enforceTextCells guarantees no formula metadata.
  const sheet = XLSX.utils.aoa_to_sheet([
    ["กลุ่มเรียน", "วัน", "คาบ", "เริ่ม", "สิ้นสุด", "รหัสวิชา", "รายวิชา", "ห้อง", "ครูผู้สอน"],
    ...rows,
  ]);
  enforceTextCells(sheet);
  sheet["!cols"] = [22, 14, 6, 9, 9, 16, 35, 20, 25].map(wch => ({ wch }));

  const publishedAtText = meta.publishedAt
    ? (meta.publishedAt instanceof Date ? meta.publishedAt.toISOString() : String(meta.publishedAt))
    : "";
  const infoSheet = XLSX.utils.aoa_to_sheet([
    ["รายการ", "ค่า"],
    ["ชุดงาน", meta.workspaceName],
    ["ฉบับเผยแพร่", `ฉบับที่ ${meta.versionNo}`],
    ["เวลาที่เผยแพร่", publishedAtText],
    ["ขอบเขตข้อมูล", meta.scopeLabel],
    ["จำนวนคาบ", entries.length],
    ["หมายเหตุฉบับ", meta.changeSummary ?? ""],
  ]);
  enforceTextCells(infoSheet);
  infoSheet["!cols"] = [{ wch: 20 }, { wch: 45 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "ตารางเรียน");
  XLSX.utils.book_append_sheet(workbook, infoSheet, "ข้อมูลฉบับเผยแพร่");
  return workbook;
}

// แปลงสมุดงาน Excel เป็นไบต์ XLSX สำหรับส่งกลับจาก API
export function workbookToXlsxBuffer(workbook: XLSX.WorkBook): Buffer {
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

// สร้างสมุดงาน Excel สำหรับตารางเรียนของกลุ่มที่ระบุ
export function scheduleWorkbook(group: string, schedules: ScheduleRow[], periods: TimeSlot[], calendarNotes: Record<number, string> = {}, week = "") {
  const timeById = new Map(periods.map(period => [period.id, period]));
  const rows = [...schedules].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.period.periodNo - b.period.periodNo)
    .map(row => {
      const time = timeById.get(row.period.id);
      return [group, dayNames[row.dayOfWeek] ?? "", row.period.periodNo, time?.startTime ?? "", time?.endTime ?? "",
        row.subject.code, row.subject.name, row.room.name, row.teacher?.name ?? ""];
    });
  // aoa_to_sheet writes string values as text cells, even if they begin with '='.
  const sheet = XLSX.utils.aoa_to_sheet([
    ["กลุ่มเรียน", "วัน", "คาบ", "เริ่ม", "สิ้นสุด", "รหัสวิชา", "รายวิชา", "ห้อง", "ครูผู้สอน"],
    ...rows,
  ]);
  sheet["!cols"] = [16, 14, 6, 9, 9, 16, 35, 20, 25].map(wch => ({ wch }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "ตารางเรียน");
  const notes = Object.entries(calendarNotes).filter(([, note]) => Boolean(note));
  if (notes.length || week) {
    const calendar = XLSX.utils.aoa_to_sheet([
      ["สัปดาห์เริ่ม", "วัน", "หมายเหตุ"],
      ...notes.map(([day, note]) => [week, dayNames[Number(day)] ?? "", note]),
      ...(week && !notes.length ? [[week, "", ""]] : []),
    ]);
    XLSX.utils.book_append_sheet(workbook, calendar, "ปฏิทิน");
  }
  return workbook;
}
