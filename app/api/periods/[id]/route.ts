// API endpoint /periods/[id]; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { validatePeriodWindow } from "@/lib/period-time";
import { NextRequest, NextResponse } from "next/server";

type RouteContext = { params: { id: string } };

// แปลงชนิดข้อผิดพลาดเป็นรหัส HTTP ที่ route ใช้ตอบกลับ.
function errorCode(error: unknown) {
  // ตรวจรหัสคาบและเงื่อนไขการใช้งานก่อนแก้ไขหรือลบ.
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

// ตรวจและแก้ไขเวลา/คุณสมบัติของคาบเรียนที่ระบุ
export async function PUT(req: NextRequest, { params }: RouteContext) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ error: "ไม่พบคาบเรียน" }, { status: 404 });
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "ข้อมูลไม่ครบ" }, { status: 400 });
    }
    const existing = await prisma.period.findMany({
      select: { id: true, periodNo: true, startTime: true, endTime: true },
    });
    const check = validatePeriodWindow(
      body as { periodNo: unknown; startTime: unknown; endTime: unknown },
      existing,
      id,
    );
    if (!check.ok) {
      return NextResponse.json({ error: check.error }, { status: check.status });
    }

    const affectedDraftSchedules = await prisma.schedule.count({ where: { periodId: id } });
    const period = await prisma.period.update({
      where: { id },
      data: {
        periodNo: check.periodNo,
        startTime: check.startTime,
        endTime: check.endTime,
        isLunch: Boolean((body as { isLunch?: unknown }).isLunch),
      },
    });
    return NextResponse.json({ ...period, affectedDraftSchedules });
  } catch (error) {
    if (errorCode(error) === "P2025") {
      return NextResponse.json({ error: "ไม่พบคาบเรียน" }, { status: 404 });
    }
    if (errorCode(error) === "P2002") {
      return NextResponse.json({ error: "หมายเลขคาบนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลคาบเรียนได้ในขณะนี้" }, { status: 500 });
  }
}

// ลบคาบเรียนที่ระบุเมื่อยังไม่มีข้อมูลอื่นอ้างอิงขัดกับการลบ
export async function DELETE(req: NextRequest, { params }: RouteContext) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json({ error: "ไม่พบคาบเรียน" }, { status: 404 });
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const period = await tx.period.findUnique({ where: { id }, select: { id: true } });
      if (!period) return NextResponse.json({ error: "ไม่พบคาบเรียน" }, { status: 404 });

      const [schedules, lockedSlots, teacherBusy] = await Promise.all([
        tx.schedule.count({ where: { periodId: id } }),
        tx.lockedSlot.count({ where: { periodId: id } }),
        tx.teacherBusy.count({ where: { periodId: id } }),
      ]);
      if (schedules || lockedSlots || teacherBusy) {
        return NextResponse.json(
          { error: "ไม่สามารถลบคาบนี้ได้ เนื่องจากมีตารางหรือข้อมูลอื่นอ้างอิงอยู่" },
          { status: 409 },
        );
      }

      await tx.period.delete({ where: { id } });
      return NextResponse.json({ ok: true });
    });
  } catch (error) {
    if (errorCode(error) === "P2003") {
      return NextResponse.json(
        { error: "ไม่สามารถลบคาบนี้ได้ เนื่องจากมีข้อมูลอ้างอิงอยู่" },
        { status: 409 },
      );
    }
    if (errorCode(error) === "P2025") {
      return NextResponse.json({ error: "ไม่พบคาบเรียน" }, { status: 404 });
    }
    return NextResponse.json({ error: "ไม่สามารถลบคาบเรียนได้ในขณะนี้" }, { status: 500 });
  }
}
