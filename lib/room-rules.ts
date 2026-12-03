// โมดูลนี้ตรวจนโยบายล็อกห้องและความสัมพันธ์ระหว่างวิชากับห้อง.
export type RoomRuleOwnerType = "SUBJECT" | "ROOM";
export type SubjectRoomLockMode = "NONE" | "ANY_OF" | "ALL_OF";
export type RoomSubjectLockMode = "NONE" | "ALLOW_ANY" | "REQUIRE_ALL";
export type StoredRoomRuleMode = "ANY_OF" | "ALL_OF" | "ALLOW_ANY" | "REQUIRE_ALL";

export interface RoomRuleRow {
  ownerType: string;
  mode: string;
  subjectId: number;
  roomId: number;
}

export interface RoomRuleRoomInfo {
  id: number;
  name: string;
  capacity?: number;
}

export interface RoomRuleSubjectInfo {
  id: number;
  code?: string;
  name: string;
}

export interface SubjectRoomRuleSummary {
  mode: SubjectRoomLockMode;
  roomIds: number[];
}

export interface RoomSubjectRuleSummary {
  mode: RoomSubjectLockMode;
  subjectIds: number[];
}

export interface SubjectRoomPolicy {
  subjectRule: SubjectRoomRuleSummary;
  allowedRooms: RoomRuleRoomInfo[];
  allowedRoomIds: Set<number>;
  requiredRooms: RoomRuleRoomInfo[];
  requiredRoomIds: Set<number>;
  conflicts: string[];
  hasSubjectRule: boolean;
  hasRoomRules: boolean;
}

export interface RoomCheckResult {
  allowed: boolean;
  code?: "ROOM_RULE_CONFLICT" | "ROOM_RULE_VIOLATION" | "ROOM_CAPACITY_INVALID";
  reason?: string;
}

export const SUBJECT_ROOM_LOCK_MODES = ["NONE", "ANY_OF", "ALL_OF"] as const;
export const ROOM_SUBJECT_LOCK_MODES = ["NONE", "ALLOW_ANY", "REQUIRE_ALL"] as const;

// สร้างลายเซ็นกฎล็อกห้องเพื่อใช้ตรวจว่ากฎเปลี่ยนหรือไม่
export function roomRuleSignature(rules: readonly RoomRuleRow[]): string {
  return JSON.stringify(
    [...rules]
      .map(rule => [rule.ownerType, rule.mode, rule.subjectId, rule.roomId])
      .sort((a, b) =>
        String(a[0]).localeCompare(String(b[0])) ||
        String(a[1]).localeCompare(String(b[1])) ||
        Number(a[2]) - Number(b[2]) ||
        Number(a[3]) - Number(b[3]),
      ),
  );
}

// สรุปกฎห้องที่กำหนดจากรายวิชาไปยังห้อง
export function summarizeSubjectRoomRule(
  subjectId: number,
  rules: readonly RoomRuleRow[],
): SubjectRoomRuleSummary {
  const matching = rules.filter(r => r.ownerType === "SUBJECT" && r.subjectId === subjectId);
  if (matching.length === 0) return { mode: "NONE", roomIds: [] };
  const roomIds = [...new Set(matching.map(r => r.roomId))].sort((a, b) => a - b);
  const mode: SubjectRoomLockMode = matching.some(r => r.mode === "ALL_OF") ? "ALL_OF" : "ANY_OF";
  return { mode, roomIds };
}

// สรุปกฎห้องที่อนุญาตหรือห้ามรายวิชาใช้
export function summarizeRoomSubjectRule(
  roomId: number,
  rules: readonly RoomRuleRow[],
): RoomSubjectRuleSummary {
  const matching = rules.filter(r => r.ownerType === "ROOM" && r.roomId === roomId);
  if (matching.length === 0) return { mode: "NONE", subjectIds: [] };
  const subjectIds = [...new Set(matching.map(r => r.subjectId))].sort((a, b) => a - b);
  const mode: RoomSubjectLockMode = matching.some(r => r.mode === "REQUIRE_ALL") ? "REQUIRE_ALL" : "ALLOW_ANY";
  return { mode, subjectIds };
}

// ประเมินว่าห้องที่เลือกผ่านนโยบายล็อกของวิชาหรือไม่
export function evaluateSubjectRoomPolicy(
  subject: RoomRuleSubjectInfo,
  rooms: readonly RoomRuleRoomInfo[],
  rules: readonly RoomRuleRow[],
): SubjectRoomPolicy {
  const subjectRule = summarizeSubjectRoomRule(subject.id, rules);
  const roomById = new Map(rooms.map(r => [r.id, r]));
  const roomRuleByRoomId = new Map<number, RoomSubjectRuleSummary>();
  let hasRoomRules = false;
  for (const room of rooms) {
    const summary = summarizeRoomSubjectRule(room.id, rules);
    roomRuleByRoomId.set(room.id, summary);
    if (summary.mode !== "NONE") hasRoomRules = true;
  }

  const conflicts: string[] = [];
  const requiredRoomIdSet = new Set<number>();

  // 1. Validate subject-side rule targets against room-side rules & capacity
  if (subjectRule.mode === "ALL_OF") {
    for (const rid of subjectRule.roomIds) {
      const room = roomById.get(rid);
      if (!room) {
        conflicts.push(`กฎห้องของวิชา "${subject.name}" อ้างถึงห้องเรียนที่ไม่มีอยู่ในชุดงานนี้`);
        continue;
      }
      requiredRoomIdSet.add(room.id);
      if (room.capacity !== undefined && room.capacity <= 0) {
        conflicts.push(`ห้อง "${room.name}" ที่บังคับใช้สำหรับวิชา "${subject.name}" มีความจุไม่เพียงพอ (${room.capacity} คน)`);
      }
      const roomRule = roomRuleByRoomId.get(room.id)!;
      if (roomRule.mode !== "NONE" && !roomRule.subjectIds.includes(subject.id)) {
        conflicts.push(`กฎห้องขัดแย้งกัน: วิชา "${subject.name}" บังคับใช้ห้อง "${room.name}" แต่ห้อง "${room.name}" สงวนไว้ให้วิชาอื่น`);
      }
    }
  } else if (subjectRule.mode === "ANY_OF") {
    const targetRooms = subjectRule.roomIds.map(rid => roomById.get(rid)).filter((r): r is RoomRuleRoomInfo => Boolean(r));
    if (targetRooms.length === 0) {
      conflicts.push(`กฎห้องของวิชา "${subject.name}" ไม่พบห้องเรียนที่เลือกไว้ในชุดงานนี้`);
    } else {
      const compatible = targetRooms.filter(room => {
        const roomRule = roomRuleByRoomId.get(room.id)!;
        const allowedByRoom = roomRule.mode === "NONE" || roomRule.subjectIds.includes(subject.id);
        const capOk = room.capacity === undefined || room.capacity > 0;
        return allowedByRoom && capOk;
      });
      if (compatible.length === 0) {
        const anyRoomRuleBlocked = targetRooms.some(room => {
          const roomRule = roomRuleByRoomId.get(room.id)!;
          return roomRule.mode !== "NONE" && !roomRule.subjectIds.includes(subject.id);
        });
        if (anyRoomRuleBlocked) {
          conflicts.push(`กฎห้องขัดแย้งกัน: ห้องที่กำหนดให้วิชา "${subject.name}" ถูกสงวนไว้ให้วิชาอื่นทั้งหมด`);
        } else {
          conflicts.push(`ห้องที่กำหนดให้วิชา "${subject.name}" มีความจุไม่เพียงพอ`);
        }
      }
    }
  }

  // 2. Validate room-side REQUIRE_ALL rules that include this subject
  for (const room of rooms) {
    const roomRule = roomRuleByRoomId.get(room.id)!;
    if (roomRule.mode === "REQUIRE_ALL" && roomRule.subjectIds.includes(subject.id)) {
      requiredRoomIdSet.add(room.id);
      if (room.capacity !== undefined && room.capacity <= 0) {
        conflicts.push(`ห้อง "${room.name}" บังคับให้วิชา "${subject.name}" ใช้ แต่ห้องมีความจุไม่เพียงพอ (${room.capacity} คน)`);
      }
      if (subjectRule.mode !== "NONE" && !subjectRule.roomIds.includes(room.id)) {
        conflicts.push(`กฎห้องขัดแย้งกัน: ห้อง "${room.name}" บังคับให้วิชา "${subject.name}" ใช้ห้องนี้ แต่วิชา "${subject.name}" ถูกล็อกให้ใช้เฉพาะห้องอื่น`);
      }
    }
  }

  // 3. Compute effective allowed rooms (intersection of subject-side and room-side rules)
  const allowedRooms = rooms.filter(room => {
    const allowedBySubject = subjectRule.mode === "NONE" || subjectRule.roomIds.includes(room.id);
    const roomRule = roomRuleByRoomId.get(room.id)!;
    const allowedByRoom = roomRule.mode === "NONE" || roomRule.subjectIds.includes(subject.id);
    const capOk = room.capacity === undefined || room.capacity > 0;
    return allowedBySubject && allowedByRoom && capOk;
  });

  if (conflicts.length === 0 && rooms.length > 0 && allowedRooms.length === 0) {
    const anyValidCap = rooms.some(r => r.capacity === undefined || r.capacity > 0);
    if (!anyValidCap) {
      conflicts.push(`ไม่มีห้องเรียนที่มีความจุเพียงพอสำหรับวิชา "${subject.name}"`);
    } else {
      conflicts.push(`ไม่มีห้องเรียนที่อนุญาตให้วิชา "${subject.name}" ใช้ได้ เนื่องจากทุกห้องถูกสงวนไว้ให้วิชาอื่น`);
    }
  }

  const requiredRooms = rooms.filter(r => requiredRoomIdSet.has(r.id));

  return {
    subjectRule,
    allowedRooms,
    allowedRoomIds: new Set(allowedRooms.map(r => r.id)),
    requiredRooms,
    requiredRoomIds: requiredRoomIdSet,
    conflicts,
    hasSubjectRule: subjectRule.mode !== "NONE",
    hasRoomRules,
  };
}

// ตรวจว่ารายวิชาสามารถใช้ห้องที่ระบุได้หรือไม่
export function checkRoomAllowedForSubject(
  subject: RoomRuleSubjectInfo,
  room: RoomRuleRoomInfo,
  allRooms: readonly RoomRuleRoomInfo[],
  rules: readonly RoomRuleRow[],
): RoomCheckResult {
  const policy = evaluateSubjectRoomPolicy(subject, allRooms, rules);
  if (policy.conflicts.length > 0) {
    return { allowed: false, code: "ROOM_RULE_CONFLICT", reason: policy.conflicts[0] };
  }
  if (room.capacity !== undefined && room.capacity <= 0) {
    return {
      allowed: false,
      code: "ROOM_CAPACITY_INVALID",
      reason: `ห้อง "${room.name}" มีความจุไม่เพียงพอ (${room.capacity} คน)`,
    };
  }
  if (policy.subjectRule.mode !== "NONE" && !policy.subjectRule.roomIds.includes(room.id)) {
    const allowedNames = policy.allowedRooms.map(r => r.name).join(", ");
    const label = policy.subjectRule.mode === "ALL_OF" || policy.subjectRule.roomIds.length === 1
      ? "ห้องที่ต้องใช้"
      : "ห้องที่เลือกได้";
    return {
      allowed: false,
      code: "ROOM_RULE_VIOLATION",
      reason: `วิชา "${subject.name}" ไม่สามารถใช้ห้อง "${room.name}" ได้ (${label}: ${allowedNames || "-"})`,
    };
  }
  const roomRule = summarizeRoomSubjectRule(room.id, rules);
  if (roomRule.mode !== "NONE" && !roomRule.subjectIds.includes(subject.id)) {
    return {
      allowed: false,
      code: "ROOM_RULE_VIOLATION",
      reason: `ห้อง "${room.name}" สงวนไว้ให้เฉพาะรายวิชาที่กำหนด วิชา "${subject.name}" ไม่ได้รับอนุญาตให้ใช้ห้องนี้`,
    };
  }
  return { allowed: true };
}

// หารายการห้องบังคับที่ยังไม่ได้ถูกใช้ในตาราง
export function missingRequiredRooms(
  policy: SubjectRoomPolicy,
  usedRoomIds: ReadonlySet<number>,
): RoomRuleRoomInfo[] {
  if (policy.requiredRooms.length === 0) return [];
  return policy.requiredRooms.filter(room => !usedRoomIds.has(room.id));
}

// ตรวจรายการ ID ให้เป็นจำนวนเต็มบวกและตัดค่าซ้ำหรือค่าผิดรูปแบบ.
function parsePositiveIntIds(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const parsed: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 2147483647) {
      return null;
    }
    parsed.push(item);
  }
  return [...new Set(parsed)].sort((a, b) => a - b);
}

export type ParsedSubjectRoomLock =
  | { provided: false }
  | { provided: true; ok: true; mode: SubjectRoomLockMode; roomIds: number[] }
  | { provided: true; ok: false; error: string };

// ตรวจและแปลงข้อมูลคำขอล็อกห้องจากรายวิชา
export function parseSubjectRoomLockInput(body: unknown): ParsedSubjectRoomLock {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { provided: false };
  const record = body as Record<string, unknown>;
  if (record.roomLockMode === undefined && record.lockedRoomIds === undefined) {
    return { provided: false };
  }

  let roomIds: number[] = [];
  if (record.lockedRoomIds !== undefined) {
    const parsed = parsePositiveIntIds(record.lockedRoomIds);
    if (!parsed) {
      return { provided: true, ok: false, error: "รายการรหัสห้องเรียนที่ล็อกไม่ถูกต้อง" };
    }
    roomIds = parsed;
  }

  let mode: SubjectRoomLockMode;
  if (record.roomLockMode === undefined) {
    mode = roomIds.length > 0 ? "ANY_OF" : "NONE";
  } else if (
    record.roomLockMode === "NONE" ||
    record.roomLockMode === "ANY_OF" ||
    record.roomLockMode === "ALL_OF"
  ) {
    mode = record.roomLockMode;
  } else {
    return { provided: true, ok: false, error: "โหมดล็อกห้องของรายวิชาไม่ถูกต้อง (ต้องเป็น NONE, ANY_OF หรือ ALL_OF)" };
  }

  if (mode === "NONE") {
    return { provided: true, ok: true, mode: "NONE", roomIds: [] };
  }
  if (roomIds.length === 0) {
    return { provided: true, ok: false, error: "กรุณาเลือกอย่างน้อย 1 ห้องเรียนสำหรับโหมดล็อกห้องที่เลือก" };
  }
  return { provided: true, ok: true, mode, roomIds };
}

export type ParsedRoomSubjectLock =
  | { provided: false }
  | { provided: true; ok: true; mode: RoomSubjectLockMode; subjectIds: number[] }
  | { provided: true; ok: false; error: string };

// ตรวจและแปลงข้อมูลคำขอล็อกความสัมพันธ์ระหว่างห้องกับวิชา
export function parseRoomSubjectLockInput(body: unknown): ParsedRoomSubjectLock {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { provided: false };
  const record = body as Record<string, unknown>;
  if (record.subjectLockMode === undefined && record.allowedSubjectIds === undefined) {
    return { provided: false };
  }

  let subjectIds: number[] = [];
  if (record.allowedSubjectIds !== undefined) {
    const parsed = parsePositiveIntIds(record.allowedSubjectIds);
    if (!parsed) {
      return { provided: true, ok: false, error: "รายการรหัสรายวิชาที่อนุญาตไม่ถูกต้อง" };
    }
    subjectIds = parsed;
  }

  let mode: RoomSubjectLockMode;
  if (record.subjectLockMode === undefined) {
    mode = subjectIds.length > 0 ? "ALLOW_ANY" : "NONE";
  } else if (
    record.subjectLockMode === "NONE" ||
    record.subjectLockMode === "ALLOW_ANY" ||
    record.subjectLockMode === "REQUIRE_ALL"
  ) {
    mode = record.subjectLockMode;
  } else {
    return { provided: true, ok: false, error: "โหมดสงวนห้องเรียนไม่ถูกต้อง (ต้องเป็น NONE, ALLOW_ANY หรือ REQUIRE_ALL)" };
  }

  if (mode === "NONE") {
    return { provided: true, ok: true, mode: "NONE", subjectIds: [] };
  }
  if (subjectIds.length === 0) {
    return { provided: true, ok: false, error: "กรุณาเลือกอย่างน้อย 1 รายวิชาสำหรับโหมดสงวนห้องที่เลือก" };
  }
  return { provided: true, ok: true, mode, subjectIds };
}
