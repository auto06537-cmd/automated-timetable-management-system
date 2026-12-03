// API endpoint /generate; handler comments below explain request checks and responses.
import { noClassroomTimetable } from "@/lib/school-calendar";
import { newGenerationSeed, parseGenerationSeed } from "@/lib/schedule-seed";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";
import { generateSchedule, saveSchedule } from "@/lib/scheduler";
import { isObject, positiveInt, scheduleForGroup, scheduleInclude, scheduleOrder } from "../schedules/data";

// API สร้างตารางของกลุ่มที่ระบุ: ตรวจสิทธิ์และคำขอ แล้วเรียกตัวจัดตารางและบันทึกผลเมื่อจัดครบ
export async function POST(req: NextRequest) {
  // โหลดขอบเขต workspace และข้อกำหนดก่อนเรียกตัวจัดตาราง.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const body: unknown = await req.json().catch(() => null);
  const id = isObject(body) ? positiveInt(body.classGroupId) : undefined;
  if (!id) return NextResponse.json({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, { status: 400 });

  const requested = isObject(body) ? body.seed : undefined;
  const supplied = parseGenerationSeed(requested);
  if (requested !== undefined && supplied === undefined) {
    return NextResponse.json({ error: "ค่า seed ต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 2147483647" }, { status: 400 });
  }
  const seed = supplied ?? newGenerationSeed();

  const parsedTerm = parseOptionalTermId((isObject(body) ? body.termId : undefined) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") {
    return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  }
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) {
    return NextResponse.json({ error: termScope.error }, { status: 400 });
  }

  const group = await prisma.classGroup.findUnique({ where: { id } });
  if (!group) return NextResponse.json({ error: "ไม่พบกลุ่มเรียน" }, { status: 404 });

  if (noClassroomTimetable(group)) {
    return NextResponse.json({ ok: true, seed, skipped: true, count: 0, schedules: [] });
  }

  try {
    const assignments = await generateSchedule(id, prisma, seed, termScope.termId);
    if (assignments.unplaced.length) {
      return NextResponse.json({ error: "จัดตารางไม่ครบ", seed, unplaced: assignments.unplaced }, { status: 422 });
    }
    await saveSchedule(id, assignments, prisma, termScope.termId);
    const schedules = await prisma.schedule.findMany({
      where: { termId: termScope.termId, ...scheduleForGroup(id) },
      include: scheduleInclude,
      orderBy: scheduleOrder,
    });
    return NextResponse.json({ ok: true, seed, termId: termScope.termId, count: schedules.length, schedules });
  } catch (error) {
    console.error("Generate error:", error);
    return NextResponse.json({ error: "จัดตารางไม่สำเร็จ", seed }, { status: 500 });
  }
}
