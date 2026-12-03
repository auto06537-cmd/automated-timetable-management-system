// API endpoint /workspaces/[id]/invitations; handler comments below explain request checks and responses.
import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

const DEFAULT_EXPIRY_DAYS = 7;
const MAX_EXPIRY_DAYS = 30;

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ตรวจสิทธิ์ผู้จัดการ workspace ก่อนสร้างหรือเพิกถอนคำเชิญ.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// คำนวณ hash ของ invitation token เพื่อไม่เก็บ token ดิบ.
function hashInviteToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// ตัดช่องว่างและแปลงอีเมลเป็นตัวพิมพ์เล็กก่อนค้นหาหรือบันทึก.
function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

// สร้างคำเชิญให้ผู้ใช้เข้าร่วม workspace ตามบทบาทที่กำหนด
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  if (authz.actorKind !== "user") {
    return reply({ error: "การส่งคำเชิญต้องทำผ่านบัญชี Google ที่เป็นเจ้าของชุดงาน" }, 403);
  }

  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบยังตั้งค่าไม่พร้อม" }, 503);

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);

    const email = normalizeEmail(body.email);
    const role = typeof body.role === "string" ? body.role : "";
    if (!email) return reply({ error: "รูปแบบอีเมลไม่ถูกต้อง" }, 400);
    if (role !== "EDITOR" && role !== "VIEWER") {
      return reply({ error: "บทบาทของคำเชิญต้องเป็น EDITOR หรือ VIEWER" }, 400);
    }

    const rawDays = body.expiresInDays === undefined ? DEFAULT_EXPIRY_DAYS : Number(body.expiresInDays);
    if (!Number.isInteger(rawDays) || rawDays < 1 || rawDays > MAX_EXPIRY_DAYS) {
      return reply({ error: `อายุคำเชิญต้องอยู่ระหว่าง 1 ถึง ${MAX_EXPIRY_DAYS} วัน` }, 400);
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashInviteToken(token);
    const expiresAt = new Date(Date.now() + rawDays * 24 * 60 * 60 * 1000);

    const created = await prisma.$transaction(async tx => {
      await tx.workspaceInvitation.updateMany({
        where: { workspaceId, email, status: "PENDING" },
        data: { status: "REVOKED" },
      });
      return tx.workspaceInvitation.create({
        data: {
          workspaceId,
          email,
          role,
          tokenHash,
          invitedBy: authz.actorId,
          status: "PENDING",
          expiresAt,
        },
        select: { id: true, email: true, role: true, status: true, expiresAt: true, createdAt: true },
      });
    });

    const inviteUrl = `${origin.origin}/invitations/accept?token=${encodeURIComponent(token)}`;
    return reply({ invitation: created, inviteUrl }, 201);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "สร้างคำเชิญไม่ได้" }, 500);
  }
}

// เพิกถอนคำเชิญที่ยังไม่ถูกใช้ใน workspace
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const workspaceId = positiveInt(params.id);
  if (!workspaceId) return reply({ error: "รหัสชุดงานไม่ถูกต้อง" }, 400);

  const authz = await authorizeWorkspaceAccess(req, "workspace:manage", { workspaceId });
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 4096);
    if (!isObject(body)) return reply({ error: "คำขอไม่ถูกต้อง" }, 400);
    const invitationId = positiveInt(body.invitationId);
    if (!invitationId) return reply({ error: "รหัสคำเชิญไม่ถูกต้อง" }, 400);

    const updated = await prisma.workspaceInvitation.updateMany({
      where: { id: invitationId, workspaceId, status: "PENDING" },
      data: { status: "REVOKED" },
    });
    if (updated.count === 0) {
      return reply({ error: "ไม่พบคำเชิญที่รอรับในชุดงานนี้" }, 404);
    }
    return reply({ ok: true });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ถอนคำเชิญไม่ได้" }, 500);
  }
}
