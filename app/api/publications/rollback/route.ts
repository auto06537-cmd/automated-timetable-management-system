// API endpoint /publications/rollback; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { PublicationError, rollbackToVersionAsDraft } from "@/lib/publication";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// รับฉบับประวัติที่เลือกเพื่อสร้างร่างย้อนกลับ; การเผยแพร่ร่างเป็นอีกขั้นตอนหนึ่ง
export async function POST(req: NextRequest) {
  // Owner, Editor, and Legacy Admin can create a rollback draft; active publication changes only on publish.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const sourceVersionId = positiveInt(body.sourceVersionId);
    if (!sourceVersionId) return reply({ error: "รหัสฉบับประวัติไม่ถูกต้อง" }, 400);

    let changeSummary: string | null = null;
    if (body.changeSummary !== undefined && body.changeSummary !== null) {
      if (typeof body.changeSummary !== "string" || body.changeSummary.length > 200) {
        return reply({ error: "คำอธิบายการย้อนกลับต้องไม่เกิน 200 ตัวอักษร" }, 400);
      }
      changeSummary = body.changeSummary;
    }

    const result = await rollbackToVersionAsDraft(
      prisma,
      authz.workspaceId,
      { kind: authz.actorKind, id: authz.actorId },
      { sourceVersionId, changeSummary },
    );
    return reply({ ok: true, ...result }, 201);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    if (error instanceof PublicationError) {
      return reply({ error: error.message, code: error.code, ...(error.details ?? {}) }, error.status);
    }
    return reply({ error: "ไม่สามารถสร้างร่างย้อนกลับได้ในขณะนี้" }, 500);
  }
}
