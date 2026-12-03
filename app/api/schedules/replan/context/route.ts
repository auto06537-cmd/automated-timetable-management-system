// API endpoint /schedules/replan/context; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { positiveInt, scheduleForGroup, scheduleInclude, scheduleOrder } from "../../data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // โหลดข้อมูลตารางและข้อจำกัดที่จำเป็นต่อการย้ายคาบ.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านข้อมูลปัจจุบันที่หน้า preview ใช้เลือกและแสดงตำแหน่งย้ายคาบ
export async function GET(req: NextRequest) {
  const scope = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!scope.ok) return scope.error;

  const rawGroup = req.nextUrl.searchParams.get("classGroupId");
  const classGroupId = positiveInt(rawGroup);
  if (rawGroup !== null && !classGroupId) return reply({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, 400);

  const parsedTerm = parseOptionalTermId((req.nextUrl.searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);

  const { prisma } = scope;
  const termScope = await resolveWorkspaceTermId(prisma, scope.workspaceId, parsedTerm);
  if (!termScope.ok) return reply({ error: termScope.error }, 400);

  try {
    if (classGroupId) {
      const schedules = await prisma.schedule.findMany({
        where: { termId: termScope.termId, ...scheduleForGroup(classGroupId) },
        include: { ...scheduleInclude, teacher: { select: { name: true } } },
        orderBy: scheduleOrder,
      });
      return reply({ schedules, termId: termScope.termId });
    }

    const [groups, periods, rooms] = await Promise.all([
      prisma.classGroup.findMany({ select: { id: true, name: true, year: true }, orderBy: [{ year: "asc" }, { name: "asc" }] }),
      prisma.period.findMany({ select: { id: true, periodNo: true, startTime: true, endTime: true, isLunch: true }, orderBy: { periodNo: "asc" } }),
      prisma.room.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ]);
    return reply({ groups, periods, rooms, hasLegacyTools: scope.role === "LEGACY_ADMIN" });
  } catch {
    return reply({ error: "โหลดข้อมูลสำหรับย้ายคาบไม่ได้ กรุณาลองใหม่" }, 503);
  }
}
