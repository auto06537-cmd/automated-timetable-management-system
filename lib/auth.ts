// โมดูลนี้จัดการ session ของผู้ใช้และผู้ดูแล รวมถึง cookie และ token.
import { createHash, randomBytes } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { prisma } from "./prisma";

const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const sessionCookieName = "admin_session";
const userSessionCookieName = "user_session";

// ตรวจค่า APP_ORIGIN และยอมรับเฉพาะ HTTPS หรือ HTTP บน loopback
export function getAppOrigin(): URL | null {
  // อ่าน cookie และตรวจ token เพื่อระบุตัวผู้ใช้ของคำขอ.
  const value = process.env.APP_ORIGIN;
  if (!value) return null;

  try {
    const url = new URL(value);
    if (url.origin !== value) return null;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url : null;
  } catch {
    return null;
  }
}

// คำนวณ SHA-256 ของ token เพื่อค้นหา session โดยไม่เก็บ token ดิบ.
function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

type SessionRequest = { cookies: { get(name: string): { value: string } | undefined } };

// ดึง token hash จาก cookie หรือ header ของคำขอ.
function extractTokenHash(req: SessionRequest, cookieName: string) {
  const token = req.cookies.get(cookieName)?.value;
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? hashToken(token) : null;
}

// อ่าน token ของ session ผู้ดูแลจากคำขอแล้วคืนค่า hash สำหรับค้นหา
export function requestTokenHash(req: SessionRequest) {
  return extractTokenHash(req, sessionCookieName);
}

// อ่าน token ของ session ผู้ใช้จากคำขอแล้วคืนค่า hash สำหรับค้นหา
export function requestUserTokenHash(req: SessionRequest) {
  return extractTokenHash(req, userSessionCookieName);
}

// สร้าง session ผู้ดูแลและบันทึกเฉพาะ hash ของ token ลงฐานข้อมูล
export async function createAdminSession(adminId: number, req: NextRequest) {
  const previousHash = requestTokenHash(req);
  const token = randomBytes(32).toString("base64url");
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + sessionLifetimeMs);

  await prisma.$transaction(async (tx) => {
    if (previousHash) await tx.adminSession.deleteMany({ where: { tokenHash: previousHash } });
    await tx.adminSession.create({ data: { adminId, tokenHash: hashToken(token), createdAt, expiresAt } });
  });

  return { token, expiresAt };
}

// ตรวจ cookie ของผู้ดูแลและคืน session ที่ยังใช้งานได้
export async function readAdminSession(req: SessionRequest) {
  const tokenHash = requestTokenHash(req);
  if (!tokenHash) return null;

  const session = await prisma.adminSession.findUnique({
    where: { tokenHash },
    select: { adminId: true, expiresAt: true },
  });
  return session && session.expiresAt.getTime() > Date.now() ? { adminId: session.adminId } : null;
}

// เพิกถอน session ผู้ดูแลของคำขอปัจจุบัน
export async function revokeAdminSession(req: NextRequest) {
  const tokenHash = requestTokenHash(req);
  if (tokenHash) await prisma.adminSession.deleteMany({ where: { tokenHash } });
}

// ตั้ง cookie ของ session ผู้ดูแลพร้อมวันหมดอายุและค่าความปลอดภัย
export function setAdminSessionCookie(response: NextResponse, origin: URL, value: string, expires: Date) {
  response.cookies.set(sessionCookieName, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.protocol === "https:",
    path: "/",
    expires,
  });
}

// สร้าง session ผู้ใช้และบันทึก hash ของ token พร้อมข้อมูลอุปกรณ์
export async function createUserSession(
  userId: number,
  req: SessionRequest,
  activeWorkspaceId?: number | null,
  options?: { revokeUserTokenHashes?: Array<string | null | undefined>; revokeAdminSession?: boolean },
) {
  const userHashesToRevoke = new Set<string>();
  const currentUserHash = requestUserTokenHash(req);
  if (currentUserHash) userHashesToRevoke.add(currentUserHash);
  for (const hash of options?.revokeUserTokenHashes ?? []) {
    if (hash) userHashesToRevoke.add(hash);
  }
  const adminHashToRevoke = options?.revokeAdminSession ? requestTokenHash(req) : null;

  const token = randomBytes(32).toString("base64url");
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + sessionLifetimeMs);

  await prisma.$transaction(async (tx) => {
    if (userHashesToRevoke.size > 0) {
      await tx.userSession.deleteMany({ where: { tokenHash: { in: Array.from(userHashesToRevoke) } } });
    }
    if (adminHashToRevoke) {
      await tx.adminSession.deleteMany({ where: { tokenHash: adminHashToRevoke } });
    }
    await tx.userSession.create({
      data: {
        userId,
        tokenHash: hashToken(token),
        activeWorkspaceId: activeWorkspaceId ?? null,
        createdAt,
        expiresAt,
      },
    });
  });

  return { token, expiresAt };
}

// ตรวจ cookie และโหลด session ผู้ใช้ที่ยังไม่หมดอายุ
export async function readUserSession(req: SessionRequest) {
  const tokenHash = requestUserTokenHash(req);
  if (!tokenHash) return null;

  const session = await prisma.userSession.findUnique({
    where: { tokenHash },
    select: { userId: true, activeWorkspaceId: true, expiresAt: true },
  });
  return session && session.expiresAt.getTime() > Date.now()
    ? { userId: session.userId, activeWorkspaceId: session.activeWorkspaceId }
    : null;
}

// เพิกถอน session ผู้ใช้ที่ผูกกับคำขอปัจจุบัน
export async function revokeUserSession(req: SessionRequest) {
  const tokenHash = requestUserTokenHash(req);
  if (tokenHash) await prisma.userSession.deleteMany({ where: { tokenHash } });
}

// ตั้ง cookie ของ session ผู้ใช้พร้อมคุณสมบัติความปลอดภัย
export function setUserSessionCookie(response: NextResponse, origin: URL, value: string, expires: Date) {
  response.cookies.set(userSessionCookieName, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.protocol === "https:",
    path: "/",
    expires,
  });
}

// ปฏิเสธคำขอเมื่อไม่มี session ผู้ดูแลที่ถูกต้อง
export async function denyUnlessAdmin(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  try {
    if (!await readAdminSession(req)) {
      return NextResponse.json({ error: "กรุณาเข้าสู่ระบบผู้ดูแล" }, { status: 401, headers });
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      const origin = getAppOrigin();
      if (!origin) return NextResponse.json({ error: "ระบบยังตั้งค่าไม่พร้อม" }, { status: 503, headers });
      if (req.headers.get("origin") !== origin.origin) {
        return NextResponse.json({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, { status: 403, headers });
      }
    }
  } catch {
    return NextResponse.json({ error: "ตรวจสอบสิทธิ์ไม่ได้ในขณะนี้" }, { status: 503, headers });
  }
  return null;
}
