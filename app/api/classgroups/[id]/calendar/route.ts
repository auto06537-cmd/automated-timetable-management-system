// API endpoint /classgroups/[id]/calendar; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { calendarInput } from "@/lib/school-calendar";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { positiveInt } from "@/app/api/schedules/data";

// บันทึกกฎปฏิทินของกลุ่มเรียน เช่น วันที่ปิดเรียนและรูปแบบฝึกงาน
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  // อ่านและตรวจวันปิดเรียนกับวันหยุดของกลุ่มที่ระบุ.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const id = positiveInt(params.id);
  if (!id) return NextResponse.json({ error: "รหัสกลุ่มไม่ถูกต้อง" }, { status: 400 });
  try {
    const data = calendarInput(await readJsonBody(req, 8192));
    if (!data) return NextResponse.json({ error: "รูปแบบวันหยุดหรือกฎฝึกงานไม่ถูกต้อง" }, { status: 400 });
    const saved = await authz.prisma.classGroup.updateMany({ where: { id }, data });
    if (!saved.count) return NextResponse.json({ error: "ไม่พบกลุ่มเรียน" }, { status: 404 });
    return NextResponse.json({ ok: true, ...data });
  } catch (error) {
    if (error instanceof RequestBodyError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "บันทึกปฏิทินกลุ่มไม่ได้" }, { status: 500 });
  }
}
