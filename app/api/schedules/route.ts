// API endpoint /schedules; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";
import { positiveInt, scheduleForGroup, scheduleInclude, scheduleOrder } from "./data";

export const dynamic = "force-dynamic";

// อ่านรายการคาบในตารางตาม workspace, ภาคเรียน และตัวกรองที่ส่งมา
export async function GET(req: NextRequest) {
  // ค้นหาตารางตามกลุ่มหรือภาคเรียนที่ผู้ใช้กำลังทำงาน.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const raw = req.nextUrl.searchParams.get("classGroupId");
  const id = positiveInt(raw);
  if (raw !== null && !id) return NextResponse.json({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, { status: 400 });

  const parsedTerm = parseOptionalTermId((req.nextUrl.searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) return NextResponse.json({ error: termScope.error }, { status: 400 });

  const schedules = await prisma.schedule.findMany({
    where: {
      termId: termScope.termId,
      ...(id ? scheduleForGroup(id) : {}),
    },
    include: scheduleInclude,
    orderBy: scheduleOrder,
  });
  return NextResponse.json(schedules);
}

// ลบตารางของกลุ่มหรือภาคเรียนตามขอบเขตที่ตรวจสอบจากคำขอ
export async function DELETE(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = positiveInt(req.nextUrl.searchParams.get("classGroupId"));
  if (!id) return NextResponse.json({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, { status: 400 });

  const parsedTerm = parseOptionalTermId((req.nextUrl.searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) return NextResponse.json({ error: termScope.error }, { status: 400 });

  return prisma.$transaction(async (tx) => {
    const scope = { ...scheduleForGroup(id), termId: termScope.termId, isLocked: false };
    const shared = await tx.schedule.findFirst({
      where: { ...scope, groups: { some: { classGroupId: { not: id } } } },
    });
    if (shared) {
      return NextResponse.json({ error: "มีคาบเรียนรวม กรุณาลบคาบนั้นโดยระบุรหัสคาบ" }, { status: 409 });
    }
    await tx.schedule.deleteMany({ where: scope });
    return NextResponse.json({ ok: true });
  });
}
