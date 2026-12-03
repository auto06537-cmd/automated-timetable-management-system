// โมดูลนี้สร้างและบันทึกตารางเรียนตามข้อกำหนด.
import { internshipNeedsPolicy, isWeeklyClosed, noClassroomDays, noClassroomTimetable } from "./school-calendar";
import { generationRandom } from "./schedule-seed";
import { prisma, type WorkspaceQueries } from "./workspace-prisma";
import { isSubjectEligible, subjectYearMismatch, pairedRequirementMismatch, requiredPeriodsByGroup, requirementSignature } from "./group-subject-requirements";
import { evaluateSubjectRoomPolicy, missingRequiredRooms, roomRuleSignature, type RoomRuleRow, type SubjectRoomPolicy } from "./room-rules";

// สร้างตารางจากข้อกำหนดของแต่ละวิชาและทรัพยากร โดยแยกการวางแผนออกจากการบันทึก
const DAYS = [1, 2, 3, 4, 5];

interface Assignment {
  classGroupId: number;
  sharedGroupId?: number;
  pairedMode?: "SHARED_ROOM" | "SEPARATE_ROOMS";
  subjectId: number;
  roomId: number;
  periodId: number;
  dayOfWeek: number;
  teacherId?: number;
  isLocked?: boolean;
}

interface Unplaced {
  groupIds: number[];
  subjectId: number;
  subjectName: string;
  missingPeriods: number;
  reason: string;
}

type Plan<T> = T & { unplaced: Unplaced[]; requirements: string; termId?: number | null };
type AssignmentMap = Map<number, Assignment[]>;
type PendingPlan<T> = T & { unplaced?: Unplaced[]; requirements?: string; termId?: number | null };
type Db = WorkspaceQueries;

// สร้างข้อมูล slot ภายในจากคาบและช่วงเวลาที่ใช้อัลกอริทึม.
function slot(day: number, period: number, resource: number) {
  return `${day}-${period}-${resource}`;
}

// รวบรวม ID ของทุกกลุ่มที่ใช้คาบเดียวกัน.
function groupIdsFor(row: Assignment) {
  return row.sharedGroupId === undefined ? [row.classGroupId] : [row.classGroupId, row.sharedGroupId];
}

// โหลดข้อมูลกลุ่มเรียน ภาคเรียน วิชา ครู ห้อง และคาบ พร้อมเตรียมสถานะที่ใช้ตรวจว่าทรัพยากรว่างหรือไม่
async function loadState(db: Db, targets: number[], requestedTermId?: number | null) {
  const allGroups = await db.classGroup.findMany({ include: { subjectRequirements: true } });
  const groups = allGroups.filter(group => targets.includes(group.id));
  const rawSubjects = await db.subject.findMany({ orderBy: { id: "asc" }, include: { teacherSubjects: true, eligibleYears: true } });
  let subjects = rawSubjects;
  const hasTermSupport = Boolean(db.academicTerm);
  let termId: number | null = requestedTermId === undefined ? null : requestedTermId;
  if (requestedTermId === undefined && db.academicTerm) {
    try {
      const activeTerm = await db.academicTerm.findFirst({ where: { isActive: true }, select: { id: true } });
      termId = activeTerm?.id ?? null;
    } catch {
      termId = null;
    }
  }
  if (termId !== null && db.subjectOffering) {
    const termOfferings = await db.subjectOffering.findMany({ where: { termId } });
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
  }
  const termWhere = hasTermSupport ? { termId } : {};
  const rooms = await db.room.findMany({ orderBy: { id: "asc" } });
  let roomRules: RoomRuleRow[] = [];
  if (db.subjectRoomRule) {
    try {
      roomRules = await db.subjectRoomRule.findMany({
        select: { ownerType: true, mode: true, subjectId: true, roomId: true },
      });
    } catch {
      roomRules = [];
    }
  }
  const periods = await db.period.findMany({ orderBy: { periodNo: "asc" } });
  const teachers = await db.teacher.findMany({ include: { teacherBusy: true } });
  const locks = await db.lockedSlot.findMany({ where: { ...termWhere, classGroupId: { in: targets } } });
  const existing = await db.schedule.findMany({ where: termWhere, include: { groups: true } });
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const periodById = new Map(periods.map((period) => [period.id, period]));
  const teacherById = new Map(teachers.map((teacher) => [teacher.id, teacher]));
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const roomIds = new Set(rooms.map((room) => room.id));
  const scope = new Set(targets);
  const internshipGroups = new Set(allGroups.filter(noClassroomTimetable).map(group => group.id));
  const replaceIds: number[] = [];
  const retained: { row: typeof existing[number]; groupIds: number[] }[] = [];
  const groupSlots = new Set(locks.map((lock) => slot(lock.dayOfWeek, lock.periodId, lock.classGroupId)));
  const roomSlots = new Set<string>();
  const teacherSlots = new Set<string>();
  const teacherLoads = new Map<string, number>();

  // จองครู ห้อง และกลุ่มให้คาบเพื่อป้องกันการจัดชนกัน.
  function reserve(groupIds: number[], room: number, day: number, period: number, teacher?: number | null) {
    groupIds.forEach((id) => groupSlots.add(slot(day, period, id)));
    roomSlots.add(slot(day, period, room));
    if (teacher != null) {
      teacherSlots.add(slot(day, period, teacher));
      const key = `${teacher}-${day}`;
      teacherLoads.set(key, (teacherLoads.get(key) ?? 0) + 1);
    }
  }

  for (const row of existing) {
    const ids = [...new Set([row.classGroupId, ...row.groups.map((group) => group.classGroupId)])];
    if (ids.every(id => internshipGroups.has(id))) continue;
    if (!row.isLocked && ids.every((id) => scope.has(id) && !internshipGroups.has(id))) {
      replaceIds.push(row.id);
    } else {
      retained.push({ row, groupIds: ids });
      reserve(ids, row.roomId, row.dayOfWeek, row.periodId, row.teacherId);
    }
  }

  // ตรวจว่ากลุ่มเรียนว่างในวันและคาบนี้หรือไม่.
  function groupFree(id: number, day: number, periodId: number) {
    const group = groupById.get(id);
    const period = periodById.get(periodId);
    return group && period && !period.isLunch && !noClassroomTimetable(group) && !isWeeklyClosed(group, day) &&
      (group.maxEndPeriod == null || period.periodNo <= group.maxEndPeriod) &&
      !groupSlots.has(slot(day, periodId, id));
  }

  // ตรวจว่าครูว่างในวันและคาบนี้หรือไม่.
  function teacherFree(id: number, day: number, periodIds: number[]) {
    const teacher = teacherById.get(id);
    return teacher &&
      (teacherLoads.get(`${id}-${day}`) ?? 0) + periodIds.length <= teacher.maxPeriodsPerDay &&
      periodIds.every((periodId) => !teacherSlots.has(slot(day, periodId, id)) &&
        !teacher.teacherBusy.some((busy) => busy.dayOfWeek === day && busy.periodId === periodId));
  }

  // ตรวจว่าห้องว่างในวันและคาบนี้หรือไม่.
  function roomFree(id: number, day: number, periodId: number) {
    return roomIds.has(id) && !roomSlots.has(slot(day, periodId, id));
  }

  const requirements = requiredPeriodsByGroup(groups.filter(group => !noClassroomTimetable(group)), subjects);
  const eligibility = groups.flatMap(group => subjects
    .filter(subject => requirements.get(group.id)?.has(subject.id) && !isSubjectEligible(subject, group.year))
    .map(subject => `${group.id}:${subject.id}`)).sort();

  const policyCache = new Map<number, SubjectRoomPolicy>();
  // ตรวจการล็อกห้องของวิชาก่อนยอมรับการวางคาบ.
  function subjectRoomPolicy(subject: typeof subjects[number]): SubjectRoomPolicy {
    let cached = policyCache.get(subject.id);
    if (!cached) {
      cached = evaluateSubjectRoomPolicy(subject, rooms, roomRules);
      policyCache.set(subject.id, cached);
    }
    return cached;
  }

  return {
    termId, hasTermSupport,
    groups, subjects, rooms, roomRules, periods, subjectById, replaceIds, retained,
    requirements, signature: JSON.stringify([termId, requirementSignature(requirements), eligibility,
      roomRuleSignature(roomRules),
      groups.map(group => [group.id, group.closedWeekdays ?? 0, group.internshipMode ?? null]).sort(([a], [b]) => Number(a) - Number(b)),
      subjects.filter(subject => subject.subjectType === "INTERNSHIP").map(subject => subject.id)]),
    eligible: (groupId: number, subject: typeof subjects[number]) => isSubjectEligible(subject, groupById.get(groupId)?.year),
    subjectRoomPolicy,
    reserve, groupFree, teacherFree, roomFree, groupSlots,
  };
}

// สลับลำดับตัวเลือกด้วย random source ที่ระบบกำหนด.
function shuffle<T>(items: readonly T[], random: () => number) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// วางคาบตามจำนวนที่แต่ละกลุ่มต้องเรียน ตรวจข้อจำกัด และคืนรายการที่ยังจัดไม่ครบให้ผู้เรียกตัดสินใจ
async function generate(groupIds: number[], pairs: number[][], db: Db, seed?: number, termId?: number | null): Promise<Plan<AssignmentMap>> {
  const random = seed === undefined ? Math.random : generationRandom(seed);
  const state = await loadState(db, groupIds, termId);
  if (state.groups.length !== groupIds.length) throw new Error("ไม่พบกลุ่มเรียนที่ต้องการจัดตาราง");
  const plan = new Map<number, Assignment[]>(groupIds.map((id) => [id, []]));
  const unplaced: Unplaced[] = [];
  const periods = state.periods.filter((period) => !period.isLunch);

  // เพิ่มคาบเข้าแผนปัจจุบันและอัปเดตตัวนับทรัพยากร.
  function add(row: Assignment) {
    const ids = groupIdsFor(row);
    state.reserve(ids, row.roomId, row.dayOfWeek, row.periodId, row.teacherId);
    for (const id of ids) plan.get(id)!.push(row);
  }

  // ค้นหาเวลาและทรัพยากรที่ผ่านเงื่อนไขเพื่อจัดวิชานี้.
  function scheduleSubject(ids: number[], subject: typeof state.subjects[number]) {
    if (ids.some(id => state.groups.some(group => group.id === id && noClassroomTimetable(group)))) return;
    const targets = ids.map(id => state.requirements.get(id)?.get(subject.id) ?? 0);
    if (subject.subjectType === "INTERNSHIP") {
      for (const [index, required] of targets.entries()) {
        if (required > 0) unplaced.push({
          groupIds: [ids[index]], subjectId: subject.id, subjectName: subject.name,
          missingPeriods: required, reason: internshipNeedsPolicy,
        });
      }
      return;
    }
    const invalidGroups = ids.filter((id, index) => targets[index] > 0 && !state.eligible(id, subject));
    if (invalidGroups.length) {
      for (const id of invalidGroups) unplaced.push({
        groupIds: [id], subjectId: subject.id, subjectName: subject.name,
        missingPeriods: state.requirements.get(id)!.get(subject.id)!, reason: subjectYearMismatch,
      });
      return;
    }
    const required = targets[0];
    if (targets.some(target => target !== required)) {
      for (const [index, target] of targets.entries()) {
        if (target > 0) unplaced.push({
          groupIds: [ids[index]], subjectId: subject.id, subjectName: subject.name,
          missingPeriods: target, reason: pairedRequirementMismatch,
        });
      }
      return;
    }
    if (required <= 0) return;
    if (ids.some(id => state.groups.some(group => group.id === id && DAYS.every(day => isWeeklyClosed(group, day))))) {
      unplaced.push({ groupIds: ids, subjectId: subject.id, subjectName: subject.name, missingPeriods: required, reason: noClassroomDays });
      return;
    }
    // บันทึกวิชาที่จัดคาบไม่ครบพร้อมจำนวนคาบที่ขาดและเหตุผล.
    const report = (missingPeriods: number, reason: string) => {
      if (missingPeriods > 0) unplaced.push({
        groupIds: ids, subjectId: subject.id, subjectName: subject.name, missingPeriods, reason,
      });
    };
    const retainedSlots = ids.map((id) => new Set(state.retained
      .filter(({ row, groupIds }) => row.subjectId === subject.id && groupIds.includes(id))
      .map(({ row }) => `${row.dayOfWeek}-${row.periodId}`)));
    const completed = [...retainedSlots[0]].filter((key) => retainedSlots.every((set) => set.has(key))).length;
    let remaining = required - completed;
    if (remaining <= 0) return;

    const paired = ids.length === 2;
    if (paired && subject.pairedMode !== "SHARED_ROOM" && subject.pairedMode !== "SEPARATE_ROOMS") {
      report(remaining, "ยังไม่ได้เลือกรูปแบบเรียนรวม/เรียนแยก");
      return;
    }
    const separate = paired && subject.pairedMode === "SEPARATE_ROOMS";
    const resourceCount = separate ? 2 : 1;
    const teacherIds = subject.teacherSubjects.map((link) => link.teacherId).sort((a, b) => a - b);
    const requiresTeacher = paired || teacherIds.length > 0;
    if (requiresTeacher && teacherIds.length < resourceCount) {
      report(remaining, `วิชานี้ต้องมีครูผู้สอนอย่างน้อย ${resourceCount} คน`);
      return;
    }
    if (state.rooms.length < resourceCount) {
      report(remaining, `ต้องมีห้องเรียนอย่างน้อย ${resourceCount} ห้อง`);
      return;
    }

    const roomPolicy = state.subjectRoomPolicy(subject);
    if (roomPolicy.conflicts.length > 0) {
      report(remaining, roomPolicy.conflicts.join(" / "));
      return;
    }
    if (roomPolicy.allowedRooms.length < resourceCount) {
      report(
        remaining,
        separate
          ? `วิชา "${subject.name}" เรียนแยกห้องต้องใช้ ${resourceCount} ห้องพร้อมกัน แต่กฎห้องอนุญาตเพียง ${roomPolicy.allowedRooms.length} ห้อง`
          : `ไม่มีห้องเรียนที่อนุญาตสำหรับวิชา "${subject.name}" ตามกฎล็อกห้อง`,
      );
      return;
    }

    const usedRoomIds = new Set<number>(
      state.retained
        .filter(({ row, groupIds }) => row.subjectId === subject.id && ids.some(id => groupIds.includes(id)))
        .map(({ row }) => row.roomId),
    );
    const initialMissingRequired = missingRequiredRooms(roomPolicy, usedRoomIds);
    if (initialMissingRequired.length > remaining * resourceCount) {
      report(
        remaining,
        `กฎห้องกำหนดให้วิชา "${subject.name}" ต้องใช้ครบ ${roomPolicy.requiredRooms.length} ห้อง (${roomPolicy.requiredRooms.map(r => r.name).join(", ")}) แต่คาบที่เหลือ (${remaining * resourceCount} ช่องห้อง) ไม่เพียงพอ`,
      );
      return;
    }

    const daily = new Map<number, number>();
    for (const key of retainedSlots[0]) {
      const day = Number(key.split("-")[0]);
      daily.set(day, (daily.get(day) ?? 0) + 1);
    }
    const blocked = new Set<string>();

    // คำนวณคะแนนช่องว่างระหว่างคาบเพื่อจัดอันดับตาราง.
    function gapPenalty(day: number, periodIds: number[]) {
      const occupied = periods.map(period => periodIds.includes(period.id) || state.groupSlots.has(slot(day, period.id, ids[0])));
      const first = occupied.indexOf(true);
      const last = occupied.lastIndexOf(true);
      let gap = 0;
      let penalty = 0;
      for (let index = first + 1; index < last; index++) {
        gap = occupied[index] ? 0 : gap + 1;
        if (gap > 2) penalty++;
      }
      return penalty;
    }

    // ลองวันและช่วงคาบต่อเนื่องที่ว่าง โดยคำนึงถึงห้องที่บังคับใช้และกฎของกลุ่ม ครู และห้อง
    function place(size: number, mustUseRoomIds: readonly number[] = []) {
      blocked.clear();
      let fallback: { penalty: number; commit: () => void } | undefined;
      const mustUseSet = new Set(mustUseRoomIds);
      const requiredPickCount = Math.min(mustUseRoomIds.length, resourceCount);

      for (const day of shuffle(DAYS, random)) {
        if (!paired && (daily.get(day) ?? 0) + size > 2) {
          blocked.add("ครบเพดานคาบรายวิชาต่อวัน");
          continue;
        }
        for (const start of shuffle(periods.map((_, index) => index), random)) {
          const block = periods.slice(start, start + size);
          if (block.length !== size || block.some((period, i) => i > 0 &&
            (period.periodNo !== block[i - 1].periodNo + 1 || period.startTime !== block[i - 1].endTime))) continue;
          const periodIds = block.map((period) => period.id);
          if (!ids.every((id) => periodIds.every((pid) => state.groupFree(id, day, pid)))) {
            blocked.add("กลุ่มไม่ว่าง คาบล็อก หรือเกินคาบเลิกเรียน");
            continue;
          }
          const freeAllowedRooms = roomPolicy.allowedRooms.filter((room) => periodIds.every((pid) => state.roomFree(room.id, day, pid)));
          let chosenRooms = freeAllowedRooms;
          if (requiredPickCount > 0) {
            const freeRequired = freeAllowedRooms.filter(room => mustUseSet.has(room.id));
            if (freeRequired.length < requiredPickCount || freeAllowedRooms.length < resourceCount) {
              const names = roomPolicy.requiredRooms
                .filter(room => mustUseSet.has(room.id))
                .map(room => room.name)
                .join(", ");
              blocked.add(`ห้องที่บังคับใช้ (${names}) ไม่ว่าง`);
              continue;
            }
            const others = freeAllowedRooms.filter(room => !mustUseSet.has(room.id));
            chosenRooms = [...freeRequired.slice(0, requiredPickCount), ...others].slice(0, resourceCount);
          } else if (freeAllowedRooms.length < resourceCount) {
            blocked.add(
              roomPolicy.hasSubjectRule || roomPolicy.hasRoomRules
                ? `ห้องที่อนุญาตตามกฎ (${roomPolicy.allowedRooms.map(r => r.name).join(", ")}) ไม่ว่างพอ`
                : "ห้องว่างไม่พอ",
            );
            continue;
          }
          const teachers = teacherIds.filter((id) => state.teacherFree(id, day, periodIds));
          if (requiresTeacher && teachers.length < resourceCount) {
            blocked.add("ครูว่างไม่พอหรือถึงเพดานสอนรายวัน");
            continue;
          }
          // บันทึก candidate ที่เลือกเป็นผลจัดตารางชุดปัจจุบัน.
          const commit = () => {
            for (const periodId of periodIds) {
              for (let i = 0; i < resourceCount; i++) {
                usedRoomIds.add(chosenRooms[i].id);
                add({
                  classGroupId: ids[i], sharedGroupId: paired && !separate ? ids[1] : undefined,
                  pairedMode: paired ? (separate ? "SEPARATE_ROOMS" : "SHARED_ROOM") : undefined,
                  subjectId: subject.id, roomId: chosenRooms[i].id, teacherId: teachers[i], dayOfWeek: day, periodId,
                });
              }
            }
            daily.set(day, (daily.get(day) ?? 0) + size);
          };
          const penalty = paired ? 0 : gapPenalty(day, periodIds);
          if (penalty === 0) {
            commit();
            return true;
          }
          if (!fallback || penalty < fallback.penalty) fallback = { penalty, commit };
        }
      }
      if (fallback) {
        fallback.commit();
        return true;
      }
      return false;
    }

    // Preserve the preference for up to two double periods in ordinary subjects,
    // without starving remaining required rooms under ALL_OF / REQUIRE_ALL rules.
    const doubleBlocks = paired ? 0 : Math.min(2, remaining >= 3 ? Math.floor(remaining / 2) : 0);
    for (let i = 0; i < doubleBlocks; i++) {
      const uncovered = missingRequiredRooms(roomPolicy, usedRoomIds);
      const minPeriodsNeededForUncovered = Math.ceil(Math.max(0, uncovered.length - resourceCount) / resourceCount);
      if (remaining - 2 < minPeriodsNeededForUncovered) break;
      if (place(2, uncovered.map(r => r.id))) remaining -= 2;
    }
    while (remaining > 0) {
      const uncovered = missingRequiredRooms(roomPolicy, usedRoomIds);
      if (!place(1, uncovered.map(r => r.id))) break;
      remaining--;
    }
    const stillMissing = missingRequiredRooms(roomPolicy, usedRoomIds);
    if (remaining === 0 && stillMissing.length > 0) {
      report(
        stillMissing.length,
        `จัดไม่ครบห้องที่บังคับใช้: ${stillMissing.map(r => r.name).join(", ")}`,
      );
      return;
    }
    report(remaining, [...blocked].sort().join(" / ") || "ไม่มีคาบสอนให้จัด");
  }

  for (const pair of pairs) {
    for (const subject of shuffle(state.subjects.filter((item) => item.isCommon), random)) scheduleSubject(pair, subject);
  }
  for (const id of groupIds) {
    const paired = pairs.some((pair) => pair.includes(id));
    for (const subject of shuffle(state.subjects, random)) {
      if (!paired || !subject.isCommon) scheduleSubject([id], subject);
    }
  }
  return Object.assign(plan, { unplaced, requirements: state.signature, termId: state.termId });
}

// จุดเรียกสร้างตารางสำหรับกลุ่มเรียนเดียว โดยส่งผลและรายการคาบที่จัดไม่ครบกลับไปให้หน้าหรือ API
export async function generateSchedule(classGroupId: number, db: Db = prisma, seed?: number, termId?: number | null) {
  const plan = await generate([classGroupId], [], db, seed, termId);
  return Object.assign(plan.get(classGroupId)!, { unplaced: plan.unplaced, requirements: plan.requirements, termId: plan.termId });
}

// ตรวจรูปแบบคู่กลุ่มเรียนก่อนส่งให้ตัวจัดตารางจัดวิชาที่เรียนร่วมกัน
export async function generateSchedulePaired(pairs: number[][], db: Db = prisma, seed?: number, termId?: number | null) {
  const groupIds = pairs.flat();
  if (pairs.some((pair) => pair.length !== 2) || new Set(groupIds).size !== groupIds.length) {
    throw new Error("แต่ละคู่ต้องมีสองกลุ่มและกลุ่มต้องไม่ซ้ำกัน");
  }
  return generate(groupIds, pairs, db, seed, termId);
}

// บันทึกผลตารางเรียนที่ผ่านการสร้างลงฐานข้อมูลของ workspace
export async function saveSchedule(classGroupId: number, assignments: PendingPlan<Assignment[]>, db = prisma, termId?: number | null) {
  await saveAllSchedules(Object.assign(new Map([[classGroupId, assignments]]), {
    unplaced: assignments.unplaced,
    requirements: assignments.requirements,
    termId: termId !== undefined ? termId : assignments.termId,
  }), db);
}

// ตรวจแผนกับกฎและข้อมูลปัจจุบันอีกครั้งใน transaction แล้วจึงแทนที่/บันทึกคาบ เพื่อไม่บันทึกแผนเก่าหรือชนกัน
export async function saveAllSchedules(plan: PendingPlan<AssignmentMap>, db = prisma, termId?: number | null) {
  if (plan.unplaced?.length) {
    const details = plan.unplaced.map((item) =>
      `${item.subjectName} (กลุ่ม ${item.groupIds.join(", ")}): ขาด ${item.missingPeriods} คาบ — ${item.reason}`);
    throw new Error(`จัดตารางไม่ครบ: ${details.join("; ")}`);
  }
  if (!plan.size) return;

  const targets = [...plan.keys()];
  const assignments: Assignment[] = [];
  // ตรวจว่า ID เป็นจำนวนเต็มบวกที่ใช้ค้นหารายการได้.
  const validId = (id: number) => Number.isInteger(id) && id > 0 && id <= 2147483647;
  for (const [id, rows] of plan) {
    if (!validId(id) || (!rows.length && plan.requirements === undefined)) throw new Error(`Invalid group or empty schedule: ${id}`);
    for (const row of rows) {
      const ids = groupIdsFor(row);
      if (!ids.includes(id) || new Set(ids).size !== ids.length ||
        ids.some((gid) => !validId(gid) || !plan.get(gid)?.includes(row)) ||
        ![row.subjectId, row.roomId, row.periodId].every(validId) || !DAYS.includes(row.dayOfWeek) ||
        (row.teacherId !== undefined && !validId(row.teacherId))) {
        throw new Error(`Invalid schedule entry for group ${id}`);
      }
      if (row.classGroupId === id) assignments.push(row);
    }
  }

  const targetTermId = termId !== undefined ? termId : plan.termId;
  await db.$transaction(async (tx) => {
    const state = await loadState(tx, targets, targetTermId);
    if (plan.requirements !== undefined && state.signature !== plan.requirements) {
      throw new Error("Schedule requirements changed");
    }
    for (const row of assignments) {
      const ids = groupIdsFor(row);
      const { dayOfWeek: day, periodId, roomId, teacherId } = row;
      const subject = state.subjectById.get(row.subjectId);
      const roomPolicy = subject ? state.subjectRoomPolicy(subject) : undefined;
      if (!subject || subject.subjectType === "INTERNSHIP" || !ids.every((id) => state.requirements.get(id)?.has(row.subjectId) && state.eligible(id, subject) && state.groupFree(id, day, periodId)) ||
        !state.roomFree(roomId, day, periodId) ||
        !roomPolicy || roomPolicy.conflicts.length > 0 || !roomPolicy.allowedRoomIds.has(roomId) ||
        (row.pairedMode !== undefined && (!subject.isCommon || subject.pairedMode !== row.pairedMode || teacherId === undefined)) ||
        (row.sharedGroupId !== undefined && row.pairedMode !== "SHARED_ROOM") ||
        (teacherId === undefined && subject.teacherSubjects.length > 0) ||
        (teacherId !== undefined && (!subject.teacherSubjects.some((link) => link.teacherId === teacherId) ||
          !state.teacherFree(teacherId, day, [periodId])))) {
        throw new Error(`Schedule conflict for group ${row.classGroupId}, day ${day}, period ${periodId}`);
      }
      state.reserve(ids, roomId, day, periodId, teacherId);
    }

    if (state.replaceIds.length) {
      await tx.schedule.deleteMany({ where: { id: { in: state.replaceIds } } });
    }
    const termField = state.hasTermSupport ? { termId: state.termId } : {};
    const ordinary: Array<Omit<Assignment, "sharedGroupId" | "pairedMode"> & { termId?: number | null }> = [];
    for (const { sharedGroupId, pairedMode, ...data } of assignments) {
      if (sharedGroupId === undefined) {
        ordinary.push({ ...data, ...termField });
        continue;
      }
      const row = await tx.schedule.create({ data: { ...data, ...termField }, select: { id: true } });
      // The migration's trigger already links the primary group with NEW.termId.
      await tx.scheduleGroup.create({ data: {
        ...termField,
        scheduleId: row.id, classGroupId: sharedGroupId, dayOfWeek: data.dayOfWeek, periodId: data.periodId,
      } });
    }
    if (ordinary.length) await tx.schedule.createMany({ data: ordinary });
  });
}
