// API endpoint /workspaces; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedSession } from "@/lib/workspace-session";
import { cloneWorkspaceData } from "@/lib/workspace-clone";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "../schedules/data";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// ตรวจ origin และค่าป้องกัน CSRF ก่อนยอมรับคำขอที่เปลี่ยนข้อมูล.
function checkCsrf(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }
  return null;
}

// อ่าน workspace ที่ผู้ใช้ปัจจุบันมีสิทธิ์เข้าถึง
export async function GET(req: NextRequest) {
  try {
    const session = await getAuthenticatedSession(req);
    if (!session) return reply({ error: "กรุณาเข้าสู่ระบบ" }, 401);

    if (session.kind === "admin") {
      const workspaces = await prisma.workspace.findMany({
        where: { OR: [{ legacyKey: "legacy" }, { adminOwnerId: session.adminId }] },
        orderBy: [{ archivedAt: "asc" }, { id: "asc" }],
        select: { id: true, name: true, archivedAt: true, legacyKey: true },
      });
      return reply({
        actorKind: "admin",
        workspaces: workspaces.map(w => ({ ...w, role: "LEGACY_ADMIN" as const })),
        activeId: session.active.id,
      });
    }

    const [memberships, teacherLinks] = await Promise.all([
      prisma.workspaceMember.findMany({
        where: { userId: session.userId },
        orderBy: [{ workspace: { archivedAt: "asc" } }, { workspaceId: "asc" }],
        select: {
          role: true,
          workspace: { select: { id: true, name: true, archivedAt: true, legacyKey: true } },
        },
      }),
      prisma.teacherAccount.findMany({
        where: { userId: session.userId },
        orderBy: [{ workspace: { archivedAt: "asc" } }, { workspaceId: "asc" }],
        select: {
          workspace: { select: { id: true, name: true, archivedAt: true, legacyKey: true } },
        },
      }),
    ]);

    const seen = new Set(memberships.map(m => m.workspace.id));
    const list = [
      ...memberships.map(m => ({ ...m.workspace, role: m.role })),
      ...teacherLinks
        .filter(link => !seen.has(link.workspace.id))
        .map(link => ({ ...link.workspace, role: "TEACHER" as const })),
    ];

    return reply({
      actorKind: "user",
      workspaces: list,
      activeId: session.active?.id ?? null,
    });
  } catch {
    return reply({ error: "อ่านชุดงานไม่ได้" }, 503);
  }
}

// สร้าง workspace ใหม่และกำหนดผู้สร้างเป็นเจ้าของชุดงาน
export async function POST(req: NextRequest) {
  try {
    const session = await getAuthenticatedSession(req);
    if (!session) return reply({ error: "กรุณาเข้าสู่ระบบ" }, 401);
    const csrfError = checkCsrf(req);
    if (csrfError) return csrfError;

    const body = await readJsonBody(req, 4096);
    if (!isObject(body) || typeof body.action !== "string") return reply({ error: "คำขอไม่ถูกต้อง" }, 400);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const action = body.action;
    if (!["create", "rename", "select", "archive", "restore", "clone", "deleteEmpty"].includes(action)) {
      return reply({ error: "คำสั่งไม่ถูกต้อง" }, 400);
    }
    if (["create", "rename", "clone"].includes(action) && (!name || name.length > 100)) {
      return reply({ error: "ระบุชื่อชุดงานไม่เกิน 100 ตัวอักษร" }, 400);
    }
    const id = positiveInt(body.id);
    if (action !== "create" && !id) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

    return await prisma.$transaction(async tx => {
      if (session.kind === "admin") {
        const account = await tx.adminSession.findUnique({
          where: { tokenHash: session.tokenHash },
          select: { adminId: true, expiresAt: true },
        });
        if (!account || account.expiresAt.getTime() <= Date.now()) return reply({ error: "กรุณาเข้าสู่ระบบ" }, 401);
        if (action === "create") {
          const created = await tx.workspace.create({ data: { name, adminOwnerId: account.adminId } });
          return reply({ id: created.id }, 201);
        }
        const workspace = await tx.workspace.findFirst({
          where: { id, OR: [{ legacyKey: "legacy" }, { adminOwnerId: account.adminId }] },
        });
        if (!workspace) return reply({ error: "ไม่พบชุดงาน" }, 404);
        if (action === "select") {
          if (workspace.archivedAt) return reply({ error: "เปิดชุดงานนี้ไม่ได้จนกว่าจะกู้คืน" }, 409);
          await tx.adminSession.update({ where: { tokenHash: session.tokenHash }, data: { activeWorkspaceId: workspace.id } });
          return reply({ ok: true });
        }
        if (action === "clone") {
          const copy = await tx.workspace.create({ data: { name, adminOwnerId: account.adminId } });
          await cloneWorkspaceData(tx, workspace.id, copy.id);
          return reply({ id: copy.id }, 201);
        }
        if (workspace.legacyKey) return reply({ error: "ชุดงานเดิมใช้เป็นค่าเริ่มต้นของระบบ" }, 409);
        if (action === "deleteEmpty") {
          if (!workspace.archivedAt || name !== workspace.name) return reply({ error: "เก็บชุดงานเข้าคลังและพิมพ์ชื่อให้ตรงก่อนลบ" }, 409);
          const scope = { where: { workspaceId: workspace.id } };
          const counts = await Promise.all([
            tx.subject.count(scope), tx.room.count(scope), tx.classGroup.count(scope), tx.period.count(scope), tx.teacher.count(scope),
            tx.workspaceMember.count(scope), tx.workspaceInvitation.count(scope), tx.teacherAccount.count(scope), tx.scheduleVersion.count(scope),
          ]);
          if (counts.some(count => count > 0)) return reply({ error: "ชุดงานนี้มีข้อมูลและยังลบถาวรไม่ได้ สามารถเก็บเข้าคลังได้" }, 409);
          await tx.workspace.delete({ where: { id: workspace.id } });
        } else if (action === "rename") {
          await tx.workspace.update({ where: { id: workspace.id }, data: { name } });
        } else if (action === "archive") {
          await tx.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
          await tx.adminSession.updateMany({ where: { activeWorkspaceId: workspace.id }, data: { activeWorkspaceId: null } });
          await tx.userSession.updateMany({ where: { activeWorkspaceId: workspace.id }, data: { activeWorkspaceId: null } });
        } else if (action === "restore") {
          await tx.workspace.update({ where: { id: workspace.id }, data: { archivedAt: null } });
        }
        return reply({ ok: true });
      }

      // Google UserSession path
      const userSess = await tx.userSession.findUnique({
        where: { tokenHash: session.tokenHash },
        select: { userId: true, activeWorkspaceId: true, expiresAt: true },
      });
      if (!userSess || userSess.expiresAt.getTime() <= Date.now()) return reply({ error: "กรุณาเข้าสู่ระบบ" }, 401);

      if (action === "create") {
        const created = await tx.workspace.create({
          data: { name, createdBy: userSess.userId },
        });
        await tx.workspaceMember.create({
          data: { workspaceId: created.id, userId: userSess.userId, role: "OWNER" },
        });
        if (!userSess.activeWorkspaceId) {
          await tx.userSession.update({
            where: { tokenHash: session.tokenHash },
            data: { activeWorkspaceId: created.id },
          });
        }
        return reply({ id: created.id }, 201);
      }

      const [membership, teacherLink] = await Promise.all([
        tx.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId: id!, userId: userSess.userId } },
          include: { workspace: true },
        }),
        tx.teacherAccount.findUnique({
          where: { workspaceId_userId: { workspaceId: id!, userId: userSess.userId } },
          include: { workspace: true },
        }),
      ]);
      const workspace = membership?.workspace ?? teacherLink?.workspace ?? null;
      if (!workspace) return reply({ error: "ไม่พบชุดงาน" }, 404);

      if (action === "select") {
        if (workspace.archivedAt) return reply({ error: "เปิดชุดงานนี้ไม่ได้จนกว่าจะกู้คืน" }, 409);
        await tx.userSession.update({
          where: { tokenHash: session.tokenHash },
          data: { activeWorkspaceId: workspace.id },
        });
        return reply({ ok: true });
      }

      if (!membership || membership.role !== "OWNER") {
        return reply({ error: "เฉพาะเจ้าของชุดงาน (Owner) เท่านั้นที่ดำเนินการนี้ได้" }, 403);
      }

      if (action === "clone") {
        const copy = await tx.workspace.create({
          data: { name, createdBy: userSess.userId },
        });
        await tx.workspaceMember.create({
          data: { workspaceId: copy.id, userId: userSess.userId, role: "OWNER" },
        });
        await cloneWorkspaceData(tx, workspace.id, copy.id);
        return reply({ id: copy.id }, 201);
      }

      if (workspace.legacyKey) return reply({ error: "ชุดงานเดิมใช้เป็นค่าเริ่มต้นของระบบ" }, 409);

      if (action === "deleteEmpty") {
        if (!workspace.archivedAt || name !== workspace.name) {
          return reply({ error: "เก็บชุดงานเข้าคลังและพิมพ์ชื่อให้ตรงก่อนลบ" }, 409);
        }
        const scope = { where: { workspaceId: workspace.id } };
        const counts = await Promise.all([
          tx.subject.count(scope),
          tx.room.count(scope),
          tx.classGroup.count(scope),
          tx.period.count(scope),
          tx.teacher.count(scope),
          tx.workspaceMember.count({ where: { workspaceId: workspace.id, userId: { not: userSess.userId } } }),
          tx.workspaceInvitation.count(scope),
          tx.teacherAccount.count(scope),
          tx.scheduleVersion.count(scope),
        ]);
        if (counts.some(count => count > 0)) {
          return reply({ error: "ชุดงานนี้มีข้อมูลและยังลบถาวรไม่ได้ สามารถเก็บเข้าคลังได้" }, 409);
        }
        await tx.workspace.delete({ where: { id: workspace.id } });
      } else if (action === "rename") {
        await tx.workspace.update({ where: { id: workspace.id }, data: { name } });
      } else if (action === "archive") {
        await tx.workspace.update({ where: { id: workspace.id }, data: { archivedAt: new Date() } });
        await tx.adminSession.updateMany({ where: { activeWorkspaceId: workspace.id }, data: { activeWorkspaceId: null } });
        await tx.userSession.updateMany({ where: { activeWorkspaceId: workspace.id }, data: { activeWorkspaceId: null } });
      } else if (action === "restore") {
        await tx.workspace.update({ where: { id: workspace.id }, data: { archivedAt: null } });
      }
      return reply({ ok: true });
    }, { timeout: 30000 });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ดำเนินการกับชุดงานไม่ได้" }, 500);
  }
}
