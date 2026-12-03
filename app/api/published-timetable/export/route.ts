// API endpoint /published-timetable/export; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { publishedScheduleWorkbook, workbookToXlsxBuffer } from "@/lib/excel-schedule-export";
import { prisma } from "@/lib/prisma";
import { getPublishedTimetable } from "@/lib/publication";
import { positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response พร้อมสถานะและ headers สำหรับส่งกลับจาก API.
function jsonReply(body: object, status = 200) {
  // เตรียมข้อมูลฉบับเผยแพร่ก่อนสร้างไฟล์ส่งออก.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// สร้างไฟล์ Excel จาก snapshot ตารางที่เผยแพร่และส่งกลับเป็นไฟล์ดาวน์โหลด
export async function GET(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read");
  if (!authz.ok) return authz.error;

  let classGroupId: number | undefined;
  let teacherId: number | undefined;
  if (req.url) {
    const { searchParams } = new URL(req.url);
    const rawGroup = searchParams.get("classGroupId");
    if (rawGroup !== null) {
      const parsed = positiveInt(rawGroup);
      if (!parsed) return jsonReply({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, 400);
      classGroupId = parsed;
    }
    const rawTeacher = searchParams.get("teacherId");
    if (rawTeacher !== null) {
      const parsed = positiveInt(rawTeacher);
      if (!parsed) return jsonReply({ error: "รหัสครูไม่ถูกต้อง" }, 400);
      teacherId = parsed;
    }
  }

  try {
    const [workspace, result] = await Promise.all([
      prisma.workspace.findUnique({ where: { id: authz.workspaceId }, select: { name: true } }),
      getPublishedTimetable(prisma, authz.workspaceId, { classGroupId, teacherId }),
    ]);

    if (!result.published || !result.version) {
      return jsonReply({ error: "ยังไม่มีตารางฉบับเผยแพร่ในชุดงานนี้" }, 404);
    }

    const scopeParts: string[] = [];
    if (classGroupId !== undefined) scopeParts.push(`กลุ่มเรียน #${classGroupId}`);
    if (teacherId !== undefined) scopeParts.push(`ครู #${teacherId}`);
    const scopeLabel = scopeParts.length > 0 ? scopeParts.join(" · ") : "ทั้งชุดงาน";

    const workbook = publishedScheduleWorkbook(result.entries, {
      workspaceName: workspace?.name ?? `ชุดงาน #${authz.workspaceId}`,
      versionNo: result.version.versionNo,
      publishedAt: result.version.publishedAt,
      scopeLabel,
      changeSummary: result.version.changeSummary,
    });
    const buffer = workbookToXlsxBuffer(workbook);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="published-timetable-v${result.version.versionNo}.xlsx"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return jsonReply({ error: "ไม่สามารถส่งออกตารางฉบับเผยแพร่ได้ในขณะนี้" }, 503);
  }
}
