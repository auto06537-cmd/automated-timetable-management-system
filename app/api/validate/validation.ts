// รวมการตรวจตารางเรียนกับข้อกำหนดและจัดรูปแบบรายการปัญหา.
import { isSubjectEligible, subjectYearMismatch, pairedRequirementMismatch, requiredPeriodsByGroup } from "@/lib/group-subject-requirements";
import { checkRoomAllowedForSubject, evaluateSubjectRoomPolicy, missingRequiredRooms, type RoomRuleRow } from "@/lib/room-rules";
import { internshipNeedsPolicy, isWeeklyClosed, noClassroomTimetable } from "@/lib/school-calendar";
import type { WorkspaceQueries } from "@/lib/workspace-prisma";
import { scheduleInclude } from "../schedules/data";

type ValidationQueries = Pick<WorkspaceQueries, "schedule" | "subject" | "classGroup" | "period" | "lockedSlot"> & {
  room?: WorkspaceQueries["room"];
  subjectRoomRule?: WorkspaceQueries["subjectRoomRule"];
  subjectOffering?: WorkspaceQueries["subjectOffering"];
};
type PublicationBlocker = "EMPTY_TIMETABLE" | "VALIDATION_ERRORS" | "MISSING_PERIODS";

interface Issue {
  type: "error" | "warning";
  message: string;
  detail?: string;
  code?: "GROUP_CONFLICT" | "MISSING_PERIODS" | "PAIRED_REQUIREMENT_MISMATCH" | "SUBJECT_YEAR_MISMATCH" | "GROUP_CALENDAR_CONFLICT" | "INTERNSHIP_POLICY_REQUIRED" | "ROOM_RULE_VIOLATION" | "ROOM_RULE_CONFLICT";
  groupId?: number;
  subjectId?: number;
  scheduledPeriods?: number;
  requiredPeriods?: number;
  missingPeriods?: number;
}

// ตรวจตารางเรียนกับข้อกำหนดและสรุปข้อผิดพลาดหรือการชนกัน
export async function validateTimetable(prisma: ValidationQueries, classGroupId?: number, termId?: number | null) {
  const issues: Issue[] = [];
  const termWhere = termId === undefined ? {} : { termId };

  const schedules = await prisma.schedule.findMany({
    where: termWhere,
    include: { ...scheduleInclude, teacher: true },
  });
  type Schedule = typeof schedules[number];
  // ตรวจหรือแปลงข้อมูลในขั้นตอน belongsTo ก่อนส่งต่อให้ handler หรือฐานข้อมูล.
  const belongsTo = (schedule: Schedule, id: number) =>
    schedule.classGroupId === id || schedule.groups.some(group => group.classGroupId === id);
  // ตรวจหรือแปลงข้อมูลในขั้นตอน hasSelectedGroup ก่อนส่งต่อให้ handler หรือฐานข้อมูล.
  const hasSelectedGroup = (entries: Schedule[]) =>
    classGroupId === undefined || entries.some(entry => belongsTo(entry, classGroupId));
  // ตรวจหรือแปลงข้อมูลในขั้นตอน groupNames ก่อนส่งต่อให้ handler หรือฐานข้อมูล.
  const groupNames = (schedule: Schedule) =>
    [...new Set([schedule.classGroup.name, ...schedule.groups.map(group => group.classGroup.name)])].join(", ");

  const rawSubjects = await prisma.subject.findMany({ include: { eligibleYears: true } });
  let subjects = rawSubjects;
  if (termId !== undefined && termId !== null && prisma.subjectOffering) {
    try {
      const termOfferings = await prisma.subjectOffering.findMany({ where: { termId } });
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
  const allGroups = await prisma.classGroup.findMany({
    orderBy: [{ year: "asc" }, { name: "asc" }, { id: "asc" }],
    include: { subjectRequirements: true },
  });
  const classGroups = classGroupId === undefined ? allGroups : allGroups.filter(group => group.id === classGroupId);
  if (classGroupId !== undefined && !classGroups.length) {
    return null;
  }

  let allRooms: Array<{ id: number; name: string; capacity?: number }> = [];
  if (prisma.room) {
    try {
      allRooms = await prisma.room.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true, capacity: true } });
    } catch {
      allRooms = [];
    }
  }
  if (allRooms.length === 0) {
    const seenRooms = new Map<number, { id: number; name: string; capacity?: number }>();
    for (const s of schedules) {
      if (s.room) seenRooms.set(s.room.id, { id: s.room.id, name: s.room.name, capacity: s.room.capacity });
    }
    allRooms = [...seenRooms.values()];
  }
  let roomRules: RoomRuleRow[] = [];
  if (prisma.subjectRoomRule) {
    try {
      roomRules = await prisma.subjectRoomRule.findMany({
        select: { ownerType: true, mode: true, subjectId: true, roomId: true },
      });
    } catch {
      roomRules = [];
    }
  }

  // ========== 1. ตรวจห้องเรียนชนกัน และกฎล็อกห้อง ==========
  if (roomRules.length > 0) {
    const reportedConflictSubjects = new Set<number>();
    for (const s of schedules) {
      if (!hasSelectedGroup([s])) continue;
      const roomCheck = checkRoomAllowedForSubject(s.subject, s.room, allRooms, roomRules);
      if (!roomCheck.allowed) {
        if (roomCheck.code === "ROOM_RULE_CONFLICT") {
          if (reportedConflictSubjects.has(s.subjectId)) continue;
          reportedConflictSubjects.add(s.subjectId);
        }
        issues.push({
          type: "error",
          code: roomCheck.code === "ROOM_RULE_CONFLICT" ? "ROOM_RULE_CONFLICT" : "ROOM_RULE_VIOLATION",
          subjectId: s.subjectId,
          message: roomCheck.reason ?? `ห้องเรียน "${s.room.name}" ไม่ตรงตามกฎล็อกห้องของวิชา "${s.subject.name}"`,
          detail: `วันที่ ${s.dayOfWeek} คาบ ${s.period.periodNo} — กลุ่ม ${groupNames(s)}`,
        });
      }
    }

    for (const group of classGroups) {
      if (noClassroomTimetable(group)) continue;
      const groupSchedules = schedules.filter(s => belongsTo(s, group.id));
      for (const subject of subjects) {
        const policy = evaluateSubjectRoomPolicy(subject, allRooms, roomRules);
        const subjSchedules = groupSchedules.filter(s => s.subjectId === subject.id);
        if (subjSchedules.length === 0) continue;
        if (policy.conflicts.length > 0) {
          if (!reportedConflictSubjects.has(subject.id)) {
            reportedConflictSubjects.add(subject.id);
            issues.push({
              type: "error",
              code: "ROOM_RULE_CONFLICT",
              groupId: group.id,
              subjectId: subject.id,
              message: policy.conflicts[0],
              detail: `กลุ่ม ${group.name}`,
            });
          }
          continue;
        }
        if (policy.requiredRooms.length > 0) {
          let relevantSchedules = subjSchedules;
          if (subject.isCommon && subject.pairedMode === "SEPARATE_ROOMS" && group.pairKey) {
            const mate = allGroups.find(g => g.id !== group.id && g.year === group.year && g.pairKey === group.pairKey);
            if (mate) {
              relevantSchedules = schedules.filter(s => s.subjectId === subject.id && (belongsTo(s, group.id) || belongsTo(s, mate.id)));
            }
          }
          const used = new Set(relevantSchedules.map(s => s.roomId));
          const missing = missingRequiredRooms(policy, used);
          if (missing.length > 0) {
            issues.push({
              type: "error",
              code: "ROOM_RULE_VIOLATION",
              groupId: group.id,
              subjectId: subject.id,
              message: `กลุ่ม ${group.name} วิชา "${subject.name}" ยังไม่ได้ใช้ห้องที่บังคับ (${missing.map(r => r.name).join(", ")})`,
            });
          }
        }
      }
    }
  }
  const roomSlotMap = new Map<string, typeof schedules[0][]>();
  for (const s of schedules) {
    const key = `${s.dayOfWeek}-${s.periodId}-${s.roomId}`;
    if (!roomSlotMap.has(key)) roomSlotMap.set(key, []);
    roomSlotMap.get(key)!.push(s);
  }
  for (const [, entries] of roomSlotMap) {
    if (entries.length > 1 && hasSelectedGroup(entries)) {
      issues.push({
        type: "error",
        message: `ห้องเรียน "${entries[0].room.name}" ถูกใช้ซ้ำ`,
        detail: `วันที่ ${entries[0].dayOfWeek} คาบ ${entries[0].period.periodNo} — ห้อง ${entries.map(groupNames).join(", ")}`,
      });
    }
  }

  // ========== 2. ตรวจครูสอน 2 ห้องพร้อมกัน ==========
  const teacherSlotMap = new Map<string, typeof schedules[0][]>();
  for (const s of schedules.filter(s => s.teacherId)) {
    const key = `${s.dayOfWeek}-${s.periodId}-${s.teacherId}`;
    if (!teacherSlotMap.has(key)) teacherSlotMap.set(key, []);
    teacherSlotMap.get(key)!.push(s);
  }
  for (const [, entries] of teacherSlotMap) {
    if (entries.length > 1 && hasSelectedGroup(entries)) {
      issues.push({
        type: "error",
        message: `ครู "${entries[0].teacher?.name}" สอน 2 ห้องพร้อมกัน`,
        detail: `วันที่ ${entries[0].dayOfWeek} คาบ ${entries[0].period.periodNo} — ${entries.map(groupNames).join(", ")}`,
      });
    }
  }

  // ========== 3. ตรวจคาบว่างติดกันเกิน 2 ==========
  const periods = await prisma.period.findMany({
    where: { isLunch: false }, orderBy: { periodNo: "asc" },
  });
  const lockedSlots = await prisma.lockedSlot.findMany({
    where: { ...termWhere, classGroupId: { in: classGroups.map(group => group.id) } },
  });
  for (const group of classGroups) {
    const groupSchedules = schedules.filter(s => belongsTo(s, group.id));

    for (let day = 1; day <= 5; day++) {
      if (noClassroomTimetable(group) || isWeeklyClosed(group, day)) continue;
      const occupied = new Set<number>();
      groupSchedules.filter(s => s.dayOfWeek === day).forEach(s => occupied.add(s.periodId));
      lockedSlots.filter(l => l.classGroupId === group.id && l.dayOfWeek === day).forEach(l => occupied.add(l.periodId));

      let maxGap = 0, curGap = 0, started = false;
      for (const p of periods) {
        if (occupied.has(p.id)) { started = true; if (curGap > maxGap) maxGap = curGap; curGap = 0; }
        else if (started) curGap++;
      }
      if (maxGap > 2) {
        const dayNames = ["", "จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์"];
        issues.push({
          type: "warning",
          message: `ห้อง ${group.name} มีคาบว่างติดกัน ${maxGap} คาบ`,
          detail: `วัน${dayNames[day]}`,
        });
      }
    }
  }

  const requirements = requiredPeriodsByGroup(allGroups, subjects);

  // Count actual timetable slots once per group, including shared lessons.
  const groupSlotEntries = new Map<number, Map<string, Schedule[]>>();
  const subjectSlots = new Map<number, Map<number, Set<string>>>();
  const groupsById = new Map(classGroups.map(group => [group.id, group]));
  for (const row of schedules) {
    const slotKey = `${row.dayOfWeek}-${row.periodId}`;
    const groupIds = new Set([row.classGroupId, ...row.groups.map(link => link.classGroupId)]);
    for (const groupId of groupIds) {
      const group = groupsById.get(groupId);
      if (!group) continue;
      const slots = groupSlotEntries.get(groupId) ?? new Map<string, Schedule[]>();
      const entries = slots.get(slotKey) ?? [];
      entries.push(row);
      slots.set(slotKey, entries);
      groupSlotEntries.set(groupId, slots);

      if (noClassroomTimetable(group) || isWeeklyClosed(group, row.dayOfWeek)) continue;
      const bySubject = subjectSlots.get(groupId) ?? new Map<number, Set<string>>();
      const occupied = bySubject.get(row.subjectId) ?? new Set<string>();
      occupied.add(slotKey);
      bySubject.set(row.subjectId, occupied);
      subjectSlots.set(groupId, bySubject);
    }
  }

  for (const group of classGroups) {
    for (const entries of groupSlotEntries.get(group.id)?.values() ?? []) {
      const [scheduled] = entries;
      if (noClassroomTimetable(group) || isWeeklyClosed(group, scheduled.dayOfWeek)) {
        issues.push({
          type: "error", code: "GROUP_CALENDAR_CONFLICT", groupId: group.id,
          message: `กลุ่ม ${group.name} มีคาบเดิมในช่วงวันหยุดหรือฝึกงาน`,
          detail: `วันที่ ${scheduled.dayOfWeek} คาบ ${scheduled.period.periodNo}`,
        });
      }
      if (entries.length < 2) continue;
      const [first] = entries;
      issues.push({
        type: "error",
        code: "GROUP_CONFLICT",
        groupId: group.id,
        message: `กลุ่มเรียน "${group.name}" มีคาบเรียนซ้อนกัน`,
        detail: `วันที่ ${first.dayOfWeek} คาบ ${first.period.periodNo}`,
      });
    }
    if (noClassroomTimetable(group)) continue;
    for (const subject of subjects) {
      const count = subjectSlots.get(group.id)?.get(subject.id)?.size ?? 0;
      const required = requirements.get(group.id)?.get(subject.id) ?? 0;
      if ((required > 0 || count > 0) && subject.subjectType === "INTERNSHIP") {
        issues.push({
          type: "error", code: "INTERNSHIP_POLICY_REQUIRED", groupId: group.id, subjectId: subject.id,
          message: `${subject.name}: ${internshipNeedsPolicy}`,
        });
      }
      if ((required > 0 || count > 0) && !isSubjectEligible(subject, group.year)) {
        issues.push({
          type: "error", code: "SUBJECT_YEAR_MISMATCH", groupId: group.id, subjectId: subject.id,
          message: `${subject.name}: ${subjectYearMismatch}`,
          detail: `กลุ่ม ${group.name} (ปวช.${group.year})`,
        });
      }
      const missing = required - count;
      if (missing <= 0) continue;
      issues.push({
        type: "warning",
        code: "MISSING_PERIODS",
        groupId: group.id,
        subjectId: subject.id,
        scheduledPeriods: count,
        requiredPeriods: required,
        missingPeriods: missing,
        message: `ห้อง ${group.name} วิชา "${subject.name}" จัดได้ ${count}/${required} คาบ`,
        detail: count === 0 ? `ยังไม่มีคาบในตาราง · ขาด ${missing} คาบ` : `จำนวนคาบยังไม่ครบ · ขาด ${missing} คาบ`,
      });
    }
  }

  // ========== 5. ตรวจวิชาสามัญคู่ไม่ตรงกัน ==========
  const pairMap = new Map<string, typeof allGroups>();
  for (const group of allGroups) {
    if (!group.pairKey) continue;
    const key = `${group.year}:${group.pairKey}`;
    const members = pairMap.get(key) ?? [];
    members.push(group);
    pairMap.set(key, members);
  }
  const commonSubjects = subjects.filter(subject => subject.isCommon);
  for (const members of pairMap.values()) {
    for (let index = 0; index + 1 < members.length; index += 2) {
      const [first, second] = members.slice(index, index + 2);
      if (noClassroomTimetable(first) || noClassroomTimetable(second)) continue;
      if (classGroupId !== undefined && first.id !== classGroupId && second.id !== classGroupId) continue;
      for (const subject of commonSubjects) {
        // ตรวจหรือแปลงข้อมูลในขั้นตอน requiredFor ก่อนส่งต่อให้ handler หรือฐานข้อมูล.
        const requiredFor = (id: number) => requirements.get(id)?.get(subject.id) ?? 0;
        if (requiredFor(first.id) !== requiredFor(second.id)) {
          issues.push({
            type: "error",
            code: "PAIRED_REQUIREMENT_MISMATCH",
            subjectId: subject.id,
            message: `${pairedRequirementMismatch}: "${subject.name}"`,
            detail: `${first.name} ${requiredFor(first.id)} คาบ · ${second.name} ${requiredFor(second.id)} คาบ`,
          });
          continue;
        }
        if (requiredFor(first.id) === 0) continue;
        // เลือกคาบที่ตรงกับช่วงหรือเงื่อนไขของแผนจัดตารางใหม่.
        const slotsFor = (id: number) => schedules.filter(s => belongsTo(s, id) && s.subjectId === subject.id)
          .map(s => `${s.dayOfWeek}-${s.periodId}`).sort().join(",");
        if (slotsFor(first.id) === slotsFor(second.id)) continue;
        issues.push({
          type: "warning",
          message: `คู่ "${first.pairKey}" — วิชาสามัญ "${subject.name}" ไม่ตรงคาบกัน`,
          detail: `${first.name} vs ${second.name}`,
        });
      }
    }
  }

  const errors = issues.filter(i => i.type === "error").length;
  const warnings = issues.filter(i => i.type === "warning").length;

  const missingPeriods = issues.reduce((total, issue) => total + (issue.missingPeriods ?? 0), 0);
  const result = { issues, errors, warnings, valid: errors === 0, complete: missingPeriods === 0, missingPeriods };
  if (classGroupId !== undefined) return result;

  const blockers: PublicationBlocker[] = [];
  if (schedules.length === 0) blockers.push("EMPTY_TIMETABLE");
  if (!result.valid) blockers.push("VALIDATION_ERRORS");
  if (!result.complete) blockers.push("MISSING_PERIODS");
  return { ...result, publicationReadiness: { ready: blockers.length === 0, blockers } };
}
