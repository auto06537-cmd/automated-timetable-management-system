// โมดูลนี้เตรียมและกรอง snapshot ตารางเรียนสำหรับพิมพ์.
export type PrintablePublishedEntry = {
  id: number;
  dayOfWeek: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  roomName: string;
  teacherName: string | null;
  primaryClassGroupName?: string;
  groups: Array<{
    groupOrder: number;
    classGroupId?: number | null;
    classGroupName: string;
  }>;
};

export type SnapshotGroupOption = {
  key: string;
  name: string;
  classGroupId: number | null;
};

export type PrintVersionCheckResult =
  | { state: "CURRENT"; loadedVersionNo: number; message: string }
  | { state: "VERSION_CHANGED"; loadedVersionNo: number; latestVersionNo: number; message: string }
  | { state: "UNPUBLISHED"; loadedVersionNo: number; message: string };

const DAY_NAMES = ["", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์", "อาทิตย์"];

// แปลงวันที่เป็นชื่อวันภาษาไทยสำหรับเอกสารพิมพ์
export function thaiWeekday(dayOfWeek: number): string {
  // จัดข้อมูล snapshot ที่เผยแพร่ให้อยู่ในรูปแบบพร้อมพิมพ์.
  return DAY_NAMES[dayOfWeek] ? `วัน${DAY_NAMES[dayOfWeek]}` : `วันที่ ${dayOfWeek}`;
}

// รวบรวมกลุ่มเรียนที่มีอยู่ใน snapshot ฉบับเผยแพร่
export function extractSnapshotGroups(entries: PrintablePublishedEntry[]): SnapshotGroupOption[] {
  const seen = new Map<string, SnapshotGroupOption>();
  for (const entry of entries) {
    for (const g of entry.groups) {
      const key = g.classGroupId != null ? `id:${g.classGroupId}` : `name:${g.classGroupName}`;
      if (!seen.has(key)) {
        seen.set(key, {
          key,
          name: g.classGroupName,
          classGroupId: g.classGroupId ?? null,
        });
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, "th"));
}

// กรองรายการ snapshot ตามกลุ่ม วิชา ครู หรือห้องที่เลือก
export function filterSnapshotEntries(
  entries: PrintablePublishedEntry[],
  selectedGroupKey: string,
): PrintablePublishedEntry[] {
  if (!selectedGroupKey) return entries;
  return entries.filter(entry =>
    entry.groups.some(g => {
      const key = g.classGroupId != null ? `id:${g.classGroupId}` : `name:${g.classGroupName}`;
      return key === selectedGroupKey;
    }),
  );
}

// ตรวจสถานะเวอร์ชันก่อนอนุญาตให้พิมพ์ตาราง
export function evaluatePrintVersionStatus(
  loadedVersionNo: number,
  latest: { published: boolean; version: { versionNo: number } | null },
): PrintVersionCheckResult {
  if (!latest.published || !latest.version) {
    return {
      state: "UNPUBLISHED",
      loadedVersionNo,
      message: `ไม่มีฉบับเผยแพร่ที่ใช้งานอยู่แล้ว — หน้าจอกำลังแสดงฉบับที่ ${loadedVersionNo}`,
    };
  }
  if (latest.version.versionNo !== loadedVersionNo) {
    return {
      state: "VERSION_CHANGED",
      loadedVersionNo,
      latestVersionNo: latest.version.versionNo,
      message: `ฉบับเผยแพร่เปลี่ยนจากฉบับที่ ${loadedVersionNo} เป็นฉบับที่ ${latest.version.versionNo} แล้ว — หน้าจอกำลังแสดงฉบับที่ ${loadedVersionNo}`,
    };
  }
  return {
    state: "CURRENT",
    loadedVersionNo,
    message: `กำลังพิมพ์ตารางฉบับเผยแพร่ ฉบับที่ ${loadedVersionNo} (ตรงกับฉบับล่าสุด)`,
  };
}

// จัดรูปแบบชื่อกลุ่มเรียนของรายการเพื่อแสดงในเอกสารพิมพ์
export function formatEntryGroupsLabel(entry: PrintablePublishedEntry): string {
  const names = entry.groups.map(g => g.classGroupName).filter(Boolean);
  if (names.length === 0) return entry.primaryClassGroupName || "—";
  if (names.length === 1) return names[0];
  return `${names.join(", ")} (เรียนร่วม ${names.length} กลุ่ม)`;
}
