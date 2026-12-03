// API endpoint /classgroups; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// อ่านรายชื่อกลุ่มเรียนของ workspace พร้อมเรียงข้อมูลสำหรับหน้าจัดการ
export async function GET(req: NextRequest) {
  // อ่านข้อมูลชุดงานก่อนค้นหาหรือบันทึกกลุ่มเรียน.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const groups = await prisma.classGroup.findMany({ orderBy: [{ year: "asc" }, { name: "asc" }] });
  return NextResponse.json(groups);
}

// ตรวจข้อมูลกลุ่มเรียนใหม่และบันทึกกลุ่มลงใน workspace ปัจจุบัน
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  try {
    const { name, year, pairKey, maxEndPeriod } = await req.json();
    if (!name) return NextResponse.json({ error: "ต้องระบุชื่อห้อง" }, { status: 400 });

    const group = await prisma.classGroup.create({
      data: {
        name,
        year: Number(year) || 1,
        pairKey: pairKey || null,
        maxEndPeriod: maxEndPeriod ? Number(maxEndPeriod) : null,
      },
    });
    return NextResponse.json(group, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "ชื่อกลุ่มเรียนนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลกลุ่มเรียนได้ในขณะนี้" }, { status: 500 });
  }
}
