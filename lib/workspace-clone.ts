// โมดูลนี้คัดลอกข้อมูลตั้งต้นระหว่าง workspace.
import type { Prisma } from "@prisma/client";

type Db = Prisma.TransactionClient;

// ค้นหารายการต้นทางจาก ID ขณะคัดลอก workspace.
function lookup(map: Map<number, number>, id: number) {
  const result = map.get(id);
  if (result === undefined) throw new Error("Missing workspace clone reference");
  return result;
}

// แทน ID เดิมด้วย ID ใหม่ในข้อมูลที่คัดลอก.
function remap<K>(
  rows: { id: number }[], copies: { id: number }[],
  sourceKey: (index: number) => K, targetKey: (index: number) => K,
) {
  const byKey = new Map(copies.map((row, index) => [targetKey(index), row.id]));
  return new Map(rows.map((row, index) => {
    const id = byKey.get(sourceKey(index));
    if (id === undefined) throw new Error("Missing workspace clone row");
    return [row.id, id];
  }));
}

// คัดลอกข้อมูลตั้งต้นของ workspace ไปยัง workspace ปลายทาง
export async function cloneWorkspaceData(tx: Db, sourceId: number, workspaceId: number) {
  const scope = { where: { workspaceId: sourceId } };
  const [subjects, rooms, groups, periods, teachers] = await Promise.all([
    tx.subject.findMany(scope), tx.room.findMany(scope), tx.classGroup.findMany(scope),
    tx.period.findMany(scope), tx.teacher.findMany(scope),
  ]);
  if (subjects.length) await tx.subject.createMany({ data: subjects.map(({ id, ...row }) => ({ ...row, workspaceId })) });
  if (rooms.length) await tx.room.createMany({ data: rooms.map(({ id, ...row }) => ({ ...row, workspaceId })) });
  if (groups.length) await tx.classGroup.createMany({ data: groups.map(({ id, ...row }) => ({ ...row, workspaceId })) });
  if (periods.length) await tx.period.createMany({ data: periods.map(({ id, ...row }) => ({ ...row, workspaceId })) });
  if (teachers.length) await tx.teacher.createMany({ data: teachers.map(({ id, ...row }) => ({ ...row, workspaceId })) });

  const dest = { where: { workspaceId } };
  const [newSubjects, newRooms, newGroups, newPeriods, newTeachers] = await Promise.all([
    tx.subject.findMany(dest), tx.room.findMany(dest), tx.classGroup.findMany(dest),
    tx.period.findMany(dest), tx.teacher.findMany(dest),
  ]);
  const subjectId = remap(subjects, newSubjects, i => subjects[i].code, i => newSubjects[i].code);
  const roomId = remap(rooms, newRooms, i => rooms[i].name, i => newRooms[i].name);
  const groupId = remap(groups, newGroups, i => groups[i].name, i => newGroups[i].name);
  const periodId = remap(periods, newPeriods, i => periods[i].periodNo, i => newPeriods[i].periodNo);
  const teacherId = remap(teachers, newTeachers, i => teachers[i].code, i => newTeachers[i].code);

  const [years, requirements, links, busy, locks, roomRules, schedules, associations] = await Promise.all([
    tx.subjectYear.findMany(scope), tx.classGroupSubject.findMany(scope), tx.teacherSubject.findMany(scope),
    tx.teacherBusy.findMany(scope), tx.lockedSlot.findMany(scope), tx.subjectRoomRule.findMany(scope),
    tx.schedule.findMany(scope), tx.scheduleGroup.findMany(scope),
  ]);
  if (years.length) await tx.subjectYear.createMany({ data: years.map(row => ({ ...row, workspaceId, subjectId: lookup(subjectId, row.subjectId) })) });
  if (requirements.length) await tx.classGroupSubject.createMany({ data: requirements.map(row => ({
    ...row, workspaceId, subjectId: lookup(subjectId, row.subjectId), classGroupId: lookup(groupId, row.classGroupId),
  })) });
  if (links.length) await tx.teacherSubject.createMany({ data: links.map(({ id, ...row }) => ({
    ...row, workspaceId, teacherId: lookup(teacherId, row.teacherId), subjectId: lookup(subjectId, row.subjectId),
  })) });
  if (busy.length) await tx.teacherBusy.createMany({ data: busy.map(({ id, ...row }) => ({
    ...row, workspaceId, teacherId: lookup(teacherId, row.teacherId), periodId: lookup(periodId, row.periodId),
  })) });
  if (locks.length) await tx.lockedSlot.createMany({ data: locks.map(({ id, ...row }) => ({
    ...row, workspaceId, classGroupId: lookup(groupId, row.classGroupId), periodId: lookup(periodId, row.periodId),
    subjectId: row.subjectId === null ? null : lookup(subjectId, row.subjectId),
  })) });
  if (roomRules.length) await tx.subjectRoomRule.createMany({ data: roomRules.map(({ id, createdAt, ...row }) => ({
    ...row, workspaceId, subjectId: lookup(subjectId, row.subjectId), roomId: lookup(roomId, row.roomId),
  })) });
  if (!schedules.length) return;

  const inserted = schedules.map(({ id, ...row }) => ({
    ...row, workspaceId, classGroupId: lookup(groupId, row.classGroupId), periodId: lookup(periodId, row.periodId),
    subjectId: lookup(subjectId, row.subjectId), roomId: lookup(roomId, row.roomId),
    teacherId: row.teacherId === null ? null : lookup(teacherId, row.teacherId),
  }));
  await tx.schedule.createMany({ data: inserted });
  const copied = await tx.schedule.findMany(dest);
  // ช่วยประมวลผล key เพื่อให้โมดูลตรวจหรือบันทึกข้อมูลได้.
  const key = (row: { classGroupId: number; dayOfWeek: number; periodId: number }) =>
    `${row.classGroupId}:${row.dayOfWeek}:${row.periodId}`;
  const scheduleId = remap(schedules, copied, i => key(inserted[i]), i => key(copied[i]));
  const primary = new Map(schedules.map(row => [row.id, row.classGroupId]));
  const secondary = associations.filter(row => row.classGroupId !== primary.get(row.scheduleId));
  if (secondary.length) await tx.scheduleGroup.createMany({ data: secondary.map(row => ({
    ...row, workspaceId, scheduleId: lookup(scheduleId, row.scheduleId),
    classGroupId: lookup(groupId, row.classGroupId), periodId: lookup(periodId, row.periodId),
  })) });
}
