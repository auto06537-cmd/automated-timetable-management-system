// API endpoint /generate-all; handler comments below explain request checks and responses.
import { noClassroomTimetable } from "@/lib/school-calendar";
import { newGenerationSeed, parseGenerationSeed } from "@/lib/schedule-seed";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";
import { generateSchedule, saveSchedule, generateSchedulePaired, saveAllSchedules } from "@/lib/scheduler";
import { isObject, positiveInt } from "../schedules/data";

type GroupResult = {
  classGroup: string;
  count: number;
  success: boolean;
  skipped?: boolean;
  error?: string;
  unplaced?: Awaited<ReturnType<typeof generateSchedule>>["unplaced"];
};

// API สร้างตารางหลายกลุ่ม จัดกลุ่มที่จับคู่ร่วมกันก่อน แล้วสรุปผลแยกตามกลุ่มเรียน
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  let body: unknown;
  try {
    const text = await req.text();
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, { status: 400 });
  }
  if (!isObject(body) || Object.keys(body).some((key) => key !== "year" && key !== "usePairing" && key !== "seed" && key !== "termId")) {
    return NextResponse.json({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, { status: 400 });
  }
  const year = positiveInt(body.year);
  if ((body.year !== undefined && !year) ||
      (body.usePairing !== undefined && typeof body.usePairing !== "boolean")) {
    return NextResponse.json({ error: "ชั้นปีหรือโหมดจับคู่ไม่ถูกต้อง" }, { status: 400 });
  }

  const parsedTerm = parseOptionalTermId((body.termId) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") {
    return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  }
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) {
    return NextResponse.json({ error: termScope.error }, { status: 400 });
  }

  const supplied = parseGenerationSeed(body.seed);
  if (body.seed !== undefined && supplied === undefined) {
    return NextResponse.json({ error: "ค่า seed ต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 2147483647" }, { status: 400 });
  }
  const seed = supplied ?? newGenerationSeed();

  const groups = await prisma.classGroup.findMany({
    where: year === undefined ? {} : { year },
    orderBy: [{ year: "asc" }, { name: "asc" }, { id: "asc" }],
  });
  if (year !== undefined && !groups.length) {
    return NextResponse.json({ error: `ไม่พบกลุ่มเรียนชั้นปี ${year}` }, { status: 400 });
  }

  const usePairing = body.usePairing ?? (year !== undefined);
  const groupsByPair = new Map<string, typeof groups>();
  for (const group of groups) {
    if (!usePairing || !group.pairKey) continue;
    const key = `${group.year}:${group.pairKey}`;
    const members = groupsByPair.get(key) ?? [];
    members.push(group);
    groupsByPair.set(key, members);
  }

  const pairs: number[][] = [];
  const invalidPairGroupIds = new Set<number>();
  const resultsById = new Map<number, GroupResult>();
  const failureKinds = new Map<number, "validation" | "runtime">();

  for (const group of groups) {
    if (noClassroomTimetable(group)) {
      resultsById.set(group.id, { classGroup: group.name, count: 0, success: true, skipped: true });
    }
  }

  for (const members of groupsByPair.values()) {
    // Pairing follows the existing deterministic group order. A trailing odd member
    // is invalid and must not silently fall back to ordinary single-group generation.
    const completeMemberCount = members.length - (members.length % 2);
    for (let i = 0; i < completeMemberCount; i += 2) {
      const pair = [members[i], members[i + 1]];
      if (!pair.some(noClassroomTimetable)) pairs.push(pair.map(group => group.id));
    }
    if (members.length % 2 === 1) {
      const unmatched = members[members.length - 1];
      if (noClassroomTimetable(unmatched)) continue;
      invalidPairGroupIds.add(unmatched.id);
      resultsById.set(unmatched.id, {
        classGroup: unmatched.name,
        count: 0,
        success: false,
        error: `จับคู่ไม่ครบสำหรับ pairKey ${unmatched.pairKey}`,
      });
      failureKinds.set(unmatched.id, "validation");
    }
  }

  const pairedIds = new Set(pairs.flat());
  if (pairs.length) {
    try {
      const plan = await generateSchedulePaired(pairs, prisma, seed, termScope.termId);
      if (plan.unplaced.length) {
        for (const group of groups) {
          if (!pairedIds.has(group.id)) continue;
          const groupUnplaced = plan.unplaced.filter((item) => item.groupIds.includes(group.id));
          resultsById.set(group.id, {
            classGroup: group.name,
            count: 0,
            success: false,
            error: groupUnplaced.length
              ? "มีวิชาที่จัดตารางคู่ไม่ครบ จึงไม่ได้บันทึกตารางของคู่"
              : "ไม่ได้บันทึกตารางคู่ เนื่องจากมีอีกกลุ่มในชุดจับคู่จัดตารางไม่ครบ",
            unplaced: groupUnplaced,
          });
          failureKinds.set(group.id, "validation");
        }
      } else {
        await saveAllSchedules(plan, prisma, termScope.termId);
        for (const group of groups) {
          if (!pairedIds.has(group.id)) continue;
          resultsById.set(group.id, {
            classGroup: group.name,
            count: plan.get(group.id)!.length,
            success: true,
          });
        }
      }
    } catch (error) {
      console.error("Generate paired error:", error);
      for (const group of groups) {
        if (!pairedIds.has(group.id)) continue;
        resultsById.set(group.id, {
          classGroup: group.name,
          count: 0,
          success: false,
          error: "จัดตารางคู่ไม่สำเร็จ",
        });
        failureKinds.set(group.id, "runtime");
      }
    }
  }

  for (const group of groups) {
    if (noClassroomTimetable(group) || pairedIds.has(group.id) || invalidPairGroupIds.has(group.id)) continue;
    try {
      const plan = await generateSchedule(group.id, prisma, seed, termScope.termId);
      if (plan.unplaced.length) {
        resultsById.set(group.id, {
          classGroup: group.name,
          count: 0,
          success: false,
          error: "จัดตารางไม่ครบ",
          unplaced: plan.unplaced,
        });
        failureKinds.set(group.id, "validation");
        continue;
      }
      await saveSchedule(group.id, plan, prisma, termScope.termId);
      resultsById.set(group.id, { classGroup: group.name, count: plan.length, success: true });
    } catch (error) {
      console.error("Generate group error:", error);
      resultsById.set(group.id, {
        classGroup: group.name,
        count: 0,
        success: false,
        error: "จัดตารางไม่สำเร็จ",
      });
      failureKinds.set(group.id, "runtime");
    }
  }

  const results = groups.map((group) => resultsById.get(group.id) ?? {
    classGroup: group.name,
    count: 0,
    success: false,
    error: "ไม่มีผลการจัดตาราง",
  });
  const successCount = results.filter((result) => result.success).length;
  const failureCount = results.length - successCount;
  const status = failureCount === 0 ? "success" : successCount > 0 ? "partial_success" : "failure";
  const totalPeriods = results.reduce((sum, result) => sum + result.count, 0);
  const responseStatus = status === "success"
    ? 200
    : status === "partial_success"
      ? 207
      : [...failureKinds.values()].includes("runtime") ? 500 : 422;

  return NextResponse.json({
    ok: status === "success",
    status,
    seed,
    successCount,
    failureCount,
    error: status === "partial_success"
      ? "จัดตารางได้บางกลุ่ม โปรดตรวจผลรายกลุ่ม"
      : status === "failure"
        ? "ไม่สามารถจัดตารางได้ โปรดตรวจเหตุผลรายกลุ่ม"
        : undefined,
    results,
    totalPeriods,
  }, { status: responseStatus });
}
