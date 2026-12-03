// API endpoint /periods; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { validatePeriodWindow } from "@/lib/period-time";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// อ่านรายการคาบเรียนและเวลาเรียงตามลำดับคาบ
export async function GET(req: NextRequest) {
  // อ่านหรือปรับช่วงเวลาคาบเรียนของ workspace.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const periods = await prisma.period.findMany({
    orderBy: { periodNo: "asc" },
    include: {
      _count: {
        select: { schedules: true, lockedSlots: true, teacherBusy: true },
      },
    },
  });
  return NextResponse.json(periods);
}

// ตรวจช่วงเวลาและเพิ่มคาบเรียนใหม่ใน workspace
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ครบ" }, { status: 400 });
    }
    const existing = await prisma.period.findMany({
      select: { id: true, periodNo: true, startTime: true, endTime: true },
    });
    const check = validatePeriodWindow(body as { periodNo: unknown; startTime: unknown; endTime: unknown }, existing);
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const period = await prisma.period.create({
      data: {
        periodNo: check.periodNo,
        startTime: check.startTime,
        endTime: check.endTime,
        isLunch: Boolean((body as { isLunch?: unknown }).isLunch),
      },
    });
    return NextResponse.json(period, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "หมายเลขคาบนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลคาบเรียนได้ในขณะนี้" }, { status: 500 });
  }
}
