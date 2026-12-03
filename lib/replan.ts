// โมดูลนี้จัดตารางใหม่และตรวจผลกระทบการย้ายคาบ.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { isWeeklyClosed, noClassroomTimetable } from "./school-calendar";
import { createDraftVersionInTx, type PublicationActor } from "./publication";
import {
  checkRoomAllowedForSubject,
  evaluateSubjectRoomPolicy,
  missingRequiredRooms,
  type RoomRuleRow,
} from "./room-rules";

// การย้ายคาบมีขั้น preview เพื่อดูผลกระทบ และ confirm ที่ตรวจเงื่อนไขซ้ำก่อนบันทึกจริง
type TxClient = Prisma.TransactionClient;

const DAY_NAMES = ["", "วันจันทร์", "วันอังคาร", "วันพุธ", "วันพฤหัสบดี", "วันศุกร์"];
const DAYS = [1, 2, 3, 4, 5];

// ระบุข้อผิดพลาดเฉพาะเมื่อการจัดตารางใหม่ทำไม่ได้หรือข้อมูลไม่ผ่านเงื่อนไข
export class ReplanError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  // ผูก HTTP status, error code และข้อมูล conflict เข้ากับข้อผิดพลาดของ replan.
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ReplanError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type ReplanMoveInput = {
  scheduleId: number;
  dayOfWeek: number;
  periodId: number;
  roomId: number;
};

export type ReplanSlotSnapshot = {
  dayOfWeek: number;
  dayName: string;
  periodId: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  roomId: number;
  roomName: string;
};

export type ReplanAffectedSchedule = {
  scheduleId: number;
  role: "PRIMARY" | "DISPLACED";
  subjectId: number;
  subjectCode: string;
  subjectName: string;
  teacherId: number | null;
  teacherName: string | null;
  isLocked: boolean;
  groups: Array<{ id: number; name: string; year: number }>;
  before: ReplanSlotSnapshot;
  after: ReplanSlotSnapshot;
};

export type ReplanConflictCode =
  | "SCHEDULE_LOCKED"
  | "INTERNSHIP_SUBJECT"
  | "LUNCH_PERIOD"
  | "GROUP_CALENDAR_CONFLICT"
  | "GROUP_MAX_END_PERIOD"
  | "LOCKED_SLOT_CONFLICT"
  | "ROOM_CONFLICT"
  | "ROOM_RULE_VIOLATION"
  | "ROOM_RULE_CONFLICT"
  | "GROUP_CONFLICT"
  | "TEACHER_CONFLICT"
  | "TEACHER_BUSY"
  | "TEACHER_DAILY_LIMIT"
  | "INVALID_TARGET";

export type ReplanConflict = {
  code: ReplanConflictCode;
  message: string;
  detail?: string;
  scheduleId?: number;
  conflictingScheduleId?: number;
};

export type ReplanWarningCode =
  | "LONG_GAP"
  | "DAILY_SUBJECT_LIMIT"
  | "CONSECUTIVE_BLOCK_SPLIT"
  | "PAIRED_SLOT_MISMATCH";

export type ReplanWarning = {
  code: ReplanWarningCode;
  message: string;
  detail?: string;
};

export type ReplanPlanStrategy = "DIRECT" | "ALTERNATE_ROOM" | "ALTERNATE_SLOT" | "SWAP" | "SHIFT";

export type ReplanPlan = {
  planId: string;
  strategy: ReplanPlanStrategy;
  summary: string;
  moves: ReplanMoveInput[];
  affectedSchedules: ReplanAffectedSchedule[];
  warnings: ReplanWarning[];
};

type LoadedWorkspaceState = {
  schedules: Array<{
    id: number;
    dayOfWeek: number;
    periodId: number;
    roomId: number;
    teacherId: number | null;
    subjectId: number;
    classGroupId: number;
    isLocked: boolean;
    groupIds: number[];
  }>;
  scheduleById: Map<number, LoadedWorkspaceState["schedules"][number]>;
  groupById: Map<number, {
    id: number;
    name: string;
    year: number;
    pairKey: string | null;
    closedWeekdays: number;
    internshipMode: string | null;
    maxEndPeriod: number | null;
  }>;
  periodById: Map<number, { id: number; periodNo: number; startTime: string; endTime: string; isLunch: boolean }>;
  nonLunchPeriods: Array<{ id: number; periodNo: number; startTime: string; endTime: string; isLunch: boolean }>;
  roomById: Map<number, { id: number; name: string; capacity: number }>;
  rooms: Array<{ id: number; name: string; capacity: number }>;
  roomRules: RoomRuleRow[];
  teacherById: Map<number, { id: number; code: string; name: string; maxPeriodsPerDay: number }>;
  teacherBusySet: Set<string>;
  lockedSlotByKey: Map<string, { label: string }>;
  subjectById: Map<number, {
    id: number;
    code: string;
    name: string;
    subjectType: string;
    isCommon: boolean;
    pairedMode: string | null;
    periodsPerWeek: number;
  }>;
  stateHash: string;
  activePublishedVersionId: number | null;
};

// โหลดตารางและกฎของ workspace/ภาคเรียนเดียวกัน พร้อม hash สำหรับตรวจว่าข้อมูลเปลี่ยนระหว่าง preview หรือไม่
async function loadWorkspaceState(tx: TxClient, workspaceId: number, termId: number | null): Promise<LoadedWorkspaceState> {
  const [schedulesRaw, groups, periods, rooms, roomRules, teachers, teacherBusy, lockedSlots, subjects, groupReqs, activePub] =
    await Promise.all([
      tx.schedule.findMany({
        where: { workspaceId, termId },
        include: { groups: { orderBy: { classGroupId: "asc" } } },
        orderBy: { id: "asc" },
      }),
      tx.classGroup.findMany({
        where: { workspaceId },
        orderBy: { id: "asc" },
        select: {
          id: true,
          name: true,
          year: true,
          pairKey: true,
          closedWeekdays: true,
          internshipMode: true,
          maxEndPeriod: true,
        },
      }),
      tx.period.findMany({
        where: { workspaceId },
        orderBy: { periodNo: "asc" },
        select: { id: true, periodNo: true, startTime: true, endTime: true, isLunch: true },
      }),
      tx.room.findMany({
        where: { workspaceId },
        orderBy: { id: "asc" },
        select: { id: true, name: true, capacity: true },
      }),
      tx.subjectRoomRule.findMany({
        where: { workspaceId },
        orderBy: [{ ownerType: "asc" }, { subjectId: "asc" }, { roomId: "asc" }],
        select: { ownerType: true, mode: true, subjectId: true, roomId: true },
      }),
      tx.teacher.findMany({
        where: { workspaceId },
        orderBy: { id: "asc" },
        select: { id: true, code: true, name: true, maxPeriodsPerDay: true },
      }),
      tx.teacherBusy.findMany({
        where: { workspaceId },
        orderBy: [{ teacherId: "asc" }, { dayOfWeek: "asc" }, { periodId: "asc" }],
        select: { teacherId: true, dayOfWeek: true, periodId: true },
      }),
      tx.lockedSlot.findMany({
        where: { workspaceId, termId },
        orderBy: [{ classGroupId: "asc" }, { dayOfWeek: "asc" }, { periodId: "asc" }],
        select: { classGroupId: true, dayOfWeek: true, periodId: true, label: true },
      }),
      tx.subject.findMany({
        where: { workspaceId },
        orderBy: { id: "asc" },
        select: {
          id: true,
          code: true,
          name: true,
          subjectType: true,
          isCommon: true,
          pairedMode: true,
          periodsPerWeek: true,
        },
      }),
      tx.classGroupSubject.findMany({
        where: { workspaceId },
        orderBy: [{ classGroupId: "asc" }, { subjectId: "asc" }],
        select: { classGroupId: true, subjectId: true, periodsPerWeek: true },
      }),
      tx.workspacePublication.findUnique({
        where: { workspaceId },
        select: { versionId: true },
      }),
    ]);

  const schedules = schedulesRaw.map(s => {
    const groupIds = [...new Set([s.classGroupId, ...s.groups.map(g => g.classGroupId)])].sort((a, b) => a - b);
    return {
      id: s.id,
      dayOfWeek: s.dayOfWeek,
      periodId: s.periodId,
      roomId: s.roomId,
      teacherId: s.teacherId,
      subjectId: s.subjectId,
      classGroupId: s.classGroupId,
      isLocked: s.isLocked,
      groupIds,
    };
  });

  const hashPayload = {
    schedules: schedules.map(s => [
      s.id,
      s.dayOfWeek,
      s.periodId,
      s.roomId,
      s.teacherId,
      s.subjectId,
      s.isLocked,
      s.groupIds,
    ]),
    groups: groups.map(g => [g.id, g.year, g.pairKey, g.closedWeekdays, g.internshipMode, g.maxEndPeriod]),
    periods: periods.map(p => [p.id, p.periodNo, p.startTime, p.endTime, p.isLunch]),
    rooms: rooms.map(r => [r.id, r.name, r.capacity]),
    roomRules: roomRules.map(r => [r.ownerType, r.mode, r.subjectId, r.roomId]),
    teachers: teachers.map(t => [t.id, t.maxPeriodsPerDay]),
    teacherBusy: teacherBusy.map(b => [b.teacherId, b.dayOfWeek, b.periodId]),
    lockedSlots: lockedSlots.map(l => [l.classGroupId, l.dayOfWeek, l.periodId]),
    subjects: subjects.map(s => [s.id, s.subjectType, s.isCommon, s.pairedMode, s.periodsPerWeek]),
    groupReqs: groupReqs.map(r => [r.classGroupId, r.subjectId, r.periodsPerWeek]),
  };
  const stateHash = createHash("sha256").update(JSON.stringify(hashPayload)).digest("hex");

  const teacherBusySet = new Set(teacherBusy.map(b => `${b.teacherId}-${b.dayOfWeek}-${b.periodId}`));
  const lockedSlotByKey = new Map(
    lockedSlots.map(l => [`${l.classGroupId}-${l.dayOfWeek}-${l.periodId}`, { label: l.label }]),
  );

  return {
    schedules,
    scheduleById: new Map(schedules.map(s => [s.id, s])),
    groupById: new Map(groups.map(g => [g.id, g])),
    periodById: new Map(periods.map(p => [p.id, p])),
    nonLunchPeriods: periods.filter(p => !p.isLunch),
    roomById: new Map(rooms.map(r => [r.id, r])),
    rooms,
    roomRules,
    teacherById: new Map(teachers.map(t => [t.id, t])),
    teacherBusySet,
    lockedSlotByKey,
    subjectById: new Map(subjects.map(s => [s.id, s])),
    stateHash,
    activePublishedVersionId: activePub?.versionId ?? null,
  };
}

// สร้าง snapshot คาบก่อนนำไปประเมินแผนการย้าย.
function makeSlotSnapshot(
  state: LoadedWorkspaceState,
  dayOfWeek: number,
  periodId: number,
  roomId: number,
): ReplanSlotSnapshot {
  const period = state.periodById.get(periodId);
  const room = state.roomById.get(roomId);
  return {
    dayOfWeek,
    dayName: DAY_NAMES[dayOfWeek] ?? `วันที่ ${dayOfWeek}`,
    periodId,
    periodNo: period?.periodNo ?? 0,
    startTime: period?.startTime ?? "",
    endTime: period?.endTime ?? "",
    roomId,
    roomName: room?.name ?? String(roomId),
  };
}

// รวบรวมตารางที่ได้รับผลจากรายการย้ายเพื่อแสดง preview.
function describeAffectedSchedules(
  state: LoadedWorkspaceState,
  moves: ReplanMoveInput[],
  primaryScheduleId: number,
): ReplanAffectedSchedule[] {
  return moves.map(move => {
    const s = state.scheduleById.get(move.scheduleId)!;
    const subject = state.subjectById.get(s.subjectId);
    const teacher = s.teacherId !== null ? state.teacherById.get(s.teacherId) : null;
    const groups = s.groupIds.map(gid => {
      const g = state.groupById.get(gid);
      return { id: gid, name: g?.name ?? String(gid), year: g?.year ?? 0 };
    });
    return {
      scheduleId: s.id,
      role: s.id === primaryScheduleId ? "PRIMARY" : "DISPLACED",
      subjectId: s.subjectId,
      subjectCode: subject?.code ?? "",
      subjectName: subject?.name ?? "",
      teacherId: s.teacherId,
      teacherName: teacher?.name ?? null,
      isLocked: s.isLocked,
      groups,
      before: makeSlotSnapshot(state, s.dayOfWeek, s.periodId, s.roomId),
      after: makeSlotSnapshot(state, move.dayOfWeek, move.periodId, move.roomId),
    };
  });
}

// ตรวจว่าคาบสองช่วงอยู่ติดกันตามลำดับเวลาเรียนหรือไม่.
function areAdjacentPeriods(
  p1: { periodNo: number; startTime: string; endTime: string },
  p2: { periodNo: number; startTime: string; endTime: string },
): boolean {
  const [first, second] = p1.periodNo < p2.periodNo ? [p1, p2] : [p2, p1];
  return second.periodNo === first.periodNo + 1 && first.endTime === second.startTime;
}

// ตรวจรายการย้ายทั้งชุดกับข้อจำกัดกลุ่ม ครู ห้อง คาบล็อก และกฎห้อง แล้วรวบรวมข้อขัดแย้งกับคำเตือน
function evaluateMoveBatch(
  state: LoadedWorkspaceState,
  moves: ReplanMoveInput[],
): { ok: boolean; conflicts: ReplanConflict[]; warnings: ReplanWarning[]; conflictingScheduleIds: Set<number> } {
  const conflicts: ReplanConflict[] = [];
  const conflictingScheduleIds = new Set<number>();
  const moveMap = new Map<number, ReplanMoveInput>();

  for (const move of moves) {
    if (moveMap.has(move.scheduleId)) {
      conflicts.push({
        code: "INVALID_TARGET",
        scheduleId: move.scheduleId,
        message: "พบคำสั่งย้ายคาบเดียวกันซ้ำในชุดเดียว",
      });
      continue;
    }
    moveMap.set(move.scheduleId, move);

    const existing = state.scheduleById.get(move.scheduleId);
    if (!existing) {
      conflicts.push({
        code: "INVALID_TARGET",
        scheduleId: move.scheduleId,
        message: "ไม่พบคาบเรียนที่ต้องการย้ายในชุดงานนี้",
      });
      continue;
    }
    const subject = state.subjectById.get(existing.subjectId);
    if (existing.isLocked) {
      conflicts.push({
        code: "SCHEDULE_LOCKED",
        scheduleId: existing.id,
        message: `คาบวิชา "${subject?.name ?? existing.subjectId}" ถูกล็อก ไม่สามารถย้ายได้`,
      });
    }
    if (subject?.subjectType === "INTERNSHIP") {
      conflicts.push({
        code: "INTERNSHIP_SUBJECT",
        scheduleId: existing.id,
        message: `วิชาฝึกงาน "${subject.name}" ไม่สามารถย้ายเข้าคาบเรียนในห้องได้`,
      });
    }
    if (!DAYS.includes(move.dayOfWeek)) {
      conflicts.push({
        code: "INVALID_TARGET",
        scheduleId: existing.id,
        message: "วันที่ปลายทางไม่ถูกต้อง (ต้องเป็นวันจันทร์–ศุกร์)",
      });
      continue;
    }
    const period = state.periodById.get(move.periodId);
    const room = state.roomById.get(move.roomId);
    if (!period || !room) {
      conflicts.push({
        code: "INVALID_TARGET",
        scheduleId: existing.id,
        message: "คาบเรียนหรือห้องเรียนปลายทางไม่มีอยู่ในชุดงานนี้",
      });
      continue;
    }
    if (period.isLunch) {
      conflicts.push({
        code: "LUNCH_PERIOD",
        scheduleId: existing.id,
        message: `ไม่สามารถย้ายไปคาบที่ ${period.periodNo} เนื่องจากเป็นคาบพักกลางวัน`,
      });
    }

    if (subject) {
      const roomCheck = checkRoomAllowedForSubject(subject, room, state.rooms, state.roomRules);
      if (!roomCheck.allowed) {
        conflicts.push({
          code: roomCheck.code === "ROOM_RULE_CONFLICT" ? "ROOM_RULE_CONFLICT" : "ROOM_RULE_VIOLATION",
          scheduleId: existing.id,
          message: roomCheck.reason ?? `ห้อง "${room.name}" ไม่ตรงตามกฎล็อกห้องของวิชา "${subject.name}"`,
          detail: `${DAY_NAMES[move.dayOfWeek]} คาบ ${period.periodNo} · ห้อง ${room.name}`,
        });
      }
    }

    for (const gid of existing.groupIds) {
      const group = state.groupById.get(gid);
      if (!group) continue;
      if (noClassroomTimetable(group) || isWeeklyClosed(group, move.dayOfWeek)) {
        conflicts.push({
          code: "GROUP_CALENDAR_CONFLICT",
          scheduleId: existing.id,
          message: `กลุ่มเรียน "${group.name}" มีวันหยุดประจำสัปดาห์หรืออยู่ระหว่างฝึกงานใน${DAY_NAMES[move.dayOfWeek]}`,
          detail: `${DAY_NAMES[move.dayOfWeek]} คาบ ${period.periodNo}`,
        });
      }
      if (group.maxEndPeriod != null && period.periodNo > group.maxEndPeriod) {
        conflicts.push({
          code: "GROUP_MAX_END_PERIOD",
          scheduleId: existing.id,
          message: `คาบที่ ${period.periodNo} เกินคาบเลิกเรียนสูงสุด (คาบ ${group.maxEndPeriod}) ของกลุ่มเรียน "${group.name}"`,
        });
      }
      const lock = state.lockedSlotByKey.get(`${gid}-${move.dayOfWeek}-${move.periodId}`);
      if (lock) {
        conflicts.push({
          code: "LOCKED_SLOT_CONFLICT",
          scheduleId: existing.id,
          message: `ชนคาบล็อก "${lock.label}" ของกลุ่มเรียน "${group.name}"`,
          detail: `${DAY_NAMES[move.dayOfWeek]} คาบ ${period.periodNo}`,
        });
      }
    }

    if (existing.teacherId !== null) {
      const teacher = state.teacherById.get(existing.teacherId);
      if (state.teacherBusySet.has(`${existing.teacherId}-${move.dayOfWeek}-${move.periodId}`)) {
        conflicts.push({
          code: "TEACHER_BUSY",
          scheduleId: existing.id,
          message: `ครู "${teacher?.name ?? existing.teacherId}" ไม่ว่างใน${DAY_NAMES[move.dayOfWeek]} คาบ ${period.periodNo}`,
        });
      }
    }
  }

  // Build resulting timetable with all moves applied simultaneously
  const resulting = state.schedules.map(s => {
    const move = moveMap.get(s.id);
    if (!move) return s;
    return {
      ...s,
      dayOfWeek: move.dayOfWeek,
      periodId: move.periodId,
      roomId: move.roomId,
    };
  });

  // Check room, group, teacher conflicts and teacher daily load in the resulting timetable
  const reportedPairs = new Set<string>();
  // เพิ่ม conflict เพียงครั้งเดียวโดยไม่สร้างรายการซ้ำ.
  const addConflictOnce = (key: string, conflict: ReplanConflict) => {
    if (reportedPairs.has(key)) return;
    reportedPairs.add(key);
    conflicts.push(conflict);
  };

  for (const move of moves) {
    const moved = resulting.find(s => s.id === move.scheduleId);
    if (!moved) continue;
    const period = state.periodById.get(moved.periodId);
    const room = state.roomById.get(moved.roomId);
    const slotDetail = `${DAY_NAMES[moved.dayOfWeek]} คาบ ${period?.periodNo ?? moved.periodId}`;

    for (const other of resulting) {
      if (other.id === moved.id) continue;
      if (other.dayOfWeek !== moved.dayOfWeek || other.periodId !== moved.periodId) continue;

      const otherSubject = state.subjectById.get(other.subjectId);
      if (other.roomId === moved.roomId) {
        conflictingScheduleIds.add(other.id);
        addConflictOnce(`room:${moved.id}:${other.id}`, {
          code: "ROOM_CONFLICT",
          scheduleId: moved.id,
          conflictingScheduleId: other.id,
          message: `ห้องเรียน "${room?.name ?? moved.roomId}" ถูกใช้งานแล้วโดยวิชา "${otherSubject?.name ?? other.subjectId}"`,
          detail: slotDetail,
        });
      }

      const overlappingGroups = moved.groupIds.filter(gid => other.groupIds.includes(gid));
      if (overlappingGroups.length > 0) {
        conflictingScheduleIds.add(other.id);
        const names = overlappingGroups.map(gid => state.groupById.get(gid)?.name ?? String(gid)).join(", ");
        addConflictOnce(`group:${moved.id}:${other.id}`, {
          code: "GROUP_CONFLICT",
          scheduleId: moved.id,
          conflictingScheduleId: other.id,
          message: `กลุ่มเรียน "${names}" มีคาบเรียนวิชา "${otherSubject?.name ?? other.subjectId}" อยู่แล้ว`,
          detail: slotDetail,
        });
      }

      if (moved.teacherId !== null && other.teacherId === moved.teacherId) {
        conflictingScheduleIds.add(other.id);
        const teacher = state.teacherById.get(moved.teacherId);
        addConflictOnce(`teacher:${moved.id}:${other.id}`, {
          code: "TEACHER_CONFLICT",
          scheduleId: moved.id,
          conflictingScheduleId: other.id,
          message: `ครู "${teacher?.name ?? moved.teacherId}" สอนวิชา "${otherSubject?.name ?? other.subjectId}" อยู่แล้วในเวลานี้`,
          detail: slotDetail,
        });
      }
    }

    if (moved.teacherId !== null) {
      const teacher = state.teacherById.get(moved.teacherId);
      if (teacher) {
        const dayLoad = resulting.filter(s => s.teacherId === moved.teacherId && s.dayOfWeek === moved.dayOfWeek).length;
        if (dayLoad > teacher.maxPeriodsPerDay) {
          addConflictOnce(`teacher-load:${moved.teacherId}:${moved.dayOfWeek}`, {
            code: "TEACHER_DAILY_LIMIT",
            scheduleId: moved.id,
            message: `ครู "${teacher.name}" สอนเกินเพดานรายวัน (${dayLoad}/${teacher.maxPeriodsPerDay} คาบใน${DAY_NAMES[moved.dayOfWeek]})`,
          });
        }
      }
    }

    const movedSubject = state.subjectById.get(moved.subjectId);
    if (movedSubject) {
      const policy = evaluateSubjectRoomPolicy(movedSubject, state.rooms, state.roomRules);
      if (policy.requiredRooms.length > 0 && policy.conflicts.length === 0) {
        const usedAfter = new Set(
          resulting
            .filter(s => s.subjectId === moved.subjectId && s.groupIds.some(gid => moved.groupIds.includes(gid)))
            .map(s => s.roomId),
        );
        const missingAfter = missingRequiredRooms(policy, usedAfter);
        if (missingAfter.length > 0) {
          addConflictOnce(`room-required:${moved.subjectId}:${moved.groupIds.join(",")}`, {
            code: "ROOM_RULE_VIOLATION",
            scheduleId: moved.id,
            message: `การย้ายนี้ทำให้วิชา "${movedSubject.name}" ไม่ได้ใช้ห้องที่บังคับ (${missingAfter.map(r => r.name).join(", ")})`,
            detail: slotDetail,
          });
        }
      }
    }
  }

  // Compute soft warnings (consecutive gaps > 2, non-paired subject > 2/day, split consecutive block, paired separate desync)
  const warnings: ReplanWarning[] = [];
  const warningKeys = new Set<string>();
  // เพิ่มคำเตือนในผล preview โดยหลีกเลี่ยงข้อความซ้ำ.
  const addWarning = (key: string, warning: ReplanWarning) => {
    if (warningKeys.has(key)) return;
    warningKeys.add(key);
    warnings.push(warning);
  };

  if (conflicts.length === 0) {
    const affectedGroupDays = new Set<string>();
    for (const move of moves) {
      const before = state.scheduleById.get(move.scheduleId)!;
      const after = resulting.find(s => s.id === move.scheduleId)!;
      const subject = state.subjectById.get(before.subjectId);

      for (const gid of before.groupIds) {
        affectedGroupDays.add(`${gid}:${before.dayOfWeek}`);
        affectedGroupDays.add(`${gid}:${after.dayOfWeek}`);

        // Daily subject ceiling (>2 periods/day for non-paired ordinary subject)
        if (subject && !subject.isCommon) {
          const subjectDayCount = resulting.filter(
            s => s.subjectId === before.subjectId && s.dayOfWeek === after.dayOfWeek && s.groupIds.includes(gid),
          ).length;
          if (subjectDayCount > 2) {
            const gName = state.groupById.get(gid)?.name ?? String(gid);
            addWarning(`daily-subj:${gid}:${subject.id}:${after.dayOfWeek}`, {
              code: "DAILY_SUBJECT_LIMIT",
              message: `กลุ่ม "${gName}" เรียนวิชา "${subject.name}" ${subjectDayCount} คาบใน${DAY_NAMES[after.dayOfWeek]} (เกินแนวทาง 2 คาบ/วัน)`,
            });
          }
        }

        // Consecutive double-block break detection
        const oldPeriod = state.periodById.get(before.periodId);
        const newPeriod = state.periodById.get(after.periodId);
        if (oldPeriod && newPeriod) {
          const hadAdjacentBefore = state.schedules.some(other => {
            if (other.id === before.id || other.subjectId !== before.subjectId || other.dayOfWeek !== before.dayOfWeek) {
              return false;
            }
            if (!other.groupIds.includes(gid)) return false;
            const op = state.periodById.get(other.periodId);
            return op ? areAdjacentPeriods(oldPeriod, op) : false;
          });
          const hasAdjacentAfter = resulting.some(other => {
            if (other.id === after.id || other.subjectId !== after.subjectId || other.dayOfWeek !== after.dayOfWeek) {
              return false;
            }
            if (!other.groupIds.includes(gid)) return false;
            const op = state.periodById.get(other.periodId);
            return op ? areAdjacentPeriods(newPeriod, op) : false;
          });
          if (hadAdjacentBefore && !hasAdjacentAfter) {
            const gName = state.groupById.get(gid)?.name ?? String(gid);
            addWarning(`block-split:${before.id}:${gid}`, {
              code: "CONSECUTIVE_BLOCK_SPLIT",
              message: `การย้ายนี้แยกคาบต่อเนื่องของวิชา "${subject?.name ?? before.subjectId}" (กลุ่ม "${gName}") ออกจากกัน`,
            });
          }
        }
      }

      // Paired SEPARATE_ROOMS common subject sync warning
      if (subject?.isCommon && subject.pairedMode === "SEPARATE_ROOMS") {
        const group = state.groupById.get(before.classGroupId);
        if (group?.pairKey) {
          const mate = Array.from(state.groupById.values()).find(
            g => g.id !== group.id && g.year === group.year && g.pairKey === group.pairKey,
          );
          if (mate) {
            // เลือกคาบที่ตรงกับช่วงหรือเงื่อนไขของแผนจัดตารางใหม่.
            const slotsFor = (gid: number) =>
              resulting
                .filter(s => s.subjectId === subject.id && s.groupIds.includes(gid))
                .map(s => `${s.dayOfWeek}-${s.periodId}`)
                .sort()
                .join(",");
            if (slotsFor(group.id) !== slotsFor(mate.id)) {
              addWarning(`paired:${group.pairKey}:${subject.id}`, {
                code: "PAIRED_SLOT_MISMATCH",
                message: `วิชาสามัญคู่ "${subject.name}" ของกลุ่มคู่ "${group.name}" และ "${mate.name}" จะไม่ตรงคาบกันหลังย้าย`,
              });
            }
          }
        }
      }
    }

    // Gap > 2 check (matching app/api/validate/validation.ts Check 3)
    for (const pairKey of affectedGroupDays) {
      const [gidStr, dayStr] = pairKey.split(":");
      const gid = Number(gidStr);
      const day = Number(dayStr);
      const group = state.groupById.get(gid);
      if (!group || noClassroomTimetable(group) || isWeeklyClosed(group, day)) continue;

      const occupied = new Set<number>();
      for (const s of resulting) {
        if (s.dayOfWeek === day && s.groupIds.includes(gid)) occupied.add(s.periodId);
      }
      for (const p of state.nonLunchPeriods) {
        if (state.lockedSlotByKey.has(`${gid}-${day}-${p.id}`)) occupied.add(p.id);
      }

      let maxGap = 0;
      let curGap = 0;
      let started = false;
      for (const p of state.nonLunchPeriods) {
        if (occupied.has(p.id)) {
          started = true;
          if (curGap > maxGap) maxGap = curGap;
          curGap = 0;
        } else if (started) {
          curGap++;
        }
      }
      if (maxGap > 2) {
        addWarning(`gap:${gid}:${day}`, {
          code: "LONG_GAP",
          message: `กลุ่มเรียน "${group.name}" จะมีคาบว่างติดกัน ${maxGap} คาบใน${DAY_NAMES[day]}`,
        });
      }
    }
  }

  return {
    ok: conflicts.length === 0,
    conflicts,
    warnings,
    conflictingScheduleIds,
  };
}

// เมื่อย้ายตรง ๆ ชนคาบ จะค้นหาชุดการขยับคาบที่เกี่ยวข้องเพื่อเปิดตำแหน่งเป้าหมาย
function generateAlternatives(
  state: LoadedWorkspaceState,
  sourceId: number,
  targetDay: number,
  targetPeriodId: number,
  targetRoomId: number,
  directConflictIds: Set<number>,
): ReplanPlan[] {
  const source = state.scheduleById.get(sourceId);
  if (!source) return [];
  const sourceSubject = state.subjectById.get(source.subjectId);
  if (source.isLocked || sourceSubject?.subjectType === "INTERNSHIP") {
    return [];
  }

  const plans: Array<ReplanPlan & { priority: number; warningCount: number }> = [];
  const seenKeys = new Set<string>();
  // สร้าง key มาตรฐานของแผนเพื่อเปรียบเทียบหรือขจัดแผนซ้ำ.
  const planKey = (moves: ReplanMoveInput[]) =>
    moves
      .map(m => `${m.scheduleId}:${m.dayOfWeek}:${m.periodId}:${m.roomId}`)
      .sort()
      .join("|");

  // เพิ่มแผนย้ายที่ผ่านเงื่อนไขเข้า candidate set.
  const addCandidate = (
    strategy: ReplanPlanStrategy,
    priority: number,
    summary: string,
    moves: ReplanMoveInput[],
    warnings: ReplanWarning[],
  ) => {
    const key = planKey(moves);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    plans.push({
      planId: `${strategy.toLowerCase()}-${plans.length + 1}`,
      strategy,
      summary,
      moves,
      affectedSchedules: describeAffectedSchedules(state, moves, sourceId),
      warnings,
      priority,
      warningCount: warnings.length,
    });
  };

  // Priority 1: ALTERNATE_ROOM — same requested (day, period), different free room
  const targetPeriod = state.periodById.get(targetPeriodId);
  if (targetPeriod && !targetPeriod.isLunch) {
    let altRoomsAdded = 0;
    for (const room of state.rooms) {
      if (room.id === targetRoomId) continue;
      if (source.dayOfWeek === targetDay && source.periodId === targetPeriodId && source.roomId === room.id) continue;
      const candidate: ReplanMoveInput[] = [{ scheduleId: sourceId, dayOfWeek: targetDay, periodId: targetPeriodId, roomId: room.id }];
      const evalRes = evaluateMoveBatch(state, candidate);
      if (evalRes.ok) {
        addCandidate(
          "ALTERNATE_ROOM",
          1,
          `ใช้เวลาเดิม (${DAY_NAMES[targetDay]} คาบ ${targetPeriod.periodNo}) แต่เปลี่ยนเป็นห้อง ${room.name}`,
          candidate,
          evalRes.warnings,
        );
        altRoomsAdded++;
        if (altRoomsAdded >= 3) break;
      }
    }
  }

  // Priority 2: ALTERNATE_SLOT — different free (day, period), preferring same room & same day first
  const orderedDays = [targetDay, ...DAYS.filter(d => d !== targetDay)];
  const orderedRooms = [
    ...state.rooms.filter(r => r.id === targetRoomId),
    ...state.rooms.filter(r => r.id === source.roomId && r.id !== targetRoomId),
    ...state.rooms.filter(r => r.id !== targetRoomId && r.id !== source.roomId),
  ];

  const slotCandidates: Array<{ moves: ReplanMoveInput[]; warnings: ReplanWarning[]; summary: string; score: number }> = [];
  for (const day of orderedDays) {
    for (const period of state.nonLunchPeriods) {
      if (day === targetDay && period.id === targetPeriodId) continue;
      for (const room of orderedRooms) {
        if (day === source.dayOfWeek && period.id === source.periodId && room.id === source.roomId) continue;
        const candidate: ReplanMoveInput[] = [{ scheduleId: sourceId, dayOfWeek: day, periodId: period.id, roomId: room.id }];
        const evalRes = evaluateMoveBatch(state, candidate);
        if (evalRes.ok) {
          const score =
            (evalRes.warnings.length * 100) +
            (day === targetDay ? 0 : 10) +
            (room.id === targetRoomId ? 0 : room.id === source.roomId ? 2 : 5);
          slotCandidates.push({
            moves: candidate,
            warnings: evalRes.warnings,
            summary: `ย้ายไป${DAY_NAMES[day]} คาบ ${period.periodNo} ห้อง ${room.name} (ไม่ต้องขยับคาบอื่น)`,
            score,
          });
          // Only take the best room per (day, period) to keep alternatives diverse
          break;
        }
      }
      if (slotCandidates.length >= 20) break;
    }
    if (slotCandidates.length >= 20) break;
  }
  slotCandidates.sort((a, b) => a.score - b.score);
  for (const item of slotCandidates.slice(0, 5)) {
    addCandidate("ALTERNATE_SLOT", 2, item.summary, item.moves, item.warnings);
  }

  // Priority 3: SWAP / SHIFT — displace unlocked conflicting schedule(s) at the requested target slot
  const blockers = Array.from(directConflictIds)
    .map(id => state.scheduleById.get(id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));

  if (
    targetPeriod &&
    !targetPeriod.isLunch &&
    blockers.length > 0 &&
    blockers.length <= 2 &&
    blockers.every(b => !b.isLocked && state.subjectById.get(b.subjectId)?.subjectType !== "INTERNSHIP")
  ) {
    // 3a. Direct SWAP when there is exactly 1 blocker
    if (blockers.length === 1) {
      const b = blockers[0];
      const swapRooms = [
        ...state.rooms.filter(r => r.id === source.roomId),
        ...state.rooms.filter(r => r.id === b.roomId && r.id !== source.roomId),
        ...state.rooms.filter(r => r.id !== source.roomId && r.id !== b.roomId),
      ];
      for (const bRoom of swapRooms) {
        const swapMoves: ReplanMoveInput[] = [
          { scheduleId: sourceId, dayOfWeek: targetDay, periodId: targetPeriodId, roomId: targetRoomId },
          { scheduleId: b.id, dayOfWeek: source.dayOfWeek, periodId: source.periodId, roomId: bRoom.id },
        ];
        const evalRes = evaluateMoveBatch(state, swapMoves);
        if (evalRes.ok) {
          const bSubj = state.subjectById.get(b.subjectId)?.name ?? String(b.subjectId);
          addCandidate(
            "SWAP",
            3,
            `สลับคาบกับวิชา "${bSubj}" (ขยับ 2 คาบ)`,
            swapMoves,
            evalRes.warnings,
          );
          break;
        }
      }
    }

    // 3b. SHIFT: place source at requested target and relocate blocker(s) to free slots
    const shiftMoves: ReplanMoveInput[] = [
      { scheduleId: sourceId, dayOfWeek: targetDay, periodId: targetPeriodId, roomId: targetRoomId },
    ];
    let shiftPossible = true;

    for (const blocker of blockers) {
      let bestMove: ReplanMoveInput | null = null;
      let bestScore = Infinity;

      const blockerRooms = [
        ...state.rooms.filter(r => r.id === blocker.roomId),
        ...state.rooms.filter(r => r.id !== blocker.roomId),
      ];
      const blockerDays = [blocker.dayOfWeek, ...DAYS.filter(d => d !== blocker.dayOfWeek)];

      for (const day of blockerDays) {
        for (const period of state.nonLunchPeriods) {
          if (day === targetDay && period.id === targetPeriodId) continue;
          if (day === blocker.dayOfWeek && period.id === blocker.periodId) continue;
          for (const room of blockerRooms) {
            const candidateBatch = [
              ...shiftMoves,
              { scheduleId: blocker.id, dayOfWeek: day, periodId: period.id, roomId: room.id },
            ];
            const evalRes = evaluateMoveBatch(state, candidateBatch);
            // If we haven't placed remaining blockers yet, allow conflicts ONLY with remaining unplaced blockers
            const remainingBlockerIds = new Set(blockers.slice(shiftMoves.length).map(x => x.id));
            const onlyRemaining =
              evalRes.ok ||
              (evalRes.conflicts.every(
                c => c.conflictingScheduleId !== undefined && remainingBlockerIds.has(c.conflictingScheduleId),
              ));
            if (onlyRemaining) {
              const score =
                evalRes.warnings.length * 100 +
                (day === blocker.dayOfWeek ? 0 : 10) +
                (room.id === blocker.roomId ? 0 : 5);
              if (score < bestScore) {
                bestScore = score;
                bestMove = { scheduleId: blocker.id, dayOfWeek: day, periodId: period.id, roomId: room.id };
              }
              break;
            }
          }
          if (bestScore === 0) break;
        }
        if (bestScore === 0) break;
      }

      if (!bestMove) {
        shiftPossible = false;
        break;
      }
      shiftMoves.push(bestMove);
    }

    if (shiftPossible && shiftMoves.length === blockers.length + 1) {
      const finalEval = evaluateMoveBatch(state, shiftMoves);
      if (finalEval.ok) {
        addCandidate(
          "SHIFT",
          4,
          `ย้ายลงตำแหน่งที่เลือกและขยับคาบที่ชนออก ${blockers.length} คาบ (รวม ${shiftMoves.length} คาบ)`,
          shiftMoves,
          finalEval.warnings,
        );
      }
    }
  }

  plans.sort((a, b) => a.priority - b.priority || a.warningCount - b.warningCount);
  return plans.slice(0, 8).map(({ priority: _p, warningCount: _w, ...plan }, index) => ({
    ...plan,
    planId: `${plan.strategy.toLowerCase()}-${index + 1}`,
  }));
}

// จำลองการย้ายโดยไม่บันทึกฐานข้อมูล ส่ง conflict แผนตรง/ทางเลือก และ stateHash ให้หน้าจอใช้ยืนยัน
export async function previewScheduleMove(
  root: PrismaClient,
  workspaceId: number,
  params: {
    scheduleId: number;
    targetDayOfWeek: number;
    targetPeriodId: number;
    targetRoomId: number;
  },
) {
  return root.$transaction(async tx => {
    const targetSchedule = await tx.schedule.findFirst({
      where: { workspaceId, id: params.scheduleId },
      select: { termId: true },
    });
    if (!targetSchedule) {
      throw new ReplanError(404, "SCHEDULE_NOT_FOUND", "ไม่พบคาบเรียนที่ต้องการย้ายในชุดงานนี้");
    }
    const state = await loadWorkspaceState(tx, workspaceId, targetSchedule.termId ?? null);
    const source = state.scheduleById.get(params.scheduleId);
    if (!source) {
      throw new ReplanError(404, "SCHEDULE_NOT_FOUND", "ไม่พบคาบเรียนที่ต้องการย้ายในชุดงานนี้");
    }
    if (!DAYS.includes(params.targetDayOfWeek)) {
      throw new ReplanError(400, "INVALID_TARGET", "วันที่ปลายทางไม่ถูกต้อง (ต้องเป็นวันจันทร์–ศุกร์)");
    }
    const targetPeriod = state.periodById.get(params.targetPeriodId);
    const targetRoom = state.roomById.get(params.targetRoomId);
    if (!targetPeriod || !targetRoom) {
      throw new ReplanError(400, "INVALID_TARGET", "ไม่พบคาบเรียนหรือห้องเรียนปลายทางในชุดงานนี้");
    }
    if (
      source.dayOfWeek === params.targetDayOfWeek &&
      source.periodId === params.targetPeriodId &&
      source.roomId === params.targetRoomId
    ) {
      throw new ReplanError(400, "NO_CHANGE", "ตำแหน่งปลายทางเหมือนตำแหน่งเดิม");
    }

    const directMoves: ReplanMoveInput[] = [
      {
        scheduleId: source.id,
        dayOfWeek: params.targetDayOfWeek,
        periodId: params.targetPeriodId,
        roomId: params.targetRoomId,
      },
    ];
    const directEval = evaluateMoveBatch(state, directMoves);
    const sourceSubject = state.subjectById.get(source.subjectId);
    const sourceTeacher = source.teacherId !== null ? state.teacherById.get(source.teacherId) : null;

    const directPlan: ReplanPlan | null = directEval.ok
      ? {
          planId: "direct-1",
          strategy: "DIRECT",
          summary: `ย้ายวิชา "${sourceSubject?.name ?? source.subjectId}" ไป${DAY_NAMES[params.targetDayOfWeek]} คาบ ${targetPeriod.periodNo} ห้อง ${targetRoom.name}`,
          moves: directMoves,
          affectedSchedules: describeAffectedSchedules(state, directMoves, source.id),
          warnings: directEval.warnings,
        }
      : null;

    const alternatives = directEval.ok
      ? []
      : generateAlternatives(
          state,
          source.id,
          params.targetDayOfWeek,
          params.targetPeriodId,
          params.targetRoomId,
          directEval.conflictingScheduleIds,
        );

    const status = directEval.ok ? "READY" : alternatives.length > 0 ? "CONFLICT" : "BLOCKED";

    return {
      workspaceId,
      status,
      canApplyDirect: directEval.ok,
      stateHash: state.stateHash,
      activePublishedVersionId: state.activePublishedVersionId,
      source: {
        scheduleId: source.id,
        subjectId: source.subjectId,
        subjectCode: sourceSubject?.code ?? "",
        subjectName: sourceSubject?.name ?? "",
        teacherId: source.teacherId,
        teacherName: sourceTeacher?.name ?? null,
        isLocked: source.isLocked,
        groups: source.groupIds.map(gid => {
          const g = state.groupById.get(gid);
          return { id: gid, name: g?.name ?? String(gid), year: g?.year ?? 0 };
        }),
        current: makeSlotSnapshot(state, source.dayOfWeek, source.periodId, source.roomId),
      },
      requestedTarget: makeSlotSnapshot(state, params.targetDayOfWeek, params.targetPeriodId, params.targetRoomId),
      conflicts: directEval.conflicts,
      directPlan,
      alternatives,
    };
  });
}

// เรียงและ normalize รายการย้ายเพื่อให้ชุดการย้ายเทียบกันได้.
function canonicalMovesKey(moves: ReplanMoveInput[]): string {
  return JSON.stringify(
    [...moves]
      .sort((a, b) => a.scheduleId - b.scheduleId)
      .map(m => [m.scheduleId, m.dayOfWeek, m.periodId, m.roomId]),
  );
}

// ตรวจว่า error เป็นการชน lock ชั่วคราวที่ลองใหม่ได้หรือไม่.
function isTransientLockError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && (error.code === "P2034" || error.code === "P2028")) return true;
  if ("message" in error && typeof error.message === "string") {
    const msg = error.message.toLowerCase();
    return msg.includes("database is locked") || msg.includes("sqlite_busy") || msg.includes("write conflict");
  }
  return false;
}

// ยืนยันการย้ายใน transaction: ตรวจ idempotency/hash และกฎปัจจุบัน, ปรับคาบ, แล้วสร้างฉบับร่างพร้อมประวัติ
export async function confirmScheduleReplan(
  root: PrismaClient,
  workspaceId: number,
  actor: PublicationActor,
  params: {
    expectedStateHash: string;
    moves: ReplanMoveInput[];
    idempotencyKey?: string;
    changeSummary?: string | null;
  },
) {
  const normalizedMoves = params.moves;
  const movesSignature = canonicalMovesKey(normalizedMoves);
  const idempotencyKey = params.idempotencyKey?.trim() || undefined;

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await root.$transaction(async tx => {
        // Acquire SQLite write lock immediately so concurrent confirm requests serialize cleanly.
        await tx.$executeRaw`UPDATE Workspace SET id = id WHERE id = ${workspaceId}`;

        // 1. Idempotency check: repeated confirm with same idempotencyKey must not create duplicate draft/audit
        if (idempotencyKey) {
          const recentAudits = await tx.auditEvent.findMany({
            where: {
              workspaceId,
              action: "VERSION_DRAFT_CREATED",
              details: { contains: idempotencyKey },
            },
            orderBy: { id: "desc" },
            take: 10,
            select: { id: true, targetVersionId: true, sourceVersionId: true, details: true },
          });
          for (const event of recentAudits) {
            if (!event.details) continue;
            try {
              const parsed = JSON.parse(event.details) as Record<string, unknown>;
              if (parsed.kind === "SCHEDULE_REPLAN" && parsed.idempotencyKey === idempotencyKey) {
                if (parsed.movesSignature !== movesSignature) {
                  throw new ReplanError(
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    "รหัสยืนยันซ้ำ (idempotencyKey) ถูกใช้กับรายการย้ายคาบอื่นไปแล้ว",
                  );
                }
                const existingVersion = event.targetVersionId
                  ? await tx.scheduleVersion.findUnique({
                      where: { id: event.targetVersionId },
                      select: { id: true, versionNo: true, contentHash: true, changeSummary: true },
                    })
                  : null;
                return {
                  ok: true as const,
                  idempotentReplay: true,
                  workspaceId,
                  stateHash: typeof parsed.resultingStateHash === "string" ? parsed.resultingStateHash : null,
                  activePublishedVersionId: event.sourceVersionId ?? null,
                  auditEventId: event.id,
                  version: existingVersion
                    ? { ...existingVersion, status: "DRAFT" as const }
                    : null,
                  affectedSchedules: Array.isArray(parsed.affectedSchedules) ? parsed.affectedSchedules : [],
                  warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
                };
              }
            } catch (err) {
              if (err instanceof ReplanError) throw err;
            }
          }
        }

        // 2. Determine target term from the primary schedule & load term-scoped fresh state
        const primaryScheduleRow = await tx.schedule.findFirst({
          where: { workspaceId, id: normalizedMoves[0].scheduleId },
          select: { termId: true },
        });
        if (!primaryScheduleRow) {
          throw new ReplanError(404, "SCHEDULE_NOT_FOUND", "ไม่พบคาบเรียนที่ต้องการย้ายในชุดงานนี้");
        }
        const targetTermId = primaryScheduleRow.termId ?? null;
        const state = await loadWorkspaceState(tx, workspaceId, targetTermId);
        if (state.stateHash !== params.expectedStateHash) {
          throw new ReplanError(
            409,
            "STALE_STATE",
            "ตารางหรือกฎการเรียนมีการเปลี่ยนแปลงหลังการดูผล กรุณากดดูผลก่อนย้ายใหม่อีกครั้ง",
            { currentStateHash: state.stateHash },
          );
        }

        // 3. Reject no-op moves
        for (const move of normalizedMoves) {
          const existing = state.scheduleById.get(move.scheduleId);
          if (!existing) {
            throw new ReplanError(404, "SCHEDULE_NOT_FOUND", "ไม่พบคาบเรียนที่ต้องการย้ายในชุดงานนี้");
          }
          if (
            existing.dayOfWeek === move.dayOfWeek &&
            existing.periodId === move.periodId &&
            existing.roomId === move.roomId
          ) {
            throw new ReplanError(400, "NO_CHANGE", "พบรายการที่ตำแหน่งปลายทางเหมือนตำแหน่งเดิม");
          }
        }

        // 4. Re-validate all requested moves from scratch against live DB state
        const evalRes = evaluateMoveBatch(state, normalizedMoves);
        if (!evalRes.ok) {
          throw new ReplanError(
            422,
            "REPLAN_INVALID",
            "ไม่สามารถยืนยันการย้ายคาบได้เนื่องจากขัดต่อกฎปัจจุบัน",
            { conflicts: evalRes.conflicts },
          );
        }

        const affectedSchedules = describeAffectedSchedules(state, normalizedMoves, normalizedMoves[0].scheduleId);

        // 5. Two-phase atomic update so swaps (A <-> B) and chains (A -> B -> C) never trip SQLite per-statement UNIQUE indexes.
        // ScheduleGroup follows automatically via composite FK ON UPDATE CASCADE.
        for (const move of normalizedMoves) {
          await tx.schedule.update({
            where: { id: move.scheduleId },
            data: { dayOfWeek: -move.scheduleId },
          });
        }
        for (const move of normalizedMoves) {
          await tx.schedule.update({
            where: { id: move.scheduleId },
            data: {
              dayOfWeek: move.dayOfWeek,
              periodId: move.periodId,
              roomId: move.roomId,
            },
          });
        }

        // 6. Compute new stateHash and record Phase 6 draft ScheduleVersion + AuditEvent in the same transaction
        const updatedState = await loadWorkspaceState(tx, workspaceId, targetTermId);
        const primaryMove = affectedSchedules[0];
        const defaultSummary =
          affectedSchedules.length === 1
            ? `ย้ายคาบ ${primaryMove.subjectCode} (${primaryMove.groups.map(g => g.name).join(", ")}) → ${primaryMove.after.dayName} คาบ ${primaryMove.after.periodNo} ห้อง ${primaryMove.after.roomName}`
            : `ย้ายคาบ ${primaryMove.subjectCode} และขยับคาบที่เกี่ยวข้องรวม ${affectedSchedules.length} คาบ`;

        const draftResult = await createDraftVersionInTx(tx, workspaceId, actor, {
          changeSummary: params.changeSummary?.trim() || defaultSummary,
          termId: targetTermId,
          auditExtra: {
            kind: "SCHEDULE_REPLAN",
            idempotencyKey: idempotencyKey ?? null,
            movesSignature,
            expectedStateHash: params.expectedStateHash,
            resultingStateHash: updatedState.stateHash,
            movedCount: affectedSchedules.length,
            affectedSchedules,
            warnings: evalRes.warnings,
          },
        });

        return {
          ok: true as const,
          idempotentReplay: false,
          workspaceId,
          stateHash: updatedState.stateHash,
          activePublishedVersionId: draftResult.activePublishedVersionId,
          auditEventId: draftResult.auditEventId,
          version: draftResult.version,
          validation: draftResult.validation,
          affectedSchedules,
          warnings: evalRes.warnings,
        };
      }, { timeout: 30000 });
    } catch (error) {
      if (error instanceof ReplanError) throw error;
      if (isTransientLockError(error) && attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }

  throw new ReplanError(409, "CONCURRENT_MODIFICATION", "ระบบกำลังบันทึกคำขออื่นอยู่ กรุณาลองใหม่อีกครั้ง");
}
