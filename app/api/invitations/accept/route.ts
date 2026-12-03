// API endpoint /invitations/accept; handler comments below explain request checks and responses.
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { getAuthenticatedSession } from "@/lib/workspace-session";
import { isObject } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// คำนวณ hash ของ invitation token เพื่อไม่เก็บ token ดิบ.
function hashInviteToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// ตรวจคำเชิญและบัญชีผู้ใช้ แล้วเพิ่มผู้ใช้เข้า workspace ตามบทบาทในคำเชิญ
export async function POST(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  try {
    const session = await getAuthenticatedSession(req);
    if (!session) return reply({ error: "กรุณาเข้าสู่ระบบด้วย Google ก่อนรับคำเชิญ" }, 401);
    if (session.kind !== "user") {
      return reply({ error: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ที่ได้รับเชิญ" }, 403);
    }

    const body = await readJsonBody(req, 4096);
    if (!isObject(body) || typeof body.token !== "string") {
      return reply({ error: "ลิงก์คำเชิญไม่ถูกต้อง" }, 400);
    }
    const token = body.token.trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      return reply({ error: "ลิงก์คำเชิญไม่ถูกต้อง" }, 400);
    }

    const tokenHash = hashInviteToken(token);
    const now = new Date();

    return await prisma.$transaction(async tx => {
      const user = await tx.userAccount.findUnique({
        where: { id: session.userId },
        select: { id: true, email: true, emailVerifiedAt: true },
      });
      if (!user) return reply({ error: "ไม่พบบัญชีผู้ใช้" }, 401);
      if (!user.emailVerifiedAt) {
        return reply({ error: "บัญชีนี้ยังไม่ได้ยืนยันความเป็นเจ้าของอีเมล จึงยังไม่สามารถรับคำเชิญจากการจับคู่อีเมลได้" }, 403);
      }

      const invitation = await tx.workspaceInvitation.findUnique({
        where: { tokenHash },
        include: { workspace: { select: { id: true, name: true, archivedAt: true } } },
      });
      if (!invitation) return reply({ error: "ไม่พบคำเชิญนี้" }, 404);

      if (invitation.status !== "PENDING") {
        return reply({ error: "คำเชิญนี้ถูกใช้งานหรือยกเลิกไปแล้ว" }, 409);
      }
      if (invitation.expiresAt.getTime() <= now.getTime()) {
        await tx.workspaceInvitation.updateMany({
          where: { id: invitation.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });
        return reply({ error: "คำเชิญนี้หมดอายุแล้ว" }, 410);
      }
      if (invitation.workspace.archivedAt) {
        return reply({ error: "ชุดงานนี้ถูกเก็บเข้าคลังแล้ว" }, 409);
      }
      if (invitation.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
        return reply({ error: "อีเมลบัญชี Google ของคุณไม่ตรงกับคำเชิญนี้" }, 403);
      }

      // Conditional atomic update guarantees single-use even under concurrent accept requests.
      const claimed = await tx.workspaceInvitation.updateMany({
        where: { id: invitation.id, status: "PENDING" },
        data: { status: "ACCEPTED", acceptedAt: now, acceptedByUserId: user.id },
      });
      if (claimed.count !== 1) {
        return reply({ error: "คำเชิญนี้ถูกใช้งานไปแล้ว" }, 409);
      }

      const existingMember = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: invitation.workspaceId, userId: user.id } },
        select: { role: true },
      });
      if (!existingMember) {
        await tx.workspaceMember.create({
          data: {
            workspaceId: invitation.workspaceId,
            userId: user.id,
            role: invitation.role,
          },
        });
      }

      await tx.userSession.update({
        where: { tokenHash: session.tokenHash },
        data: { activeWorkspaceId: invitation.workspaceId },
      });

      return reply({
        ok: true,
        workspaceId: invitation.workspaceId,
        workspaceName: invitation.workspace.name,
        role: existingMember?.role ?? invitation.role,
      });
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "รับคำเชิญไม่ได้ในขณะนี้" }, 500);
  }
}
