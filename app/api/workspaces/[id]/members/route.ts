// API endpoint /workspaces/[id]/members; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ตรวจสมาชิกและบทบาทก่อนเปลี่ยนสิทธิ์ใน workspace.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านสมาชิกและบทบาทของผู้ใช้ใน workspace
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId, allowArchived: true });
  if (!authz.ok) return authz.error;

  try {
    const [members, invitations] = await Promise.all([
      prisma.workspaceMember.findMany({
        where: { workspaceId },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        select: {
          userId: true,
          role: true,
          joinedAt: true,
          user: { select: { id: true, email: true, displayName: true } },
        },
      }),
      prisma.workspaceInvitation.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          email: true,
          role: true,
          status: true,
          expiresAt: true,
          createdAt: true,
          acceptedAt: true,
        },
      }),
    ]);

    return reply({ members, invitations });
  } catch {
    return reply({ error: "อ่านรายชื่อสมาชิกไม่ได้" }, 503);
  }
}

// เปลี่ยนบทบาทหรือสถานะสมาชิกตามข้อมูลที่เจ้าของส่งมา
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);
    const userId = positiveInt(body.userId);
    const role = typeof body.role === "string" ? body.role : "";
    if (!userId || !["OWNER", "EDITOR", "VIEWER"].includes(role)) {
      return reply({ error: "ระบุสมาชิกและบทบาทที่ถูกต้อง" }, 400);
    }

    return await prisma.$transaction(async tx => {
      const target = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: { role: true },
      });
      if (!target) return reply({ error: "ไม่พบสมาชิกในชุดงานนี้" }, 404);

      if (target.role === "OWNER" && role !== "OWNER") {
        const ownerCount = await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } });
        if (ownerCount <= 1) {
          return reply({ error: "ต้องมีเจ้าของชุดงาน (Owner) อย่างน้อย 1 คน" }, 409);
        }
      }

      const updated = await tx.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId } },
        data: { role },
        select: { userId: true, role: true },
      });
      return reply({ ok: true, member: updated });
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "เปลี่ยนบทบาทสมาชิกไม่ได้" }, 500);
  }
}

// นำสมาชิกออกจาก workspace หลังตรวจสิทธิ์และข้อจำกัดของเจ้าของ
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);
    const userId = positiveInt(body.userId);
    if (!userId) return reply({ error: "รหัสสมาชิกไม่ถูกต้อง" }, 400);

    return await prisma.$transaction(async tx => {
      const target = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: { role: true },
      });
      if (!target) return reply({ error: "ไม่พบสมาชิกในชุดงานนี้" }, 404);

      if (target.role === "OWNER") {
        const ownerCount = await tx.workspaceMember.count({ where: { workspaceId, role: "OWNER" } });
        if (ownerCount <= 1) {
          return reply({ error: "ไม่สามารถถอนเจ้าของชุดงาน (Owner) คนสุดท้ายได้" }, 409);
        }
      }

      await tx.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
      await tx.userSession.updateMany({
        where: { userId, activeWorkspaceId: workspaceId },
        data: { activeWorkspaceId: null },
      });
      return reply({ ok: true });
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ถอนสมาชิกไม่ได้" }, 500);
  }
}
