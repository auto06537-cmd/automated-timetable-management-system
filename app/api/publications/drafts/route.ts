// API endpoint /publications/drafts; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { createDraftVersion, PublicationError } from "@/lib/publication";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";
import { parseOptionalTermId } from "@/lib/term-scope";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // สร้าง snapshot ฉบับร่างและคืนผลตรวจให้ผู้ใช้ทบทวน.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// สร้าง snapshot ฉบับร่างจากตารางปัจจุบันและส่งผลตรวจความพร้อมกลับ
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    let changeSummary: string | null = null;
    let termId = parseOptionalTermId(req.headers?.get("x-timetable-term"));
    if (termId === "INVALID") return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);
    if (req.headers.get("content-type")) {
      const body = await readJsonBody(req, 4096);
      if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);
      if (body.changeSummary !== undefined && body.changeSummary !== null) {
        if (typeof body.changeSummary !== "string" || body.changeSummary.length > 200) {
          return reply({ error: "คำอธิบายการเปลี่ยนแปลงต้องไม่เกิน 200 ตัวอักษร" }, 400);
        }
        changeSummary = body.changeSummary;
      }
      if (body.termId !== undefined) {
        if (body.termId === null) {
          termId = null;
        } else {
          const parsedTermId = positiveInt(body.termId);
          if (!parsedTermId) {
            return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);
          }
          termId = parsedTermId;
        }
      }
    }

    const result = await createDraftVersion(
      prisma,
      authz.workspaceId,
      { kind: authz.actorKind, id: authz.actorId },
      { changeSummary, termId },
    );
    return reply(result, 201);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    if (error instanceof PublicationError) {
      return reply({ error: error.message, code: error.code, ...(error.details ?? {}) }, error.status);
    }
    return reply({ error: "ไม่สามารถบันทึกฉบับร่างได้ในขณะนี้" }, 500);
  }
}
