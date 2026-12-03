// โมดูลนี้ตรวจและบันทึกข้อมูลนำเข้าใน workspace.
import type { WorkspaceQueries } from "./workspace-prisma";
import { importKey, splitSubjectCodes, type ImportChange, type ImportIssue, type ImportRow, type ImportType } from "./excel-import-contract";

import { isSubjectEligible } from "./group-subject-requirements";

type Fields = Record<string, string>;

// ตรวจข้อมูลนำเข้าเทียบกับข้อมูลใน workspace และรายงานรายการผิดพลาด
export async function inspectImport(tx: WorkspaceQueries, type: ImportType, rows: ImportRow[]) {
  // แปลงแถวจาก workbook ให้เป็นข้อมูลที่ระบบตรวจและนำเข้าได้.
  const keyColumn = importKey(type);
  const keys = rows.map(({ values }) => values[keyColumn]);
  const prior = new Map<string, Fields>();
  const subjectIds = new Map<string, number>();
  const issues: ImportIssue[] = [];
  if (type === "subjects") {
    const data = await tx.subject.findMany({
      where: { code: { in: keys } },
      include: {
        eligibleYears: { orderBy: { year: "asc" } },
        groupRequirements: { select: { classGroup: { select: { year: true } } } },
      },
    });
    const byCode = new Map(data.map(subject => [subject.code, subject]));
    for (const { row, values } of rows) {
      const years = values.eligibleYears?.split(",").map(Number);
      if (years?.length && values.eligibleYears && byCode.get(values.code)?.groupRequirements.some(entry => !years.includes(entry.classGroup.year))) {
        issues.push({ row, column: "eligibleYears", message: "บางกลุ่มที่กำหนดให้เรียนวิชานี้อยู่นอกชั้นปีที่ระบุ" });
      }
    }
    for (const item of data) prior.set(item.code, {
      code: item.code, name: item.name, periodsPerWeek: String(item.periodsPerWeek),
      isCommon: String(item.isCommon), pairedMode: item.pairedMode ?? "", eligibleYears: item.eligibleYears.map(rule => rule.year).join(","),
    });
  } else if (type === "classgroups") {
    const [data, periods] = await Promise.all([
      tx.classGroup.findMany({ where: { name: { in: keys } } }),
      tx.period.findMany({ where: { isLunch: false }, select: { periodNo: true } }),
    ]);
    const validPeriods = new Set(periods.map(period => String(period.periodNo)));
    for (const item of data) prior.set(item.name, {
      name: item.name, year: String(item.year), pairKey: item.pairKey ?? "",
      maxEndPeriod: item.maxEndPeriod === null ? "" : String(item.maxEndPeriod),
    });
    for (const { row, values } of rows) {
      if (values.maxEndPeriod && !validPeriods.has(values.maxEndPeriod)) {
        issues.push({ row, column: "maxEndPeriod", message: "ไม่พบคาบสิ้นสุดที่เปิดให้เรียน" });
      }
    }
  } else if (type === "requirements") {
    const groupNames = [...new Set(rows.map(({ values }) => values.groupName))];
    const subjectCodes = [...new Set(rows.map(({ values }) => values.subjectCode))];
    const [groups, subjects] = await Promise.all([
      tx.classGroup.findMany({ where: { name: { in: groupNames } }, include: { subjectRequirements: true } }),
      tx.subject.findMany({ where: { code: { in: subjectCodes } }, include: { eligibleYears: true } }),
    ]);
    const groupByName = new Map(groups.map(group => [group.name, group]));
    const subjectByCode = new Map(subjects.map(subject => [subject.code, subject]));
    const existing = new Map(groups.flatMap(group => group.subjectRequirements.map(req =>
      [JSON.stringify([group.id, req.subjectId]), req.periodsPerWeek] as const)));
    const changes: ImportChange[] = [];
    for (const { row, values } of rows) {
      const group = groupByName.get(values.groupName);
      const subject = subjectByCode.get(values.subjectCode);
      if (!group) issues.push({ row, column: "groupName", message: "ไม่พบกลุ่มเรียนในชุดงาน" });
      if (!subject) issues.push({ row, column: "subjectCode", message: "ไม่พบรหัสวิชาในชุดงาน" });
      if (!group || !subject) continue;
      if (!isSubjectEligible(subject, group.year)) {
        issues.push({ row, column: "subjectCode", message: "วิชานี้ไม่เปิดให้ชั้นปีของกลุ่ม" });
        continue;
      }
      const after = { ...values, classGroupId: String(group.id), subjectId: String(subject.id) };
      const key = JSON.stringify([group.id, subject.id]);
      const count = existing.get(key);
      changes.push({
        row, key: `${group.name} · ${subject.code}`, after,
        before: count === undefined ? null : { ...after, periodsPerWeek: String(count) },
        action: count === undefined ? "add" : String(count) === values.periodsPerWeek ? "unchanged" : "update",
      });
    }
    return { changes, issues, subjectIds };
  } else if (type === "rooms") {
    const data = await tx.room.findMany({ where: { name: { in: keys } } });
    for (const item of data) prior.set(item.name, { name: item.name, capacity: String(item.capacity) });
  } else {
    const [data, subjects] = await Promise.all([
      tx.teacher.findMany({
        where: { code: { in: keys } },
        include: { teacherSubjects: { select: { subject: { select: { code: true } } } } },
      }),
      tx.subject.findMany({ select: { id: true, code: true } }),
    ]);
    for (const subject of subjects) subjectIds.set(subject.code, subject.id);
    for (const item of data) prior.set(item.code, {
      code: item.code, name: item.name, maxPeriodsPerDay: String(item.maxPeriodsPerDay),
      subjectCodes: item.teacherSubjects.map(link => link.subject.code).sort().join(","),
    });
    for (const { row, values } of rows) {
      for (const code of splitSubjectCodes(values.subjectCodes)) {
        if (!subjectIds.has(code)) issues.push({ row, column: "subjectCodes", message: `ไม่พบรหัสวิชา ${code}` });
      }
    }
  }
  const defaults: Record<ImportType, Fields> = {
    subjects: { isCommon: "false", pairedMode: "", eligibleYears: "" },
    requirements: {},
    classgroups: { pairKey: "", maxEndPeriod: "" },
    rooms: { capacity: "40" },
    teachers: { maxPeriodsPerDay: "4", subjectCodes: "" },
  };
  const changes: ImportChange[] = rows.map(({ row, values }) => {
    const key = values[keyColumn];
    const before = prior.get(key) ?? null;
    const after = { ...defaults[type], ...before };
    for (const [column, value] of Object.entries(values)) if (value !== "") after[column] = value;
    if (type === "subjects" && after.isCommon === "false") after.pairedMode = "";
    if (type === "teachers") after.subjectCodes = splitSubjectCodes([before?.subjectCodes, values.subjectCodes].filter(Boolean).join(",")).join(",");
    const action = !before ? "add" : Object.keys(after).some(column => after[column] !== before[column]) ? "update" : "unchanged";
    return { row, key, action, before, after };
  });
  return { changes, issues, subjectIds };
}

// บันทึกรายการนำเข้าที่ผ่านการตรวจลงฐานข้อมูลของ workspace
export async function applyImport(
  tx: WorkspaceQueries, type: ImportType, changes: ImportChange[], subjectIds: Map<string, number>, workspaceId: number,
) {
  for (const change of changes) {
    if (change.action === "unchanged") continue;
    const a = change.after;
    if (type === "subjects") {
      const data = { name: a.name, periodsPerWeek: Number(a.periodsPerWeek), isCommon: a.isCommon === "true", pairedMode: a.pairedMode || null };
      const subject = await tx.subject.upsert({
        where: { workspaceId_code: { workspaceId, code: a.code } },
        create: { code: a.code, ...data }, update: data, select: { id: true },
      });
      if (a.eligibleYears !== (change.before?.eligibleYears ?? "")) {
        await tx.subjectYear.deleteMany({ where: { subjectId: subject.id } });
        if (a.eligibleYears) {
          await tx.subjectYear.createMany({ data: a.eligibleYears.split(",").map(year => ({ subjectId: subject.id, year: Number(year) })) });
        }
      }
    } else if (type === "requirements") {
      const keys = { classGroupId: Number(a.classGroupId), subjectId: Number(a.subjectId) };
      const data = { periodsPerWeek: Number(a.periodsPerWeek) };
      await tx.classGroupSubject.upsert({ where: { classGroupId_subjectId: keys }, create: { ...keys, ...data }, update: data });
    } else if (type === "classgroups") {
      const data = { year: Number(a.year), pairKey: a.pairKey || null, maxEndPeriod: a.maxEndPeriod ? Number(a.maxEndPeriod) : null };
      await tx.classGroup.upsert({ where: { workspaceId_name: { workspaceId, name: a.name } }, create: { name: a.name, ...data }, update: data });
    } else if (type === "rooms") {
      const data = { capacity: Number(a.capacity) };
      await tx.room.upsert({ where: { workspaceId_name: { workspaceId, name: a.name } }, create: { name: a.name, ...data }, update: data });
    } else {
      const data = { name: a.name, maxPeriodsPerDay: Number(a.maxPeriodsPerDay) };
      const teacher = await tx.teacher.upsert({ where: { workspaceId_code: { workspaceId, code: a.code } }, create: { code: a.code, ...data }, update: data, select: { id: true } });
      const existing = new Set(splitSubjectCodes(change.before?.subjectCodes ?? ""));
      for (const code of splitSubjectCodes(a.subjectCodes)) {
        if (existing.has(code)) continue;
        const subjectId = subjectIds.get(code);
        if (subjectId === undefined) throw new Error("Missing subject");
        await tx.teacherSubject.create({ data: { teacherId: teacher.id, subjectId } });
      }
    }
  }
}
