// API endpoint /published-timetable; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { getPublishedTimetable } from "@/lib/publication";
import { positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // เลือก snapshot ที่เผยแพร่แล้วและกรองตามคำขอ.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่าน snapshot ตารางฉบับที่เผยแพร่อยู่สำหรับกลุ่มเรียนหรือครูที่ขอ
export async function GET(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read");
  if (!authz.ok) return authz.error;

  const { searchParams } = new URL(req.url);
  const rawGroupId = searchParams.get("classGroupId");
  const classGroupId = positiveInt(rawGroupId);
  if (rawGroupId !== null && classGroupId === undefined) {
    return reply({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, 400);
  }
  const rawTermId = searchParams.get("termId");
  const termId = positiveInt(rawTermId);
  if (rawTermId !== null && termId === undefined) {
    return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);
  }

  try {
    const result = await getPublishedTimetable(prisma, authz.workspaceId, { classGroupId, termId });
    return reply({ workspaceId: authz.workspaceId, ...result }, 200);
  } catch {
    return reply({ error: "ไม่สามารถอ่านตารางเผยแพร่ได้ในขณะนี้" }, 503);
  }
}
