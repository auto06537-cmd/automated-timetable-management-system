// API endpoint /schedules/replan/confirm; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { confirmScheduleReplan, ReplanError, type ReplanMoveInput } from "@/lib/replan";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ยืนยันแผนย้ายคาบหลังตรวจสิทธิ์และสถานะ preview.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// ตรวจรายการย้ายและ stateHash จาก preview ก่อนส่งให้ service ยืนยันและบันทึกการเปลี่ยนแปลง
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 16384);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    if (typeof body.expectedStateHash !== "string" || !/^[0-9a-f]{64}$/.test(body.expectedStateHash)) {
      return reply({ error: "กรุณาระบุลายนิ้วมือสถานะตาราง (expectedStateHash) จากผลการตรวจล่าสุด" }, 400);
    }

    if (!Array.isArray(body.moves) || body.moves.length === 0 || body.moves.length > 20) {
      return reply({ error: "รายการย้ายคาบต้องมีอย่างน้อย 1 รายการและไม่เกิน 20 รายการ" }, 400);
    }

    const moves: ReplanMoveInput[] = [];
    const seenIds = new Set<number>();
    for (const item of body.moves) {
      if (!isObject(item)) return reply({ error: "รูปแบบรายการย้ายคาบไม่ถูกต้อง" }, 400);
      const scheduleId = positiveInt(item.scheduleId);
      const dayOfWeek = positiveInt(item.dayOfWeek);
      const periodId = positiveInt(item.periodId);
      const roomId = positiveInt(item.roomId);
      if (!scheduleId || !dayOfWeek || dayOfWeek > 5 || !periodId || !roomId) {
        return reply({ error: "ข้อมูลรหัสคาบ วัน คาบเรียน หรือห้องในรายการย้ายไม่ถูกต้อง" }, 400);
      }
      if (seenIds.has(scheduleId)) {
        return reply({ error: "พบรหัสคาบเรียนซ้ำในรายการย้ายเดียวกัน" }, 400);
      }
      seenIds.add(scheduleId);
      moves.push({ scheduleId, dayOfWeek, periodId, roomId });
    }

    let idempotencyKey: string | undefined;
    if (body.idempotencyKey !== undefined && body.idempotencyKey !== null) {
      if (
        typeof body.idempotencyKey !== "string" ||
        body.idempotencyKey.trim().length < 8 ||
        body.idempotencyKey.trim().length > 100 ||
        !/^[A-Za-z0-9._:-]+$/.test(body.idempotencyKey.trim())
      ) {
        return reply({ error: "รหัสป้องกันการส่งซ้ำ (idempotencyKey) ไม่ถูกต้อง" }, 400);
      }
      idempotencyKey = body.idempotencyKey.trim();
    }

    let changeSummary: string | null = null;
    if (body.changeSummary !== undefined && body.changeSummary !== null) {
      if (typeof body.changeSummary !== "string" || body.changeSummary.length > 200) {
        return reply({ error: "คำอธิบายการเปลี่ยนแปลงต้องไม่เกิน 200 ตัวอักษร" }, 400);
      }
      changeSummary = body.changeSummary;
    }

    const result = await confirmScheduleReplan(
      prisma,
      authz.workspaceId,
      { kind: authz.actorKind, id: authz.actorId },
      {
        expectedStateHash: body.expectedStateHash,
        moves,
        idempotencyKey,
        changeSummary,
      },
    );
    return reply(result, 200);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    if (error instanceof ReplanError) {
      return reply({ error: error.message, code: error.code, ...(error.details ?? {}) }, error.status);
    }
    return reply({ error: "ไม่สามารถบันทึกการย้ายคาบได้ในขณะนี้" }, 500);
  }
}
