// API endpoint /publications/versions/[id]; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { deriveVersionStatus, findTermPublication } from "@/lib/publication";
import { positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ใช้รหัสเวอร์ชันค้นหา snapshot และตรวจสิทธิ์การเข้าถึง.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านรายละเอียด snapshot และผลตรวจของเวอร์ชันที่ระบุ
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;

  const versionId = positiveInt(params.id);
  if (!versionId) return reply({ error: "รหัสฉบับตารางไม่ถูกต้อง" }, 400);

  try {
    const version = await prisma.scheduleVersion.findUnique({
        where: { workspaceId_id: { workspaceId: authz.workspaceId, id: versionId } },
        include: {
          entries: {
            include: { groups: { orderBy: { groupOrder: "asc" } } },
            orderBy: [{ dayOfWeek: "asc" }, { periodNo: "asc" }, { id: "asc" }],
          },
        },
    });

    if (!version) return reply({ error: "ไม่พบฉบับตารางนี้ในชุดงาน" }, 404);
    const activePub = await findTermPublication(prisma, authz.workspaceId, version.termId);

    return reply({
      version: {
        id: version.id,
        versionNo: version.versionNo,
        status: deriveVersionStatus(version, activePub?.versionId ?? null),
        createdAt: version.createdAt,
        publishedAt: version.publishedAt,
        basedOnVersionId: version.basedOnVersionId,
        restoredFromVersionId: version.restoredFromVersionId,
        contentHash: version.contentHash,
        changeSummary: version.changeSummary,
        validationSummary: JSON.parse(version.validationSummary),
      },
      entries: version.entries,
    });
  } catch {
    return reply({ error: "ไม่สามารถอ่านรายละเอียดฉบับตารางได้ในขณะนี้" }, 503);
  }
}
