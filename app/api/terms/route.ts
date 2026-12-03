// API endpoint /terms; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma as rootPrisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านรายการภาคเรียนของ workspace และสถานะภาคเรียนที่กำลังใช้งาน
export async function GET(req: NextRequest) {
  // Allow Owner, Editor, Viewer, Legacy Admin, and Teacher to list terms for their active workspace
  const readAuthz = await authorizeWorkspaceAccess(req, "workspace:read");
  const authz = readAuthz.ok ? readAuthz : await authorizeWorkspaceAccess(req, "teacher:read_own");
  if (!authz.ok) return authz.error;

  const terms = await rootPrisma.academicTerm.findMany({
    where: { workspaceId: authz.workspaceId },
    orderBy: [{ academicYear: "desc" }, { termNo: "desc" }],
    include: {
      termPublication: {
        select: {
          versionId: true,
          updatedAt: true,
          version: { select: { versionNo: true, publishedAt: true } },
        },
      },
      _count: { select: { offerings: true } },
    },
  });

  const activeTerm = terms.find(t => t.isActive) ?? null;
  return reply({ terms, activeTerm });
}

// ตรวจและสร้างภาคเรียนใหม่ พร้อมจัดการสถานะใช้งานตามข้อมูลคำขอ
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, 400);

    const action = typeof body.action === "string" ? body.action : "create";
    if (action === "activate") {
      if (body.termId === null) {
        await rootPrisma.academicTerm.updateMany({
          where: { workspaceId: authz.workspaceId, isActive: true },
          data: { isActive: false },
        });
        return reply({ ok: true, activeTermId: null });
      }
      const termId = positiveInt(body.termId);
      if (!termId) return reply({ error: "รหัสภาคเรียนไม่ถูกต้อง" }, 400);
      const target = await rootPrisma.academicTerm.findFirst({
        where: { workspaceId: authz.workspaceId, id: termId },
      });
      if (!target) return reply({ error: "ไม่พบภาคเรียนในชุดงานนี้" }, 404);

      await rootPrisma.$transaction([
        rootPrisma.academicTerm.updateMany({
          where: { workspaceId: authz.workspaceId },
          data: { isActive: false },
        }),
        rootPrisma.academicTerm.update({
          where: { id: termId },
          data: { isActive: true },
        }),
      ]);
      return reply({ ok: true, activeTermId: termId });
    }

    const academicYear = positiveInt(body.academicYear);
    const termNo = positiveInt(body.termNo);
    if (!academicYear || academicYear < 2500 || academicYear > 2700) {
      return reply({ error: "ปีการศึกษาต้องเป็น พ.ศ. ระหว่าง 2500 ถึง 2700" }, 400);
    }
    if (!termNo || termNo < 1 || termNo > 3) {
      return reply({ error: "ภาคเรียนต้องเป็น 1, 2 หรือ 3" }, 400);
    }
    const label =
      typeof body.label === "string" && body.label.trim()
        ? body.label.trim().slice(0, 80)
        : `ภาคเรียนที่ ${termNo}/${academicYear}`;
    const setActive = body.setActive !== false;

    const term = await rootPrisma.$transaction(async tx => {
      if (setActive) {
        await tx.academicTerm.updateMany({
          where: { workspaceId: authz.workspaceId },
          data: { isActive: false },
        });
      }
      const existing = await tx.academicTerm.findUnique({
        where: {
          workspaceId_academicYear_termNo: {
            workspaceId: authz.workspaceId,
            academicYear,
            termNo,
          },
        },
      });
      if (existing) {
        return tx.academicTerm.update({
          where: { id: existing.id },
          data: { label, ...(setActive ? { isActive: true } : {}) },
        });
      }
      return tx.academicTerm.create({
        data: {
          workspaceId: authz.workspaceId,
          academicYear,
          termNo,
          label,
          isActive: setActive,
        },
      });
    });

    return reply({ ok: true, term }, 201);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ไม่สามารถบันทึกภาคเรียนได้ในขณะนี้" }, 500);
  }
}
