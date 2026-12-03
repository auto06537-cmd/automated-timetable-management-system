// API endpoint /teacher/published-schedule/export; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { publishedScheduleWorkbook, workbookToXlsxBuffer } from "@/lib/excel-schedule-export";
import { prisma } from "@/lib/prisma";
import { getTeacherPublishedTimetable } from "@/lib/publication";
import { positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response พร้อมสถานะและ headers สำหรับส่งกลับจาก API.
function jsonReply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// สร้างไฟล์ Excel จากตารางที่เผยแพร่ของครูที่เข้าสู่ระบบ
export async function GET(req: NextRequest) {
  let rawTeacherId: string | null = null;
  let parsedTeacherId: number | undefined;
  if (req.url) {
    const { searchParams } = new URL(req.url);
    rawTeacherId = searchParams.get("teacherId");
    if (rawTeacherId !== null) {
      const parsed = positiveInt(rawTeacherId);
      if (parsed) parsedTeacherId = parsed;
    }
  }

  // Strictly enforces TeacherAccount in the active workspace; rejects any foreign teacherId with 403.
  const authz = await authorizeWorkspaceAccess(req, "teacher:read_own", { teacherId: parsedTeacherId });
  if (!authz.ok) return authz.error;
  if (rawTeacherId !== null && !parsedTeacherId) {
    return jsonReply({ error: "รหัสครูไม่ถูกต้อง" }, 400);
  }
  if (authz.teacherId === null) {
    return jsonReply({ error: "ไม่พบบัญชีครูที่ผูกไว้ในชุดงานนี้" }, 403);
  }

  try {
    const [workspace, result] = await Promise.all([
      prisma.workspace.findUnique({ where: { id: authz.workspaceId }, select: { name: true } }),
      getTeacherPublishedTimetable(prisma, authz.workspaceId, authz.teacherId),
    ]);

    if (!result.published || !result.version) {
      return jsonReply({ error: "ยังไม่มีตารางสอนฉบับเผยแพร่ในชุดงานนี้" }, 404);
    }

    const teacherLabel = result.schedules[0]?.teacherName ?? `ครู #${authz.teacherId}`;
    const workbook = publishedScheduleWorkbook(result.schedules, {
      workspaceName: workspace?.name ?? `ชุดงาน #${authz.workspaceId}`,
      versionNo: result.version.versionNo,
      publishedAt: result.version.publishedAt,
      scopeLabel: `เฉพาะตารางสอนของ ${teacherLabel}`,
      changeSummary: result.version.changeSummary,
    });
    const buffer = workbookToXlsxBuffer(workbook);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="teacher-schedule-v${result.version.versionNo}.xlsx"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return jsonReply({ error: "ไม่สามารถส่งออกตารางสอนฉบับเผยแพร่ได้ในขณะนี้" }, 503);
  }
}
