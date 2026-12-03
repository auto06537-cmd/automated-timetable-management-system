// API endpoint /schedules/replan/preview; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { previewScheduleMove, ReplanError } from "@/lib/replan";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ประเมินผลกระทบของการย้ายโดยยังไม่บันทึกการเปลี่ยนแปลง.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// ตรวจสิทธิ์และตำแหน่งปลายทาง ก่อนคืนผล preview โดยยังไม่แก้ตารางในฐานข้อมูล
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const scheduleId = positiveInt(body.scheduleId);
    const targetDayOfWeek = positiveInt(body.targetDayOfWeek);
    const targetPeriodId = positiveInt(body.targetPeriodId);
    const targetRoomId = positiveInt(body.targetRoomId);

    if (!scheduleId || !targetDayOfWeek || targetDayOfWeek > 5 || !targetPeriodId || !targetRoomId) {
      return reply({ error: "กรุณาระบุรหัสคาบ วัน (1-5) คาบเรียน และห้องปลายทางให้ครบถ้วน" }, 400);
    }

    const result = await previewScheduleMove(prisma, authz.workspaceId, {
      scheduleId,
      targetDayOfWeek,
      targetPeriodId,
      targetRoomId,
    });
    return reply(result, 200);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    if (error instanceof ReplanError) {
      return reply({ error: error.message, code: error.code, ...(error.details ?? {}) }, error.status);
    }
    return reply({ error: "ไม่สามารถคำนวณผลก่อนย้ายคาบได้ในขณะนี้" }, 500);
  }
}
