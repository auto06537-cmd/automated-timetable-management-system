// API endpoint /teachers/[id]/busy; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { NextRequest, NextResponse } from "next/server";

// เพิ่มคาบไม่ว่างของครู
// ตรวจและเพิ่มช่วงเวลาที่ครูไม่สะดวกสอน
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  // ตรวจช่วงเวลาที่ครูไม่ว่างก่อนบันทึกลงฐานข้อมูล.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { dayOfWeek, periodId, reason } = await req.json();
  const teacherId = Number(params.id);

  if (!dayOfWeek || !periodId) {
    return NextResponse.json({ error: "ต้องระบุวันและคาบ" }, { status: 400 });
  }

  const busy = await prisma.teacherBusy.create({
    data: { teacherId, dayOfWeek: Number(dayOfWeek), periodId: Number(periodId), reason },
  });
  return NextResponse.json(busy, { status: 201 });
}

// ลบคาบไม่ว่างของครู
// ลบช่วงเวลาที่ครูไม่สะดวกสอนตามรายการที่ระบุ
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const busyId = searchParams.get("busyId");
  if (!busyId) return NextResponse.json({ error: "ต้องระบุ busyId" }, { status: 400 });

  await prisma.teacherBusy.delete({ where: { id: Number(busyId) } });
  return NextResponse.json({ ok: true });
}
