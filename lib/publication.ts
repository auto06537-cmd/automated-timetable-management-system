// โมดูลนี้จัดการฉบับร่าง การเผยแพร่ และประวัติเวอร์ชัน.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { validateTimetable } from "@/app/api/validate/validation";
import type { WorkspaceQueries } from "./workspace-prisma";

export type PublicationActor = {
  kind: "admin" | "user";
  id: number;
};

export type VersionStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

// ระบุข้อผิดพลาดเฉพาะของขั้นตอนฉบับร่างและการเผยแพร่ตาราง
export class PublicationError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  // ผูก HTTP status, error code และรายละเอียดเข้ากับข้อผิดพลาดของ publication.
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "PublicationError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// สถานะคำนวณจากเวลาที่เผยแพร่และรหัสฉบับที่กำลังใช้งาน ไม่ได้เก็บเป็นค่าซ้ำในตาราง
export function deriveVersionStatus(
  version: { id: number; publishedAt: Date | null },
  activePublishedVersionId: number | null,
): VersionStatus {
  if (!version.publishedAt) return "DRAFT";
  return version.id === activePublishedVersionId ? "PUBLISHED" : "ARCHIVED";
}

type TxClient = Prisma.TransactionClient;

export type SnapshotEntryInput = {
  dayOfWeek: number;
  isLocked: boolean;
  periodId: number | null;
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectId: number | null;
  subjectCode: string;
  subjectName: string;
  roomId: number | null;
  roomName: string;
  teacherId: number | null;
  teacherCode: string | null;
  teacherName: string | null;
  primaryClassGroupId: number | null;
  primaryClassGroupName: string;
  groups: Array<{
    classGroupId: number | null;
    classGroupName: string;
    classGroupYear: number;
  }>;
};

// อ่านตารางปัจจุบันแล้วแปลงเป็นรายการ snapshot ที่เก็บชื่อและเวลาไว้ในฉบับเวอร์ชัน
export async function loadCurrentDraftEntries(
  tx: TxClient,
  workspaceId: number,
  termId?: number | null,
): Promise<SnapshotEntryInput[]> {
  const schedules = await tx.schedule.findMany({
    where: termId === undefined ? { workspaceId } : { workspaceId, termId },
    include: {
      classGroup: true,
      subject: true,
      room: true,
      period: true,
      teacher: true,
      groups: {
        include: { classGroup: true },
        orderBy: { classGroupId: "asc" },
      },
    },
    orderBy: [{ dayOfWeek: "asc" }, { period: { periodNo: "asc" } }, { id: "asc" }],
  });

  return schedules.map(s => {
    const groupMap = new Map<number, { classGroupId: number; classGroupName: string; classGroupYear: number }>();
    groupMap.set(s.classGroup.id, {
      classGroupId: s.classGroup.id,
      classGroupName: s.classGroup.name,
      classGroupYear: s.classGroup.year,
    });
    for (const link of s.groups) {
      groupMap.set(link.classGroup.id, {
        classGroupId: link.classGroup.id,
        classGroupName: link.classGroup.name,
        classGroupYear: link.classGroup.year,
      });
    }
    const groups = Array.from(groupMap.values()).sort(
      (a, b) => a.classGroupYear - b.classGroupYear || a.classGroupName.localeCompare(b.classGroupName) || a.classGroupId - b.classGroupId,
    );

    return {
      dayOfWeek: s.dayOfWeek,
      isLocked: s.isLocked,
      periodId: s.period.id,
      periodNo: s.period.periodNo,
      startTime: s.period.startTime,
      endTime: s.period.endTime,
      subjectId: s.subject.id,
      subjectCode: s.subject.code,
      subjectName: s.subject.name,
      roomId: s.room.id,
      roomName: s.room.name,
      teacherId: s.teacher?.id ?? null,
      teacherCode: s.teacher?.code ?? null,
      teacherName: s.teacher?.name ?? null,
      primaryClassGroupId: s.classGroup.id,
      primaryClassGroupName: s.classGroup.name,
      groups,
    };
  });
}

// เรียงข้อมูลให้เป็นรูปแบบคงที่ก่อนทำ SHA-256 เพื่อใช้ระบุเนื้อหาของตารางฉบับนี้
export function computeDraftFingerprint(entries: SnapshotEntryInput[]): string {
  const canonical = entries
    .map(e => ({
      d: e.dayOfWeek,
      l: e.isLocked,
      p: [e.periodId, e.periodNo, e.startTime, e.endTime],
      s: [e.subjectId, e.subjectCode, e.subjectName],
      r: [e.roomId, e.roomName],
      t: [e.teacherId, e.teacherCode, e.teacherName],
      g: e.groups.map(g => [g.classGroupId, g.classGroupName, g.classGroupYear]),
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export type MissingReferenceType = "teacher" | "room" | "subject" | "classGroup" | "period";

export type MissingReferenceDetail = {
  referenceType: MissingReferenceType;
  referenceId: number | null;
  label: string;
  message: string;
  detail: string;
};

export type PublicationValidationIssue = {
  type: "error" | "warning";
  message: string;
  detail?: string;
  code?: string;
  groupId?: number;
  subjectId?: number;
  scheduledPeriods?: number;
  requiredPeriods?: number;
  missingPeriods?: number;
  referenceType?: MissingReferenceType;
  referenceId?: number | null;
};

export type PublicationValidationResult = {
  issues: PublicationValidationIssue[];
  errors: number;
  warnings: number;
  valid: boolean;
  complete: boolean;
  missingPeriods: number;
  missingReferences: MissingReferenceDetail[];
  reconciliationWarnings: string[];
  publicationReadiness: {
    ready: boolean;
    blockers: string[];
  };
};

type ValidatableVersionEntry = {
  dayOfWeek: number;
  periodId: number | null;
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectId: number | null;
  subjectName: string;
  roomId: number | null;
  roomName: string;
  teacherId: number | null;
  teacherName: string | null;
  primaryClassGroupId: number | null;
  primaryClassGroupName: string;
  groups: Array<{
    classGroupId: number | null;
    classGroupName: string;
  }>;
};

// จัดรูปแบบวัน เวลา และชื่อกลุ่มเพื่อแสดงรายละเอียดคาบ.
function formatSlotDetail(slots: Set<string>): string {
  return Array.from(slots).join(", ");
}

// เทียบ snapshot กับข้อมูลและกฎปัจจุบัน เพื่อรายงานความครบถ้วน ข้อผิดพลาด คำเตือน และรายการอ้างอิงที่หายไป
export async function validateVersionEntriesAgainstCurrentRules(
  tx: TxClient,
  workspaceId: number,
  entries: ValidatableVersionEntry[],
  termId?: number | null,
): Promise<PublicationValidationResult> {
  const [teachers, rooms, rawSubjects, periods, classGroups, lockedSlots] = await Promise.all([
    tx.teacher.findMany({ where: { workspaceId }, select: { id: true, code: true, name: true } }),
    tx.room.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
    tx.subject.findMany({ where: { workspaceId }, include: { eligibleYears: true } }),
    tx.period.findMany({ where: { workspaceId }, orderBy: { periodNo: "asc" } }),
    tx.classGroup.findMany({
      where: { workspaceId },
      orderBy: [{ year: "asc" }, { name: "asc" }, { id: "asc" }],
      include: { subjectRequirements: true },
    }),
    tx.lockedSlot.findMany({ where: termId === undefined ? { workspaceId } : { workspaceId, termId } }),
  ]);

  let subjects = rawSubjects;
  if (termId !== undefined && termId !== null) {
    try {
      const termOfferings = await tx.subjectOffering.findMany({ where: { workspaceId, termId } });
      if (termOfferings.length > 0) {
        const bySubject = new Map<number, typeof termOfferings>();
        for (const off of termOfferings) {
          const list = bySubject.get(off.subjectId) ?? [];
          list.push(off);
          bySubject.set(off.subjectId, list);
        }
        subjects = rawSubjects
          .filter(s => bySubject.has(s.id))
          .map(s => {
            const offs = bySubject.get(s.id)!;
            const overrideType = offs.every(o => o.subjectType === "INTERNSHIP") ? "INTERNSHIP" : s.subjectType;
            const overridePeriods = offs[0]?.periodsPerWeek ?? s.periodsPerWeek;
            return {
              ...s,
              subjectType: overrideType,
              periodsPerWeek: overridePeriods,
              eligibleYears: offs.map(o => ({ id: o.id, workspaceId: o.workspaceId, subjectId: s.id, year: o.year })),
            };
          });
      }
    } catch {
      subjects = rawSubjects;
    }
  }

  const teacherMap = new Map(teachers.map(t => [t.id, t]));
  const roomMap = new Map(rooms.map(r => [r.id, r]));
  const subjectMap = new Map(subjects.map(s => [s.id, s]));
  const periodMap = new Map(periods.map(p => [p.id, p]));
  const groupMap = new Map(classGroups.map(g => [g.id, g]));

  const missingRefMap = new Map<
    string,
    {
      referenceType: MissingReferenceType;
      referenceId: number | null;
      label: string;
      message: string;
      slots: Set<string>;
      code: "MISSING_REFERENCE" | "LUNCH_PERIOD_CONFLICT";
    }
  >();

  // เพิ่มข้อสังเกตเมื่อ snapshot อ้างถึงข้อมูลที่ไม่มีอยู่แล้ว.
  const recordRefIssue = (
    key: string,
    referenceType: MissingReferenceType,
    referenceId: number | null,
    label: string,
    message: string,
    slotLabel: string,
    code: "MISSING_REFERENCE" | "LUNCH_PERIOD_CONFLICT" = "MISSING_REFERENCE",
  ) => {
    const existing = missingRefMap.get(key);
    if (existing) {
      existing.slots.add(slotLabel);
      return;
    }
    missingRefMap.set(key, {
      referenceType,
      referenceId,
      label,
      message,
      slots: new Set([slotLabel]),
      code,
    });
  };

  for (const e of entries) {
    const slotLabel = `วันที่ ${e.dayOfWeek} คาบ ${e.periodNo}`;
    if (e.teacherId !== null && !teacherMap.has(e.teacherId)) {
      const label = e.teacherName ?? String(e.teacherId);
      recordRefIssue(
        `teacher:${e.teacherId}`,
        "teacher",
        e.teacherId,
        label,
        `ไม่พบครูเดิม "${label}" ในข้อมูลปัจจุบัน`,
        slotLabel,
      );
    }
    if (e.roomId === null || !roomMap.has(e.roomId)) {
      recordRefIssue(
        `room:${e.roomId ?? e.roomName}`,
        "room",
        e.roomId,
        e.roomName,
        `ไม่พบห้องเรียนเดิม "${e.roomName}" ในข้อมูลปัจจุบัน`,
        slotLabel,
      );
    }
    if (e.subjectId === null || !subjectMap.has(e.subjectId)) {
      recordRefIssue(
        `subject:${e.subjectId ?? e.subjectName}`,
        "subject",
        e.subjectId,
        e.subjectName,
        `ไม่พบรายวิชาเดิม "${e.subjectName}" ในข้อมูลปัจจุบัน`,
        slotLabel,
      );
    }
    if (e.periodId === null || !periodMap.has(e.periodId)) {
      const label = `คาบ ${e.periodNo} (${e.startTime}-${e.endTime})`;
      recordRefIssue(
        `period:${e.periodId ?? `${e.periodNo}:${e.startTime}-${e.endTime}`}`,
        "period",
        e.periodId,
        label,
        `ไม่พบคาบเรียนเดิมที่ ${e.periodNo} (${e.startTime}-${e.endTime}) ในข้อมูลปัจจุบัน`,
        slotLabel,
      );
    } else if (periodMap.get(e.periodId)!.isLunch) {
      const livePeriod = periodMap.get(e.periodId)!;
      const label = `คาบ ${livePeriod.periodNo} (${livePeriod.startTime}-${livePeriod.endTime})`;
      recordRefIssue(
        `period-lunch:${e.periodId}`,
        "period",
        e.periodId,
        label,
        `คาบเรียนเดิมที่ ${livePeriod.periodNo} (${livePeriod.startTime}-${livePeriod.endTime}) ปัจจุบันถูกตั้งเป็นคาบพักกลางวัน`,
        slotLabel,
        "LUNCH_PERIOD_CONFLICT",
      );
    }

    const entryGroups = e.groups.length > 0
      ? e.groups
      : [{ classGroupId: e.primaryClassGroupId, classGroupName: e.primaryClassGroupName }];
    const checkedGroupIds = new Set<number>();
    for (const g of entryGroups) {
      if (g.classGroupId !== null) checkedGroupIds.add(g.classGroupId);
      if (g.classGroupId === null || !groupMap.has(g.classGroupId)) {
        recordRefIssue(
          `classGroup:${g.classGroupId ?? g.classGroupName}`,
          "classGroup",
          g.classGroupId,
          g.classGroupName,
          `ไม่พบกลุ่มเรียนเดิม "${g.classGroupName}" ในข้อมูลปัจจุบัน`,
          slotLabel,
        );
      }
    }
    if (
      e.primaryClassGroupId !== null &&
      !checkedGroupIds.has(e.primaryClassGroupId) &&
      !groupMap.has(e.primaryClassGroupId)
    ) {
      recordRefIssue(
        `classGroup:${e.primaryClassGroupId}`,
        "classGroup",
        e.primaryClassGroupId,
        e.primaryClassGroupName,
        `ไม่พบกลุ่มเรียนเดิม "${e.primaryClassGroupName}" ในข้อมูลปัจจุบัน`,
        slotLabel,
      );
    }
  }

  // Map snapshot entries into the exact shape consumed by the shared validateTimetable engine.
  const syntheticRoomIds = new Map<string, number>();
  let nextSyntheticRoomId = -100000;
  const syntheticSchedules = entries.map((e, idx) => {
    const periodId = e.periodId ?? -(10000 + e.periodNo);
    let roomId = e.roomId;
    if (roomId === null) {
      roomId = syntheticRoomIds.get(e.roomName) ?? nextSyntheticRoomId--;
      syntheticRoomIds.set(e.roomName, roomId);
    }
    const primaryGroupId = e.primaryClassGroupId ?? e.groups[0]?.classGroupId ?? -(200000 + idx);
    const liveRoom = e.roomId !== null ? roomMap.get(e.roomId) : undefined;
    const livePeriod = e.periodId !== null ? periodMap.get(e.periodId) : undefined;
    const liveTeacher = e.teacherId !== null ? teacherMap.get(e.teacherId) : undefined;
    const livePrimaryGroup = groupMap.get(primaryGroupId);

    const groups = e.groups.map((g, gIdx) => {
      const gid = g.classGroupId ?? -(300000 + idx * 100 + gIdx);
      const liveG = g.classGroupId !== null ? groupMap.get(g.classGroupId) : undefined;
      return {
        classGroupId: gid,
        classGroup: {
          id: gid,
          name: liveG?.name ?? g.classGroupName,
        },
      };
    });

    return {
      id: -(idx + 1),
      workspaceId,
      dayOfWeek: e.dayOfWeek,
      periodId,
      roomId,
      teacherId: e.teacherId,
      subjectId: e.subjectId ?? -1,
      classGroupId: primaryGroupId,
      room: { name: liveRoom?.name ?? e.roomName },
      period: { id: periodId, periodNo: livePeriod?.periodNo ?? e.periodNo },
      teacher: e.teacherId !== null ? { name: liveTeacher?.name ?? e.teacherName ?? String(e.teacherId) } : null,
      classGroup: { id: primaryGroupId, name: livePrimaryGroup?.name ?? e.primaryClassGroupName },
      groups,
    };
  });

  const nonLunchPeriods = periods.filter(p => !p.isLunch);
  const virtualClient = {
    schedule: { findMany: async () => syntheticSchedules },
    subject: { findMany: async () => subjects },
    classGroup: { findMany: async () => classGroups },
    period: {
      findMany: async (args?: { where?: { isLunch?: boolean } }) =>
        args?.where?.isLunch === false ? nonLunchPeriods : periods,
    },
    lockedSlot: {
      findMany: async (args?: { where?: { classGroupId?: { in?: number[] } } }) => {
        const ids = args?.where?.classGroupId?.in;
        if (!ids) return lockedSlots;
        const allowed = new Set(ids);
        return lockedSlots.filter(l => allowed.has(l.classGroupId));
      },
    },
  } as unknown as Pick<WorkspaceQueries, "schedule" | "subject" | "classGroup" | "period" | "lockedSlot">;

  const baseValidation = await validateTimetable(virtualClient);
  if (!baseValidation || !("publicationReadiness" in baseValidation)) {
    throw new PublicationError(500, "VALIDATION_UNAVAILABLE", "ไม่สามารถตรวจตารางได้ในขณะนี้");
  }

  const missingReferences: MissingReferenceDetail[] = [];
  const referenceIssues: PublicationValidationIssue[] = [];
  for (const item of missingRefMap.values()) {
    const detail = formatSlotDetail(item.slots);
    if (item.code === "MISSING_REFERENCE") {
      missingReferences.push({
        referenceType: item.referenceType,
        referenceId: item.referenceId,
        label: item.label,
        message: item.message,
        detail,
      });
    }
    referenceIssues.push({
      type: "error",
      code: item.code,
      referenceType: item.referenceType,
      referenceId: item.referenceId,
      message: item.message,
      detail,
    });
  }

  const issues: PublicationValidationIssue[] = [...referenceIssues, ...baseValidation.issues];
  const errors = issues.filter(i => i.type === "error").length;
  const warnings = issues.filter(i => i.type === "warning").length;
  const missingPeriods = baseValidation.missingPeriods;
  const valid = errors === 0;
  const complete = missingPeriods === 0;

  const blockers: string[] = [];
  if (entries.length === 0) blockers.push("EMPTY_TIMETABLE");
  if (!valid) blockers.push("VALIDATION_ERRORS");
  if (missingReferences.length > 0) blockers.push("MISSING_REFERENCES");
  if (!complete) blockers.push("MISSING_PERIODS");

  return {
    issues,
    errors,
    warnings,
    valid,
    complete,
    missingPeriods,
    missingReferences,
    reconciliationWarnings: Array.from(missingRefMap.values()).map(item => item.message),
    publicationReadiness: {
      ready: blockers.length === 0,
      blockers,
    },
  };
}

// สร้างข้อมูลผู้กระทำที่แนบกับประวัติ publication หรือ audit event.
function actorFields(actor: PublicationActor, prefix: "createdBy" | "publishedBy" | "actor") {
  if (actor.kind === "user") {
    return { [`${prefix}UserId`]: actor.id, [`${prefix}AdminId`]: null };
  }
  return { [`${prefix}UserId`]: null, [`${prefix}AdminId`]: actor.id };
}

// ตรวจว่า error มาจากข้อจำกัด unique ของฐานข้อมูลหรือไม่.
function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2002") return true;
  if ("message" in error && typeof error.message === "string" && error.message.includes("UNIQUE constraint failed")) {
    return true;
  }
  return false;
}

// เลือกเลขเวอร์ชันถัดไปจากเวอร์ชันเดิมในภาคเรียน.
async function nextVersionNo(tx: TxClient, workspaceId: number): Promise<number> {
  const agg = await tx.scheduleVersion.aggregate({
    where: { workspaceId },
    _max: { versionNo: true },
  });
  return (agg._max.versionNo ?? 0) + 1;
}

// บันทึกรายการ snapshot ของเวอร์ชันภายใน transaction เดียวกัน.
async function insertVersionEntriesInTx(
  tx: TxClient,
  workspaceId: number,
  versionId: number,
  entries: SnapshotEntryInput[],
) {
  if (entries.length === 0) return;

  // Batch insert entries in chunks to eliminate N+1 Prisma round-trips while staying well under SQLite's bind parameter limit.
  const ENTRY_CHUNK = 200;
  for (let offset = 0; offset < entries.length; offset += ENTRY_CHUNK) {
    const slice = entries.slice(offset, offset + ENTRY_CHUNK);
    await tx.scheduleVersionEntry.createMany({
      data: slice.map(entry => ({
        workspaceId,
        versionId,
        dayOfWeek: entry.dayOfWeek,
        isLocked: entry.isLocked,
        periodId: entry.periodId,
        periodNo: entry.periodNo,
        startTime: entry.startTime,
        endTime: entry.endTime,
        subjectId: entry.subjectId,
        subjectCode: entry.subjectCode,
        subjectName: entry.subjectName,
        roomId: entry.roomId,
        roomName: entry.roomName,
        teacherId: entry.teacherId,
        teacherCode: entry.teacherCode,
        teacherName: entry.teacherName,
        primaryClassGroupId: entry.primaryClassGroupId,
        primaryClassGroupName: entry.primaryClassGroupName,
      })),
    });
  }

  const savedEntries = await tx.scheduleVersionEntry.findMany({
    where: { workspaceId, versionId },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  if (savedEntries.length !== entries.length) {
    throw new PublicationError(500, "SNAPSHOT_WRITE_MISMATCH", "ไม่สามารถบันทึกคาบเรียนของฉบับร่างได้ครบถ้วน");
  }

  const groupRows: Array<{
    workspaceId: number;
    entryId: number;
    groupOrder: number;
    classGroupId: number | null;
    classGroupName: string;
    classGroupYear: number;
  }> = [];

  for (let i = 0; i < entries.length; i++) {
    const entryId = savedEntries[i].id;
    const groups = entries[i].groups;
    for (let idx = 0; idx < groups.length; idx++) {
      const g = groups[idx];
      groupRows.push({
        workspaceId,
        entryId,
        groupOrder: idx,
        classGroupId: g.classGroupId,
        classGroupName: g.classGroupName,
        classGroupYear: g.classGroupYear,
      });
    }
  }

  const GROUP_CHUNK = 400;
  for (let offset = 0; offset < groupRows.length; offset += GROUP_CHUNK) {
    await tx.scheduleVersionEntryGroup.createMany({
      data: groupRows.slice(offset, offset + GROUP_CHUNK),
    });
  }
}

// ค้นหาฉบับเผยแพร่ปัจจุบันของภาคเรียนใน workspace
export async function findTermPublication(tx: TxClient, workspaceId: number, termId: number | null) {
  if (termId !== null) {
    return tx.termPublication.findUnique({
      where: { workspaceId_termId: { workspaceId, termId } },
      select: { versionId: true },
    });
  }
  const current = await tx.workspacePublication.findUnique({
    where: { workspaceId },
    select: { versionId: true, version: { select: { termId: true } } },
  });
  if (!current || current.version.termId === null) return current;
  const legacy = await tx.scheduleVersion.findFirst({
    where: { workspaceId, termId: null, publishedAt: { not: null } },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  return legacy ? { versionId: legacy.id } : null;
}

// สร้าง snapshot ฉบับร่าง สรุปผลตรวจ และ audit event ภายใน transaction เดียวกัน
export async function createDraftVersionInTx(
  tx: TxClient,
  workspaceId: number,
  actor: PublicationActor,
  options: { changeSummary?: string | null; termId?: number | null; auditExtra?: Record<string, unknown> } = {},
) {
  const changeSummary = options.changeSummary?.trim() ? options.changeSummary.trim().slice(0, 200) : null;

  let resolvedTermId: number | null = null;
  if (options.termId !== undefined) {
    if (options.termId !== null) {
      const explicitTerm = await tx.academicTerm.findFirst({
        where: { id: options.termId, workspaceId },
        select: { id: true },
      });
      if (!explicitTerm) {
        throw new PublicationError(400, "INVALID_TERM", "ไม่พบภาคเรียนที่ระบุในชุดงานนี้");
      }
      resolvedTermId = explicitTerm.id;
    }
  } else {
    const activeTerm = await tx.academicTerm.findFirst({
      where: { workspaceId, isActive: true },
      select: { id: true },
    });
    resolvedTermId = activeTerm?.id ?? null;
  }

  const activePub = await findTermPublication(tx, workspaceId, resolvedTermId);
  const entries = await loadCurrentDraftEntries(tx, workspaceId, resolvedTermId);
  const contentHash = computeDraftFingerprint(entries);
  const validation = await validateVersionEntriesAgainstCurrentRules(tx, workspaceId, entries, resolvedTermId);
  const versionNo = await nextVersionNo(tx, workspaceId);

  const validationSummary = {
    valid: validation.valid,
    complete: validation.complete,
    errors: validation.errors,
    warnings: validation.warnings,
    missingPeriods: validation.missingPeriods,
    ready: validation.publicationReadiness.ready,
    blockers: validation.publicationReadiness.blockers,
    missingReferenceCount: validation.missingReferences.length,
  };

  const created = await tx.scheduleVersion.create({
    data: {
      workspaceId,
      termId: resolvedTermId,
      versionNo,
      ...actorFields(actor, "createdBy"),
      basedOnVersionId: activePub?.versionId ?? null,
      contentHash,
      validationSummary: JSON.stringify(validationSummary),
      changeSummary,
    },
    select: {
      id: true,
      workspaceId: true,
      termId: true,
      versionNo: true,
      createdAt: true,
      publishedAt: true,
      basedOnVersionId: true,
      restoredFromVersionId: true,
      contentHash: true,
      changeSummary: true,
    },
  });

  await insertVersionEntriesInTx(tx, workspaceId, created.id, entries);

  const auditEvent = await tx.auditEvent.create({
    data: {
      workspaceId,
      ...actorFields(actor, "actor"),
      action: "VERSION_DRAFT_CREATED",
      sourceVersionId: activePub?.versionId ?? null,
      targetVersionId: created.id,
      details: JSON.stringify({
        ...(options.auditExtra ?? {}),
        versionNo: created.versionNo,
        entryCount: entries.length,
        ready: validationSummary.ready,
        blockers: validationSummary.blockers,
      }),
    },
    select: { id: true },
  });

  return {
    version: {
      ...created,
      status: "DRAFT" as VersionStatus,
      entryCount: entries.length,
      validationSummary,
    },
    validation,
    auditEventId: auditEvent.id,
    activePublishedVersionId: activePub?.versionId ?? null,
  };
}

// สร้าง snapshot ฉบับร่างสำหรับเตรียมเผยแพร่หรือทบทวนตาราง
export async function createDraftVersion(
  root: PrismaClient,
  workspaceId: number,
  actor: PublicationActor,
  options: { changeSummary?: string | null; termId?: number | null } = {},
) {
  return root.$transaction(async tx => {
    const { version, validation } = await createDraftVersionInTx(tx, workspaceId, actor, options);
    return { version, validation };
  }, { timeout: 30000 });
}

// ตรวจฉบับร่างและฉบับที่หน้าจอคาดว่าเผยแพร่อยู่ ก่อนสลับตัวชี้ฉบับเผยแพร่และบันทึกประวัติ
export async function publishDraftVersion(
  root: PrismaClient,
  workspaceId: number,
  actor: PublicationActor,
  params: {
    versionId: number;
    expectedPublishedVersionId: number | null;
    expectedContentHash?: string;
  },
) {
  try {
    return await root.$transaction(async tx => {
      const draft = await tx.scheduleVersion.findUnique({
        where: { workspaceId_id: { workspaceId, id: params.versionId } },
        include: {
          entries: {
            include: { groups: { orderBy: { groupOrder: "asc" } } },
            orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }, { id: "asc" }],
          },
        },
      });
      if (!draft) {
        throw new PublicationError(404, "VERSION_NOT_FOUND", "ไม่พบฉบับร่างที่ต้องการเผยแพร่ในชุดงานนี้");
      }
      const currentPub = await findTermPublication(tx, workspaceId, draft.termId);
      const currentPublishedId = currentPub?.versionId ?? null;
      if (currentPublishedId !== params.expectedPublishedVersionId) {
        throw new PublicationError(
          409,
          "STALE_PUBLICATION",
          "ฉบับที่เผยแพร่อยู่เปลี่ยนไปแล้ว กรุณาโหลดข้อมูลใหม่ก่อนเผยแพร่",
          { currentPublishedVersionId: currentPublishedId },
        );
      }
      if (draft.publishedAt) {
        throw new PublicationError(409, "ALREADY_PUBLISHED", "ฉบับนี้ถูกเผยแพร่ไปแล้ว");
      }
      if (params.expectedContentHash && params.expectedContentHash !== draft.contentHash) {
        throw new PublicationError(
          409,
          "STALE_DRAFT",
          "ข้อมูลฉบับร่างไม่ตรงกับที่แสดงบนหน้าจอ กรุณาโหลดข้อมูลใหม่",
        );
      }

      // Re-validate the exact draft entries being published inside the same transaction
      // against current workspace master data, calendar/internship rules, and subject requirements.
      if (draft.restoredFromVersionId === null) {
        const liveEntries = await loadCurrentDraftEntries(tx, workspaceId, draft.termId);
        const liveHash = computeDraftFingerprint(liveEntries);
        if (liveHash !== draft.contentHash) {
          throw new PublicationError(
            409,
            "STALE_DRAFT",
            "ตารางที่กำลังแก้มีการเปลี่ยนแปลงหลังบันทึกฉบับร่างนี้ กรุณาสร้างร่างใหม่และตรวจความพร้อมอีกครั้ง",
          );
        }
      }

      const validation = await validateVersionEntriesAgainstCurrentRules(tx, workspaceId, draft.entries, draft.termId);
      if (!validation.publicationReadiness.ready) {
        throw new PublicationError(
          422,
          "VALIDATION_FAILED",
          draft.restoredFromVersionId === null
            ? "ตารางยังไม่พร้อมเผยแพร่ กรุณาแก้ไขข้อผิดพลาดและคาบที่ขาดก่อนเผยแพร่"
            : "ฉบับร่างที่ย้อนกลับไม่ผ่านกฎปัจจุบัน กรุณาแก้ไขวันหยุด คาบที่ขาด หรือข้อมูลอ้างอิงที่หายก่อนเผยแพร่",
          {
            blockers: validation.publicationReadiness.blockers,
            errors: validation.errors,
            warnings: validation.warnings,
            missingPeriods: validation.missingPeriods,
            issues: validation.issues,
            missingReferences: validation.missingReferences,
          },
        );
      }

      const now = new Date();
      const claimedVersion = await tx.scheduleVersion.updateMany({
        where: { id: draft.id, workspaceId, publishedAt: null },
        data: {
          publishedAt: now,
          ...actorFields(actor, "publishedBy"),
        },
      });
      if (claimedVersion.count !== 1) {
        throw new PublicationError(409, "CONCURRENT_PUBLISH", "มีคำขอเผยแพร่อื่นดำเนินการไปแล้ว กรุณาโหลดข้อมูลใหม่");
      }

      await tx.workspacePublication.upsert({
        where: { workspaceId },
        create: { workspaceId, versionId: draft.id, updatedAt: now },
        update: { versionId: draft.id, updatedAt: now },
      });

      if (draft.termId !== null) {
        await tx.termPublication.upsert({
          where: { workspaceId_termId: { workspaceId, termId: draft.termId } },
          create: { workspaceId, termId: draft.termId, versionId: draft.id, updatedAt: now },
          update: { versionId: draft.id, updatedAt: now },
        });
      }

      await tx.auditEvent.create({
        data: {
          workspaceId,
          ...actorFields(actor, "actor"),
          action: "VERSION_PUBLISHED",
          sourceVersionId: params.expectedPublishedVersionId,
          targetVersionId: draft.id,
          details: JSON.stringify({
            versionNo: draft.versionNo,
            previousVersionId: params.expectedPublishedVersionId,
            restoredFromVersionId: draft.restoredFromVersionId,
            entryCount: draft.entries.length,
          }),
        },
      });

      return {
        publishedVersionId: draft.id,
        versionNo: draft.versionNo,
        previousVersionId: params.expectedPublishedVersionId,
        publishedAt: now,
      };
    }, { timeout: 30000 });
  } catch (error) {
    if (error instanceof PublicationError) throw error;
    if (isUniqueConstraintError(error)) {
      throw new PublicationError(409, "CONCURRENT_PUBLISH", "มีคำขอเผยแพร่อื่นสำเร็จไปแล้ว กรุณาโหลดข้อมูลใหม่");
    }
    throw error;
  }
}

// คัดลอก snapshot จากฉบับที่เคยเผยแพร่เป็นฉบับร่างใหม่ แล้วตรวจความเข้ากันได้กับข้อมูลปัจจุบัน
export async function rollbackToVersionAsDraft(
  root: PrismaClient,
  workspaceId: number,
  actor: PublicationActor,
  params: { sourceVersionId: number; changeSummary?: string | null },
) {
  const changeSummary = params.changeSummary?.trim() ? params.changeSummary.trim().slice(0, 200) : null;

  return root.$transaction(async tx => {
    const source = await tx.scheduleVersion.findUnique({
      where: { workspaceId_id: { workspaceId, id: params.sourceVersionId } },
      include: {
        entries: {
          include: { groups: { orderBy: { groupOrder: "asc" } } },
          orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }, { id: "asc" }],
        },
      },
    });
    if (!source) {
      throw new PublicationError(404, "VERSION_NOT_FOUND", "ไม่พบฉบับประวัติที่ต้องการย้อนกลับในชุดงานนี้");
    }
    if (!source.publishedAt) {
      throw new PublicationError(400, "SOURCE_NOT_PUBLISHED", "สามารถสร้างร่างย้อนกลับได้เฉพาะฉบับที่เคยเผยแพร่แล้ว");
    }

    const activePub = await findTermPublication(tx, workspaceId, source.termId);
    const versionNo = await nextVersionNo(tx, workspaceId);

    const validation = await validateVersionEntriesAgainstCurrentRules(tx, workspaceId, source.entries, source.termId);
    const validationSummary = {
      valid: validation.valid,
      complete: validation.complete,
      errors: validation.errors,
      warnings: validation.warnings,
      missingPeriods: validation.missingPeriods,
      ready: validation.publicationReadiness.ready,
      blockers: validation.publicationReadiness.blockers,
      missingReferenceCount: validation.missingReferences.length,
    };

    const created = await tx.scheduleVersion.create({
      data: {
        workspaceId,
        termId: source.termId,
        versionNo,
        ...actorFields(actor, "createdBy"),
        basedOnVersionId: activePub?.versionId ?? null,
        restoredFromVersionId: source.id,
        contentHash: source.contentHash,
        validationSummary: JSON.stringify(validationSummary),
        changeSummary: changeSummary ?? `ย้อนกลับจากฉบับที่ ${source.versionNo}`,
      },
      select: {
        id: true,
        workspaceId: true,
        versionNo: true,
        createdAt: true,
        publishedAt: true,
        basedOnVersionId: true,
        restoredFromVersionId: true,
        contentHash: true,
        changeSummary: true,
      },
    });

    await insertVersionEntriesInTx(tx, workspaceId, created.id, source.entries);

    await tx.auditEvent.create({
      data: {
        workspaceId,
        ...actorFields(actor, "actor"),
        action: "VERSION_RESTORED",
        sourceVersionId: source.id,
        targetVersionId: created.id,
        details: JSON.stringify({
          sourceVersionNo: source.versionNo,
          newVersionNo: created.versionNo,
          ready: validationSummary.ready,
          blockers: validationSummary.blockers,
          reconciliationWarnings: validation.reconciliationWarnings,
        }),
      },
    });

    return {
      version: {
        ...created,
        status: "DRAFT" as VersionStatus,
        entryCount: source.entries.length,
        validationSummary,
      },
      activePublishedVersionId: activePub?.versionId ?? null,
      reconciliationWarnings: validation.reconciliationWarnings,
      missingReferences: validation.missingReferences,
      validation,
    };
  }, { timeout: 30000 });
}

// อ่านฉบับที่ตัวชี้ publication ระบุ แล้วกรองรายการตามกลุ่มเรียนหรือครูเมื่อมีการส่งตัวกรอง
export async function getPublishedTimetable(
  root: PrismaClient,
  workspaceId: number,
  options: { classGroupId?: number; teacherId?: number; termId?: number } = {},
) {
  const pub = options.termId !== undefined
    ? await root.termPublication.findUnique({
        where: { workspaceId_termId: { workspaceId, termId: options.termId } },
        include: {
          version: {
            select: {
              id: true,
              termId: true,
              versionNo: true,
              publishedAt: true,
              restoredFromVersionId: true,
              changeSummary: true,
            },
          },
        },
      })
    : await root.workspacePublication.findUnique({
        where: { workspaceId },
        include: {
          version: {
            select: {
              id: true,
              termId: true,
              versionNo: true,
              publishedAt: true,
              restoredFromVersionId: true,
              changeSummary: true,
            },
          },
        },
      });

  if (!pub) {
    return { published: false as const, version: null, entries: [] };
  }

  const entries = await root.scheduleVersionEntry.findMany({
    where: {
      workspaceId,
      versionId: pub.versionId,
      ...(options.classGroupId !== undefined
        ? { groups: { some: { workspaceId, classGroupId: options.classGroupId } } }
        : {}),
      ...(options.teacherId !== undefined ? { teacherId: options.teacherId } : {}),
    },
    include: { groups: { orderBy: { groupOrder: "asc" } } },
    orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }, { id: "asc" }],
  });

  return {
    published: true as const,
    version: { ...pub.version, status: "PUBLISHED" as const },
    entries,
  };
}

// อ่าน snapshot ที่เผยแพร่สำหรับครูคนเดียว พร้อมสรุปจำนวนคาบรายวัน
export async function getTeacherPublishedTimetable(
  root: PrismaClient,
  workspaceId: number,
  teacherId: number,
  options: { termId?: number } = {},
) {
  const pub = options.termId !== undefined
    ? await root.termPublication.findUnique({
        where: { workspaceId_termId: { workspaceId, termId: options.termId } },
        include: {
          version: {
            select: {
              id: true,
              termId: true,
              versionNo: true,
              publishedAt: true,
              changeSummary: true,
            },
          },
        },
      })
    : await root.workspacePublication.findUnique({
        where: { workspaceId },
        include: {
          version: {
            select: {
              id: true,
              termId: true,
              versionNo: true,
              publishedAt: true,
              changeSummary: true,
            },
          },
        },
      });

  const emptySummary = [1, 2, 3, 4, 5].map(day => ({ day, count: 0 }));
  if (!pub) {
    return {
      published: false as const,
      version: null,
      teacherId,
      schedules: [],
      summary: emptySummary,
      total: 0,
    };
  }

  const schedules = await root.scheduleVersionEntry.findMany({
    where: { workspaceId, versionId: pub.versionId, teacherId },
    include: { groups: { orderBy: { groupOrder: "asc" } } },
    orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }, { id: "asc" }],
  });

  const summary = [1, 2, 3, 4, 5].map(day => ({
    day,
    count: schedules.filter(s => s.dayOfWeek === day).length,
  }));

  return {
    published: true as const,
    version: { ...pub.version, status: "PUBLISHED" as const },
    teacherId,
    schedules,
    summary,
    total: schedules.length,
  };
}
