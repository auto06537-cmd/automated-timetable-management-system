// API endpoint /teacher-schedule; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";
import { positiveInt, scheduleInclude, scheduleOrder } from "../schedules/data";

export const dynamic = "force-dynamic";

// อ่านตารางสอนที่ผู้ใช้ครูได้รับอนุญาตให้ดูตามบัญชีที่ผูกไว้
export async function GET(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const teacherId = positiveInt(searchParams.get("teacherId"));

  if (!teacherId) {
    return NextResponse.json({ error: "รหัสครูไม่ถูกต้อง" }, { status: 400 });
  }

  const parsedTerm = parseOptionalTermId((searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) return NextResponse.json({ error: termScope.error }, { status: 400 });

  const schedules = await prisma.schedule.findMany({
    where: { termId: termScope.termId, teacherId },
    include: scheduleInclude,
    orderBy: scheduleOrder,
  });

  // สรุปจำนวนคาบสอนต่อวัน
  const summary = [1, 2, 3, 4, 5].map((day) => ({
    day,
    count: schedules.filter((s) => s.dayOfWeek === day).length,
  }));

  return NextResponse.json({ schedules, summary, total: schedules.length });
}
