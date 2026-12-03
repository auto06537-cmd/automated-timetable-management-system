// API endpoint /year-overview; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// รวมข้อมูลตารางและความคืบหน้าตามชั้นปีสำหรับหน้าภาพรวม
export async function GET(req: NextRequest) {
  // รวมข้อมูลรายชั้นปีเพื่อให้หน้าภาพรวมแสดงตารางและข้อกำหนด.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const year = Number(searchParams.get("year") ?? 1);
  const parsedTerm = parseOptionalTermId((searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) return NextResponse.json({ error: termScope.error }, { status: 400 });

  const classGroups = await prisma.classGroup.findMany({
    where: { year },
    orderBy: { name: "asc" },
  });

  const periods = await prisma.period.findMany({
    orderBy: { periodNo: "asc" },
  });

  const groupIds = classGroups.map(g => g.id);

  const schedules = groupIds.length === 0
    ? []
    : await prisma.schedule.findMany({
        where: {
          termId: termScope.termId,
          OR: [
            { classGroupId: { in: groupIds } },
            { groups: { some: { classGroupId: { in: groupIds } } } },
          ],
        },
        include: {
          subject: true,
          room: true,
          period: true,
          groups: { include: { classGroup: true } },
        },
      });

  const lockedSlots = groupIds.length === 0
    ? []
    : await prisma.lockedSlot.findMany({
        where: { termId: termScope.termId, classGroupId: { in: groupIds } },
        include: { period: true },
      });

  return NextResponse.json({ classGroups, periods, schedules, lockedSlots, termId: termScope.termId });
}
