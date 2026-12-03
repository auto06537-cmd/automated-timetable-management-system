// API endpoint /teachers; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// อ่านรายชื่อครูและข้อมูลประกอบสำหรับจัดการผู้สอน
export async function GET(req: NextRequest) {
  // อ่านหรือสร้างข้อมูลครูใน workspace ปัจจุบัน.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const teachers = await prisma.teacher.findMany({
    orderBy: { code: "asc" },
    include: {
      teacherSubjects: { include: { subject: true } },
      teacherBusy: { include: { period: true } },
    },
  });
  return NextResponse.json(teachers);
}

// ตรวจและเพิ่มข้อมูลครูใน workspace
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  try {
    const { code, name, maxPeriodsPerDay } = await req.json();
    if (!code || !name) {
      return NextResponse.json({ error: "ต้องระบุรหัสและชื่อครู" }, { status: 400 });
    }
    const teacher = await prisma.teacher.create({
      data: {
        code,
        name,
        maxPeriodsPerDay: Number(maxPeriodsPerDay) || 4,
      },
    });
    return NextResponse.json(teacher, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "รหัสครูนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลครูได้ในขณะนี้" }, { status: 500 });
  }
}
