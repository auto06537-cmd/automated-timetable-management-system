// API endpoint /publications/publish; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { PublicationError, publishDraftVersion } from "@/lib/publication";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// รับคำสั่งเผยแพร่ฉบับร่าง ตรวจ permission และฉบับปัจจุบันก่อนเรียก publication service
export async function POST(req: NextRequest) {
  // Only Owner and Legacy Admin can publish; Editor receives 403.
  const authz = await authorizeWorkspaceAccess(req, "workspace:manage");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const versionId = positiveInt(body.versionId);
    if (!versionId) return reply({ error: "รหัสฉบับร่างไม่ถูกต้อง" }, 400);

    let expectedPublishedVersionId: number | null;
    if (body.expectedPublishedVersionId === null) {
      expectedPublishedVersionId = null;
    } else {
      const parsedExpected = positiveInt(body.expectedPublishedVersionId);
      if (!parsedExpected) {
        return reply({ error: "กรุณาระบุรหัสฉบับเผยแพร่ปัจจุบันที่หน้าจอแสดงอยู่ (expectedPublishedVersionId)" }, 400);
      }
      expectedPublishedVersionId = parsedExpected;
    }

    let expectedContentHash: string | undefined;
    if (body.expectedContentHash !== undefined) {
      if (typeof body.expectedContentHash !== "string" || !/^[0-9a-f]{64}$/.test(body.expectedContentHash)) {
        return reply({ error: "ลายนิ้วมือข้อมูลฉบับร่างไม่ถูกต้อง" }, 400);
      }
      expectedContentHash = body.expectedContentHash;
    }

    const result = await publishDraftVersion(
      prisma,
      authz.workspaceId,
      { kind: authz.actorKind, id: authz.actorId },
      { versionId, expectedPublishedVersionId, expectedContentHash },
    );
    return reply({ ok: true, ...result }, 200);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    if (error instanceof PublicationError) {
      return reply({ error: error.message, code: error.code, ...(error.details ?? {}) }, error.status);
    }
    return reply({ error: "ไม่สามารถเผยแพร่ตารางได้ในขณะนี้" }, 500);
  }
}
