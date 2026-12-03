// โมดูลนี้ตรวจสิทธิ์และขอบเขตข้อมูลของ workspace.
import { NextResponse, type NextRequest } from "next/server";
import { getAppOrigin } from "./auth";
import { prisma as root } from "./prisma";
import { LEGACY_WORKSPACE_ID, workspacePrisma, type WorkspaceQueries } from "./workspace-prisma";
import { getAuthenticatedSession } from "./workspace-session";

export type WorkspaceMemberRole = "OWNER" | "EDITOR" | "VIEWER";
export type WorkspaceRole = WorkspaceMemberRole | "TEACHER" | "LEGACY_ADMIN";
export type WorkspacePermission =
  | "workspace:manage"
  | "workspace:write"
  | "workspace:read_draft"
  | "workspace:read"
  | "teacher:read_own";

// Admin/member workspace permissions are kept separate from teacher self-service (`teacher:read_own`).
// Viewer cannot write or read draft timetables/management APIs until published versions exist in Phase 6.
// ตารางนี้กำหนดสิทธิ์ของแต่ละบทบาท; endpoint ต้องขอ permission จากรายการนี้ก่อนทำงาน
const ROLE_PERMISSIONS: Record<WorkspaceRole, ReadonlySet<WorkspacePermission>> = {
  LEGACY_ADMIN: new Set(["workspace:manage", "workspace:write", "workspace:read_draft", "workspace:read"]),
  OWNER: new Set(["workspace:manage", "workspace:write", "workspace:read_draft", "workspace:read"]),
  EDITOR: new Set(["workspace:write", "workspace:read_draft", "workspace:read"]),
  VIEWER: new Set(["workspace:read"]),
  TEACHER: new Set(["teacher:read_own"]),
};

// ตรวจว่าบทบาทใน workspace ได้รับอนุญาตให้ทำ permission ที่ระบุหรือไม่
export function hasWorkspacePermission(role: WorkspaceRole, permission: WorkspacePermission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export type AuthorizeOptions = {
  workspaceId?: number;
  teacherId?: number | null;
  allowArchived?: boolean;
};

export type AuthorizedWorkspaceContext = {
  ok: true;
  workspaceId: number;
  role: WorkspaceRole;
  actorKind: "admin" | "user";
  actorId: number;
  teacherId: number | null;
  prisma: ReturnType<typeof workspacePrisma> & WorkspaceQueries;
};

export type DeniedWorkspaceContext = {
  ok: false;
  error: NextResponse;
};

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

// ช่วยประมวลผล deny เพื่อให้โมดูลตรวจหรือบันทึกข้อมูลได้.
function deny(message: string, status: number, extraHeaders?: Record<string, string>): DeniedWorkspaceContext {
  return {
    ok: false,
    error: NextResponse.json({ error: message }, { status, headers: { ...NO_STORE_HEADERS, ...extraHeaders } }),
  };
}

// ตรวจ session, ต้นทางคำขอ, workspace และ permission แล้วคืน Prisma ที่จำกัดข้อมูลอยู่ใน workspace นั้น
export async function authorizeWorkspaceAccess(
  req: NextRequest,
  permission: WorkspacePermission,
  options: AuthorizeOptions = {},
): Promise<AuthorizedWorkspaceContext | DeniedWorkspaceContext> {
  try {
    const session = await getAuthenticatedSession(req);
    if (!session) {
      return deny("กรุณาเข้าสู่ระบบ", 401);
    }

    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      const origin = getAppOrigin();
      if (!origin) return deny("ระบบยังตั้งค่าไม่พร้อม", 503);
      if (req.headers.get("origin") !== origin.origin) {
        return deny("ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้", 403);
      }
    }

    const expectedHeader = req.headers.get("x-timetable-workspace");
    if (options.workspaceId === undefined) {
      if (!session.active) {
        return deny("ไม่มีสิทธิ์เข้าถึงชุดงานนี้", 403);
      }
      const activeId = session.active.id;
      const mismatch = session.kind === "user"
        ? expectedHeader !== String(activeId)
        : expectedHeader !== String(activeId) && (expectedHeader !== null || activeId !== LEGACY_WORKSPACE_ID);
      if (mismatch) {
        return deny("ชุดงานเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่", 409, { "x-timetable-workspace-mismatch": "1" });
      }
    } else {
      if (!Number.isSafeInteger(options.workspaceId) || options.workspaceId < 1) {
        return deny("รหัสชุดงานไม่ถูกต้อง", 400);
      }
      if (expectedHeader !== null && expectedHeader !== String(options.workspaceId)) {
        return deny("ชุดงานเปลี่ยนแล้ว กรุณาโหลดหน้าใหม่", 409, { "x-timetable-workspace-mismatch": "1" });
      }
    }

    const targetWorkspaceId = options.workspaceId ?? session.active!.id;

    // `teacher:read_own` always resolves exclusively from TeacherAccount in the same workspace.
    if (permission === "teacher:read_own") {
      if (session.kind !== "user") {
        return deny("ไม่มีสิทธิ์เข้าถึงตารางสอนเฉพาะครู", 403);
      }
      const [workspace, teacherAccount] = await Promise.all([
        root.workspace.findUnique({
          where: { id: targetWorkspaceId },
          select: { id: true, archivedAt: true },
        }),
        root.teacherAccount.findUnique({
          where: { workspaceId_userId: { workspaceId: targetWorkspaceId, userId: session.userId } },
          select: { teacherId: true },
        }),
      ]);
      if (!workspace) {
        return deny("ไม่มีสิทธิ์เข้าถึงชุดงานนี้", 403);
      }
      if (workspace.archivedAt && !options.allowArchived) {
        return deny("ชุดงานนี้ถูกเก็บเข้าคลังแล้ว", 409);
      }
      if (!teacherAccount) {
        return deny("ไม่พบบัญชีครูที่ผูกไว้ในชุดงานนี้", 403);
      }
      if (options.teacherId !== undefined && options.teacherId !== null && options.teacherId !== teacherAccount.teacherId) {
        return deny("ดูได้เฉพาะตารางสอนของตนเองเท่านั้น", 403);
      }
      return {
        ok: true,
        workspaceId: targetWorkspaceId,
        role: "TEACHER",
        actorKind: "user",
        actorId: session.userId,
        teacherId: teacherAccount.teacherId,
        prisma: workspacePrisma(targetWorkspaceId) as ReturnType<typeof workspacePrisma> & WorkspaceQueries,
      };
    }

    if (session.kind === "admin") {
      if (options.workspaceId !== undefined) {
        const workspace = await root.workspace.findUnique({
          where: { id: targetWorkspaceId },
          select: { id: true, legacyKey: true, adminOwnerId: true, archivedAt: true },
        });
        if (!workspace || (workspace.legacyKey !== "legacy" && workspace.adminOwnerId !== session.adminId)) {
          return deny("ไม่มีสิทธิ์เข้าถึงชุดงานนี้", 403);
        }
        if (workspace.archivedAt && !options.allowArchived) {
          return deny("ชุดงานนี้ถูกเก็บเข้าคลังแล้ว", 409);
        }
      }
      if (!hasWorkspacePermission("LEGACY_ADMIN", permission)) {
        return deny("ไม่มีสิทธิ์ดำเนินการในบทบาทนี้", 403);
      }
      return {
        ok: true,
        workspaceId: targetWorkspaceId,
        role: "LEGACY_ADMIN",
        actorKind: "admin",
        actorId: session.adminId,
        teacherId: null,
        prisma: workspacePrisma(targetWorkspaceId) as ReturnType<typeof workspacePrisma> & WorkspaceQueries,
      };
    }

    const [workspace, member] = await Promise.all([
      root.workspace.findUnique({
        where: { id: targetWorkspaceId },
        select: { id: true, archivedAt: true },
      }),
      root.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: targetWorkspaceId, userId: session.userId } },
        select: { role: true },
      }),
    ]);

    if (!workspace) {
      return deny("ไม่มีสิทธิ์เข้าถึงชุดงานนี้", 403);
    }
    if (workspace.archivedAt && !options.allowArchived) {
      return deny("ชุดงานนี้ถูกเก็บเข้าคลังแล้ว", 409);
    }

    const role: WorkspaceMemberRole | null =
      member?.role === "OWNER" || member?.role === "EDITOR" || member?.role === "VIEWER"
        ? member.role
        : null;

    if (!role || !hasWorkspacePermission(role, permission)) {
      return deny(role ? "ไม่มีสิทธิ์ดำเนินการในบทบาทนี้" : "ไม่มีสิทธิ์เข้าถึงชุดงานนี้", 403);
    }

    return {
      ok: true,
      workspaceId: targetWorkspaceId,
      role,
      actorKind: "user",
      actorId: session.userId,
      teacherId: null,
      prisma: workspacePrisma(targetWorkspaceId) as ReturnType<typeof workspacePrisma> & WorkspaceQueries,
    };
  } catch {
    return deny("ไม่สามารถตรวจสอบสิทธิ์ได้ในขณะนี้", 503);
  }
}

// เลือกสิทธิ์อ่านหรือเขียนตาม HTTP method สำหรับ API ที่ทำงานกับชุดงานปัจจุบัน
export async function resolveBusinessWorkspace(req: NextRequest) {
  const method = req.method ?? "GET";
  const permission: WorkspacePermission = method === "GET" || method === "HEAD" ? "workspace:read_draft" : "workspace:write";
  const result = await authorizeWorkspaceAccess(req, permission);
  if (!result.ok) {
    return { error: result.error } as const;
  }
  return { workspaceId: result.workspaceId, prisma: result.prisma } as const;
}
