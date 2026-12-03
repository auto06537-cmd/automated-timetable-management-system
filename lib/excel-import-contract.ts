// โมดูลนี้กำหนดรูปแบบและตรวจข้อมูลนำเข้าจาก Excel.
export const importColumns = {
  subjects: ["code", "name", "periodsPerWeek", "isCommon", "eligibleYears"],
  classgroups: ["name", "year", "pairKey", "maxEndPeriod"],
  rooms: ["name", "capacity"],
  requirements: ["groupName", "subjectCode", "periodsPerWeek"],
  teachers: ["code", "name", "maxPeriodsPerDay", "subjectCodes"],
} as const;

export const maxImportRows = 500;
export const maxImportBytes = 5 * 1024 * 1024;
export type ImportType = keyof typeof importColumns;
export type ImportIssue = { row: number; column: string; message: string };
export type ImportRow = { row: number; values: Record<string, string> };
export type ImportChange = {
  row: number;
  key: string;
  action: "add" | "update" | "unchanged";
  before: Record<string, string> | null;
  after: Record<string, string>;
};
export type ImportPreview = {
  issues: ImportIssue[];
  changes: ImportChange[];
  token?: string;
};

// ตรวจว่าค่าที่รับมาเป็นชนิดข้อมูลนำเข้าที่ระบบรองรับ
export function isImportType(value: unknown): value is ImportType {
  return typeof value === "string" && Object.hasOwn(importColumns, value);
}

// ตรวจว่าค่าที่รับมาเป็น object ที่ใช้ตรวจ property ต่อได้.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// สร้างคีย์ระบุแถวจากชนิดข้อมูลและข้อมูลนำเข้า
export function importKey(type: ImportType) {
  return type === "subjects" || type === "teachers" ? "code" : "name";
}

// แยกรหัสวิชาหลายรายการจากข้อความและตัดช่องว่างส่วนเกิน
export function splitSubjectCodes(value: string) {
  return [...new Set(value.split(",").map(code => code.trim()).filter(Boolean))].sort();
}

// ตรวจหัวคอลัมน์และแปลงแถวไฟล์เป็นรายการตามสัญญาการนำเข้า
export function parseImportRows(type: ImportType, headers: unknown, input: unknown) {
  const columns: readonly string[] = importColumns[type];
  const required = columns.slice(0, (type === "subjects" || type === "requirements") ? 3 : type === "rooms" ? 1 : 2);
  const issues: ImportIssue[] = [];
  const rows: ImportRow[] = [];
  if (!Array.isArray(headers) || headers.length > 20 || !Array.isArray(input) || input.length > maxImportRows) return null;
  const names = new Set<string>();
  for (const header of headers) {
    if (typeof header !== "string" || !columns.includes(header) || names.has(header)) {
      issues.push({ row: 1, column: typeof header === "string" ? header.slice(0, 80) : "หัวตาราง", message: "หัวตารางไม่รองรับหรือซ้ำกัน" });
    } else names.add(header);
  }
  for (const column of required) {
    if (!names.has(column)) issues.push({ row: 1, column, message: "ไม่พบคอลัมน์ที่จำเป็น" });
  }
  if (issues.length) return { rows, issues };

  const seen = new Set<string>();
  let previousRow = 1;
  for (const entry of input) {
    if (!isRecord(entry) || typeof entry.row !== "number" || !Number.isSafeInteger(entry.row) ||
        entry.row <= previousRow || entry.row > 1048576 || !isRecord(entry.values)) return null;
    const row = entry.row;
    previousRow = row;
    const values: Record<string, string> = {};
    // ช่วยประมวลผล bad เพื่อให้โมดูลตรวจหรือบันทึกข้อมูลได้.
    const bad = (column: string, message: string) => issues.push({ row, column, message });
    for (const column of columns) {
      const cell = entry.values[column];
      if (!names.has(column) && cell !== undefined) return null;
      if (cell === undefined) { values[column] = ""; continue; }
      const limit = column === "subjectCodes" ? 2000 : 200;
      if (typeof cell !== "string" || cell.length > limit) {
        bad(column, "ชนิดหรือความยาวข้อมูลไม่ถูกต้อง");
        values[column] = "";
      } else values[column] = cell.trim();
    }
    if (Object.keys(entry.values).some(column => !names.has(column))) return null;
    if (Object.values(values).every(value => value === "")) continue;
    for (const column of required) {
      if (values[column] === "") bad(column, "ต้องระบุค่า");
    }
    const keyColumn = type === "requirements" ? "subjectCode" : importKey(type);
    const key = type === "requirements"
      ? values.groupName && values.subjectCode && JSON.stringify([values.groupName, values.subjectCode])
      : values[keyColumn];
    if (key && seen.has(key)) bad(keyColumn, "คีย์นี้ซ้ำในไฟล์");
    if (key) seen.add(key);
    for (const column of ["periodsPerWeek", "year", "maxEndPeriod", "capacity", "maxPeriodsPerDay"]) {
      const value = values[column];
      if (!value) continue;
      if (!/^\d+$/.test(value) || Number(value) <= 0 || Number(value) > 2147483647 || (column === "year" && Number(value) > 3)) {
        bad(column, column === "year" ? "ชั้นปีต้องอยู่ระหว่าง 1–3" : "ต้องเป็นจำนวนเต็มบวกในช่วงที่รองรับ");
      } else values[column] = String(Number(value));
    }
    if (values.isCommon) {
      const value = values.isCommon.toLowerCase();
      if (["สามัญ", "true"].includes(value)) values.isCommon = "true";
      else if (["แผนก", "false"].includes(value)) values.isCommon = "false";
      else bad("isCommon", "ระบุ สามัญ หรือ แผนก");
    }
    if (values.eligibleYears) {
      const years = values.eligibleYears.split(",").map(year => year.trim());
      if (years.some(year => !/^[1-3]$/.test(year))) {
        bad("eligibleYears", "ระบุชั้นปี 1–3 คั่นด้วยจุลภาค");
      } else values.eligibleYears = [...new Set(years)].sort().join(",");
    }
    if (values.subjectCodes) {
      const codes = splitSubjectCodes(values.subjectCodes);
      if (codes.length > 50) bad("subjectCodes", "ระบุได้สูงสุด 50 วิชาต่อครู");
      values.subjectCodes = codes.join(",");
    }
    rows.push({ row, values });
  }
  if (!rows.length && !issues.length) issues.push({ row: 2, column: "", message: "ไม่พบแถวข้อมูล" });
  return { rows, issues };
}
