// ตัวช่วยตรวจและแปลงข้อมูลวิชาก่อนบันทึกผ่าน API.
import { isObject, positiveInt } from "../schedules/data";

// ตรวจและจัดรูปแบบข้อมูลวิชาที่รับจากคำขอ API
export function subjectInput(body: unknown, current?: { isCommon: boolean; pairedMode: string | null; subjectType?: string }) {
  // ตรวจและแปลงข้อมูลวิชาที่รับจากแบบฟอร์มหรือไฟล์นำเข้า.
  if (!isObject(body)) return;
  const { code, name, pairedMode } = body;
  const subjectType = body.subjectType === undefined ? current?.subjectType ?? "REGULAR" : body.subjectType;
  const periodsPerWeek = positiveInt(body.periodsPerWeek);
  const isCommon = body.isCommon === undefined ? current?.isCommon ?? false : body.isCommon;
  if (typeof code !== "string" || !code.trim() || typeof name !== "string" || !name.trim() ||
      periodsPerWeek === undefined || typeof isCommon !== "boolean" ||
      (subjectType !== "REGULAR" && subjectType !== "INTERNSHIP") ||
      (pairedMode !== undefined && pairedMode !== null && pairedMode !== "SHARED_ROOM" && pairedMode !== "SEPARATE_ROOMS") ||
      (!isCommon && pairedMode != null)) return;
  return {
    code: code.trim(), name: name.trim(), periodsPerWeek, isCommon, subjectType,
    pairedMode: isCommon ? (pairedMode === undefined ? current?.pairedMode ?? null : pairedMode) : null,
  };
}

// ตรวจรายการชั้นปีที่ผูกกับวิชาและคืนรูปแบบข้อมูลมาตรฐาน
export function subjectYearsInput(body: unknown): number[] | undefined | null {
  if (!isObject(body) || body.eligibleYears === undefined) return undefined;
  const years = body.eligibleYears;
  if (!Array.isArray(years) || years.length > 3 || years.some(year => typeof year !== "number" || !Number.isInteger(year) || year < 1 || year > 3)) {
    return null;
  }
  return [...new Set<number>(years)].sort();
}
