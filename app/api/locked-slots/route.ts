// API endpoint /locked-slots; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// อ่านคาบที่ถูกล็อกสำหรับกลุ่มเรียนและภาคเรียนปัจจุบัน
export async function GET(req: NextRequest) {
  // ตรวจคาบที่ต้องล็อกไว้ก่อนบันทึกลง workspace.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const classGroupId = searchParams.get("classGroupId");
  const parsedTerm = parseOptionalTermId((searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") {
    return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  }
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) {
    return NextResponse.json({ error: termScope.error }, { status: 400 });
  }

  const slots = await prisma.lockedSlot.findMany({
    where: {
      termId: termScope.termId,
      ...(classGroupId ? { classGroupId: Number(classGroupId) } : {}),
    },
    include: { subject: true, period: true, classGroup: true },
  });
  return NextResponse.json(slots);
}

// ตรวจข้อมูลและสร้างรายการล็อกคาบของกลุ่มเรียน
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { classGroupId, subjectId, periodId, dayOfWeek, label, termId: rawTermId } = await req.json();

  if (!classGroupId || !periodId || !dayOfWeek || !label) {
    return NextResponse.json({ error: "ข้อมูลไม่ครบ" }, { status: 400 });
  }

  const parsedTerm = parseOptionalTermId((rawTermId) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") {
    return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  }
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) {
    return NextResponse.json({ error: termScope.error }, { status: 400 });
  }

  const slot = await prisma.lockedSlot.create({
    data: {
      termId: termScope.termId,
      classGroupId: Number(classGroupId),
      subjectId: subjectId ? Number(subjectId) : null,
      periodId: Number(periodId),
      dayOfWeek: Number(dayOfWeek),
      label,
    },
  });
  return NextResponse.json(slot, { status: 201 });
}

// ลบรายการล็อกคาบตามรหัสที่ระบุ
export async function DELETE(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "ต้องระบุ id" }, { status: 400 });

  await prisma.lockedSlot.delete({ where: { id: Number(id) } });
  return NextResponse.json({ ok: true });
}
