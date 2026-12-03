// API endpoint /teacher/published-schedule; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { getTeacherPublishedTimetable } from "@/lib/publication";
import { positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านตารางที่เผยแพร่เฉพาะของครูที่ผูกกับบัญชีผู้ใช้
export async function GET(req: NextRequest) {
  let rawTeacherId: string | null = null;
  let parsedTeacherId: number | undefined;
  let rawTermId: string | null = null;
  let parsedTermId: number | undefined;
  if (req.url) {
    const { searchParams } = new URL(req.url);
    rawTeacherId = searchParams.get("teacherId");
    if (rawTeacherId !== null) {
      const parsed = positiveInt(rawTeacherId);
      if (parsed) parsedTeacherId = parsed;
    }
    rawTermId = searchParams.get("termId");
    if (rawTermId !== null) {
      const parsed = positiveInt(rawTermId);
      if (parsed) parsedTermId = parsed;
    }
  }

  // Strictly enforces TeacherAccount in the active workspace; rejects any foreign teacherId with 403.
  const authz = await authorizeWorkspaceAccess(req, "teacher:read_own", { teacherId: parsedTeacherId });
  if (!authz.ok) return authz.error;
  if (rawTeacherId !== null && !parsedTeacherId) {
    return reply({ error: "รหัสครูไม่ถูกต้อง" }, 400);
  }
  if (rawTermId !== null && !parsedTermId) {
    return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);
  }
  if (authz.teacherId === null) {
    return reply({ error: "ไม่พบบัญชีครูที่ผูกไว้ในชุดงานนี้" }, 403);
  }

  try {
    const result = await getTeacherPublishedTimetable(prisma, authz.workspaceId, authz.teacherId, { termId: parsedTermId });
    return reply({ workspaceId: authz.workspaceId, ...result }, 200);
  } catch {
    return reply({ error: "ไม่สามารถอ่านตารางสอนที่เผยแพร่ได้ในขณะนี้" }, 503);
  }
}
