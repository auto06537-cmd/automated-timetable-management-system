// API endpoint /room-usage; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// สรุปการใช้ห้องตามคาบและเงื่อนไขตัวกรองของ workspace
export async function GET(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const parsedTerm = parseOptionalTermId((searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) return NextResponse.json({ error: termScope.error }, { status: 400 });

  const rooms = await prisma.room.findMany({ orderBy: { name: "asc" } });
  const periods = await prisma.period.findMany({ where: { isLunch: false }, orderBy: { periodNo: "asc" } });

  const schedules = await prisma.schedule.findMany({
    where: { termId: termScope.termId },
    include: { subject: true, classGroup: true, period: true },
  });

  // จัดกลุ่มตามห้อง -> วัน -> คาบ
  const usage: Record<number, Record<string, { subject: string; classGroup: string }>> = {};
  for (const room of rooms) usage[room.id] = {};

  for (const s of schedules) {
    if (!usage[s.roomId]) usage[s.roomId] = {};
    const key = `${s.dayOfWeek}-${s.periodId}`;
    usage[s.roomId][key] = { subject: s.subject.name, classGroup: s.classGroup.name };
  }

  // สรุป % การใช้งานต่อห้อง
  const totalSlots = 5 * periods.length;
  const summary = rooms.map((r) => {
    const usedCount = Object.keys(usage[r.id] ?? {}).length;
    return {
      roomId: r.id,
      roomName: r.name,
      used: usedCount,
      total: totalSlots,
      percent: totalSlots > 0 ? Math.round((usedCount / totalSlots) * 100) : 0,
    };
  });

  return NextResponse.json({ rooms, periods, usage, summary });
}
