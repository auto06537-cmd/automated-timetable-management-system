// โมดูลนี้อ่าน session และ workspace ที่ผู้ใช้กำลังใช้งาน.
import { requestTokenHash, requestUserTokenHash } from "./auth";
import { prisma as root } from "./prisma";
import { LEGACY_WORKSPACE_ID } from "./workspace-prisma";

export type SessionCookies = Parameters<typeof requestTokenHash>[0];

export type AdminWorkspaceSession = {
  kind: "admin";
  tokenHash: string;
  adminId: number;
  active: { id: number; name: string; adminOwnerId?: number | null; legacyKey?: string | null; archivedAt?: Date | null };
};

export type UserWorkspaceSession = {
  kind: "user";
  tokenHash: string;
  userId: number;
  active: { id: number; name: string } | null;
  role: "OWNER" | "EDITOR" | "VIEWER" | "TEACHER" | null;
  teacherId: number | null;
};

// ตรวจ session ผู้ดูแลจาก token hash และคืน workspace ที่ใช้ได้ หรือชุดงานเดิมในช่วงเปลี่ยนผ่าน
export async function getWorkspaceSession(req: SessionCookies) {
  const tokenHash = requestTokenHash(req);
  if (!tokenHash) return null;
  const session = await root.adminSession.findUnique({
    where: { tokenHash },
    select: {
      adminId: true, expiresAt: true,
      activeWorkspace: { select: { id: true, name: true, adminOwnerId: true, legacyKey: true, archivedAt: true } },
    },
  });
  if (!session || session.expiresAt.getTime() <= Date.now()) return null;
  const chosen = session.activeWorkspace;
  const active = chosen && !chosen.archivedAt && (chosen.legacyKey === "legacy" || chosen.adminOwnerId === session.adminId)
    ? chosen : { id: LEGACY_WORKSPACE_ID, name: "ชุดงานเดิม" };
  return { tokenHash, adminId: session.adminId, active };
}

// ตรวจ session ผู้ดูแล/ผู้ใช้ และหาระดับสมาชิกหรือบัญชีครูใน workspace ที่เลือก
export async function getAuthenticatedSession(req: SessionCookies): Promise<AdminWorkspaceSession | UserWorkspaceSession | null> {
  const adminTokenHash = requestTokenHash(req);
  const userTokenHash = requestUserTokenHash?.(req) ?? null;

  const [adminRow, userRow] = await Promise.all([
    adminTokenHash
      ? root.adminSession.findUnique({
          where: { tokenHash: adminTokenHash },
          select: {
            adminId: true,
            createdAt: true,
            expiresAt: true,
            activeWorkspace: { select: { id: true, name: true, adminOwnerId: true, legacyKey: true, archivedAt: true } },
          },
        })
      : Promise.resolve(null),
    userTokenHash
      ? root.userSession.findUnique({
          where: { tokenHash: userTokenHash },
          select: {
            userId: true,
            createdAt: true,
            expiresAt: true,
            activeWorkspace: { select: { id: true, name: true, archivedAt: true } },
          },
        })
      : Promise.resolve(null),
  ]);

  const now = Date.now();
  const validAdmin = adminRow && adminRow.expiresAt.getTime() > now ? adminRow : null;
  const validUser = userRow && userRow.expiresAt.getTime() > now ? userRow : null;

  if (!validAdmin && !validUser) return null;

  // If both cookies are ever presented simultaneously, prefer the more recently created session.
  const useUser = Boolean(
    validUser &&
    (!validAdmin || (validUser.createdAt?.getTime() ?? 0) >= (validAdmin.createdAt?.getTime() ?? 0)),
  );

  if (!useUser && validAdmin && adminTokenHash) {
    const chosen = validAdmin.activeWorkspace;
    const active = chosen && !chosen.archivedAt && (chosen.legacyKey === "legacy" || chosen.adminOwnerId === validAdmin.adminId)
      ? chosen : { id: LEGACY_WORKSPACE_ID, name: "ชุดงานเดิม" };
    return { kind: "admin", tokenHash: adminTokenHash, adminId: validAdmin.adminId, active };
  }

  if (!validUser || !userTokenHash) return null;

  const chosen = validUser.activeWorkspace;
  if (!chosen || chosen.archivedAt) {
    return { kind: "user", tokenHash: userTokenHash, userId: validUser.userId, active: null, role: null, teacherId: null };
  }

  const [member, teacherAccount] = await Promise.all([
    root.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: chosen.id, userId: validUser.userId } },
      select: { role: true },
    }),
    root.teacherAccount.findUnique({
      where: { workspaceId_userId: { workspaceId: chosen.id, userId: validUser.userId } },
      select: { teacherId: true },
    }),
  ]);

  const role = member?.role === "OWNER" || member?.role === "EDITOR" || member?.role === "VIEWER"
    ? member.role
    : teacherAccount ? "TEACHER" : null;

  return {
    kind: "user",
    tokenHash: userTokenHash,
    userId: validUser.userId,
    active: role ? { id: chosen.id, name: chosen.name } : null,
    role,
    teacherId: teacherAccount?.teacherId ?? null,
  };
}

export { resolveBusinessWorkspace } from "./authorization";
