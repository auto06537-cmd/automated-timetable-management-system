// API endpoint /workspaces/[id]/teacher-accounts; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// ตัดช่องว่างและแปลงอีเมลเป็นตัวพิมพ์เล็กก่อนค้นหาหรือบันทึก.
function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

// อ่านการผูกบัญชีผู้ใช้กับครูใน workspace
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId, allowArchived: true });
  if (!authz.ok) return authz.error;

  try {
    const [teachers, links] = await Promise.all([
      authz.prisma.teacher.findMany({
        orderBy: { code: "asc" },
        select: { id: true, code: true, name: true },
      }),
      prisma.teacherAccount.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "asc" },
        select: {
          teacherId: true,
          userId: true,
          createdAt: true,
          teacher: { select: { id: true, code: true, name: true } },
          user: { select: { id: true, email: true, displayName: true } },
        },
      }),
    ]);

    return reply({ teachers, links });
  } catch {
    return reply({ error: "อ่านรายการผูกบัญชีครูไม่ได้" }, 503);
  }
}

// ผูกบัญชีผู้ใช้เข้ากับข้อมูลครูที่ระบุใน workspace
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const teacherId = positiveInt(body.teacherId);
    const userId = positiveInt(body.userId);
    const email = normalizeEmail(body.email);

    if (!teacherId) return reply({ error: "รหัสครูไม่ถูกต้อง" }, 400);
    if (!userId && !email) {
      return reply({ error: "ต้องระบุบัญชี Google ที่ยืนยันแล้ว (userId หรือ email) ห้ามจับคู่จากชื่ออย่างเดียว" }, 400);
    }

    return await prisma.$transaction(async tx => {
      // Teacher must belong to the same workspace (never cross-workspace).
      const teacher = await tx.teacher.findFirst({
        where: { id: teacherId, workspaceId },
        select: { id: true, code: true, name: true },
      });
      if (!teacher) return reply({ error: "ไม่พบข้อมูลครูในชุดงานนี้" }, 404);

      const user = userId
        ? await tx.userAccount.findUnique({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true, displayName: true } })
        : await tx.userAccount.findUnique({ where: { email: email! }, select: { id: true, email: true, emailVerifiedAt: true, displayName: true } });
      if (!user) return reply({ error: "ไม่พบบัญชีผู้ใช้ที่ยืนยันอีเมลแล้วนี้ในระบบ" }, 404);
      if (!user.emailVerifiedAt) {
        return reply({ error: "บัญชีนี้ยังไม่ได้ยืนยันความเป็นเจ้าของอีเมล จึงยังไม่สามารถผูกบัญชีครูได้" }, 403);
      }

      const [existingByTeacher, existingByUser] = await Promise.all([
        tx.teacherAccount.findUnique({ where: { workspaceId_teacherId: { workspaceId, teacherId: teacher.id } } }),
        tx.teacherAccount.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } } }),
      ]);
      if (existingByTeacher) {
        return reply({ error: "ครูท่านนี้ถูกผูกกับบัญชี Google ในชุดงานนี้แล้ว" }, 409);
      }
      if (existingByUser) {
        return reply({ error: "บัญชี Google นี้ถูกผูกกับครูท่านอื่นในชุดงานนี้แล้ว" }, 409);
      }

      const link = await tx.teacherAccount.create({
        data: { workspaceId, teacherId: teacher.id, userId: user.id },
        select: {
          teacherId: true,
          userId: true,
          createdAt: true,
          teacher: { select: { id: true, code: true, name: true } },
          user: { select: { id: true, email: true, displayName: true } },
        },
      });
      return reply({ ok: true, link }, 201);
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ผูกบัญชีครูไม่ได้" }, 500);
  }
}

// ยกเลิกการผูกบัญชีผู้ใช้กับครูใน workspace
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const teacherId = positiveInt(body.teacherId);
    if (!teacherId) return reply({ error: "รหัสครูไม่ถูกต้อง" }, 400);

    return await prisma.$transaction(async tx => {
      const existing = await tx.teacherAccount.findUnique({
        where: { workspaceId_teacherId: { workspaceId, teacherId } },
        select: { userId: true },
      });
      if (!existing) return reply({ error: "ไม่พบการผูกบัญชีครูในชุดงานนี้" }, 404);

      await tx.teacherAccount.delete({
        where: { workspaceId_teacherId: { workspaceId, teacherId } },
      });

      const isStillMember = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: existing.userId } },
        select: { userId: true },
      });
      if (!isStillMember) {
        await tx.userSession.updateMany({
          where: { userId: existing.userId, activeWorkspaceId: workspaceId },
          data: { activeWorkspaceId: null },
        });
      }

      return reply({ ok: true });
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ยกเลิกการผูกบัญชีครูไม่ได้" }, 500);
  }
}
