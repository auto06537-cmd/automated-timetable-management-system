// โมดูลนี้แปลงและตรวจช่วงเวลาเรียน.
export type PeriodWindow = {
  id?: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  isLunch?: boolean;
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

// แปลงเวลา HH:mm เป็นจำนวนนาทีหลังเที่ยงคืน
export function parseTimeMinutes(value: string): number | null {
  // แปลงข้อความเวลาและตรวจลำดับเริ่มต้นกับสิ้นสุดของคาบ.
  if (typeof value !== "string") return null;
  const match = TIME_RE.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

// แปลงจำนวนนาทีหลังเที่ยงคืนกลับเป็นข้อความ HH:mm
export function formatMinutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// ตรวจว่าช่วงเวลาเรียนเริ่มและสิ้นสุดถูกต้องและไม่ซ้อนทับหรือไม่
export function validatePeriodWindow(
  input: { periodNo: unknown; startTime: unknown; endTime: unknown },
  existing: PeriodWindow[],
  excludeId?: number,
): { ok: true; periodNo: number; startTime: string; endTime: string } | { ok: false; status: 400 | 409; error: string } {
  const periodNo = Number(input.periodNo);
  if (!Number.isSafeInteger(periodNo) || periodNo <= 0 || periodNo > 50) {
    return { ok: false, status: 400, error: "หมายเลขคาบต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 50" };
  }
  const startTime = typeof input.startTime === "string" ? input.startTime.trim() : "";
  const endTime = typeof input.endTime === "string" ? input.endTime.trim() : "";
  const startMin = parseTimeMinutes(startTime);
  const endMin = parseTimeMinutes(endTime);
  if (startMin === null || endMin === null) {
    return { ok: false, status: 400, error: "รูปแบบเวลาไม่ถูกต้อง (ต้องเป็น HH:MM)" };
  }
  if (startMin >= endMin) {
    return { ok: false, status: 400, error: "เวลาเริ่มต้องมาก่อนเวลาสิ้นสุด" };
  }

  for (const item of existing) {
    if (excludeId !== undefined && item.id === excludeId) continue;
    if (item.periodNo === periodNo) {
      return { ok: false, status: 409, error: `หมายเลขคาบ ${periodNo} มีอยู่ในระบบแล้ว` };
    }
    const otherStart = parseTimeMinutes(item.startTime);
    const otherEnd = parseTimeMinutes(item.endTime);
    if (otherStart !== null && otherEnd !== null && startMin < otherEnd && otherStart < endMin) {
      return {
        ok: false,
        status: 409,
        error: `ช่วงเวลานี้ทับซ้อนกับคาบที่ ${item.periodNo} (${item.startTime}–${item.endTime})`,
      };
    }
  }

  return { ok: true, periodNo, startTime, endTime };
}

// เสนอเวลาเริ่มคาบถัดไปจากเวลาสิ้นสุดและช่วงพักที่กำหนด
export function suggestNextPeriod(existing: PeriodWindow[]): {
  periodNo: number;
  startTime: string;
  endTime: string;
  isLunch: boolean;
} {
  if (existing.length === 0) {
    return { periodNo: 1, startTime: "08:00", endTime: "09:00", isLunch: false };
  }
  const maxPeriodNo = existing.reduce((max, p) => Math.max(max, p.periodNo), 0);
  const latestEnd = existing.reduce((max, p) => {
    const mins = parseTimeMinutes(p.endTime);
    return mins !== null ? Math.max(max, mins) : max;
  }, 8 * 60);
  const nextStart = Math.min(latestEnd, 22 * 60 + 59);
  const nextEnd = Math.min(nextStart + 60, 23 * 60 + 59);
  return {
    periodNo: maxPeriodNo + 1,
    startTime: formatMinutesToTime(nextStart),
    endTime: formatMinutesToTime(nextEnd),
    isLunch: false,
  };
}
