// API endpoint /validate; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseOptionalTermId, resolveWorkspaceTermId } from "@/lib/term-scope";
import { NextRequest, NextResponse } from "next/server";
import { positiveInt } from "../schedules/data";
import { validateTimetable } from "./validation";

export const dynamic = "force-dynamic";

// ตรวจตารางปัจจุบันกับข้อกำหนด แล้วส่งรายการปัญหาและผลสรุปกลับ
export async function GET(req: NextRequest) {
  // รวบรวมตารางและกฎปัจจุบันก่อนตรวจข้อขัดแย้ง.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const { searchParams } = new URL(req.url);
  const rawGroupId = searchParams.get("classGroupId");
  const classGroupId = positiveInt(rawGroupId);
  if (rawGroupId !== null && classGroupId === undefined) {
    return NextResponse.json({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, { status: 400 });
  }

  const parsedTerm = parseOptionalTermId((searchParams.get("termId")) ?? req.headers?.get("x-timetable-term"));
  if (parsedTerm === "INVALID") {
    return NextResponse.json({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, { status: 400 });
  }
  const termScope = await resolveWorkspaceTermId(prisma, authz.workspaceId, parsedTerm);
  if (!termScope.ok) {
    return NextResponse.json({ error: termScope.error }, { status: 400 });
  }

  const result = await validateTimetable(prisma, classGroupId, termScope.termId);
  if (!result) return NextResponse.json({ error: "ไม่พบกลุ่มเรียน" }, { status: 404 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
