// API endpoint /auth/email-login; handler comments below explain request checks and responses.
import bcrypt from "bcryptjs";
import { NextRequest, NextResponse } from "next/server";
import {
  createUserSession,
  getAppOrigin,
  setAdminSessionCookie,
  setUserSessionCookie,
} from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  BcryptConcurrencyLimitError,
  checkRateLimit,
  getClientRateLimitKey,
  recordRateLimitAttempt,
  resetRateLimit,
  withBcryptConcurrencyLimit,
} from "@/lib/rate-limit";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// Constant-cost fallback hash to prevent timing-based email/account enumeration.
const FALLBACK_HASH = "$2b$10$zYXwVuTsRqPoNmLkJiHgF.sGvDy4BXEEz0EnC7FVeyb7pW2EQueiO";
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_PER_IP = 20;
const LOGIN_MAX_PER_ACCOUNT = 10;
const MAX_PASSWORD_BYTES = 72;

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status: number, extraHeaders?: Record<string, string>) {
  // ตรวจข้อมูลเข้าสู่ระบบและยืนยันรหัสผ่านก่อนออก session ให้บัญชี.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...extraHeaders } });
}

// ตัดช่องว่างและแปลงอีเมลเป็นตัวพิมพ์เล็กก่อนค้นหาหรือบันทึก.
function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

// ตรวจข้อมูลอีเมลและรหัสผ่านก่อนเข้าสู่ระบบ แล้วสร้าง session ให้บัญชีที่ผ่านเงื่อนไข
export async function POST(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบเข้าสู่ระบบยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  const clientKey = getClientRateLimitKey(req);
  const ipLimit = checkRateLimit("email-login:ip", clientKey, {
    maxAttempts: LOGIN_MAX_PER_IP,
    windowMs: LOGIN_WINDOW_MS,
  });
  if (!ipLimit.allowed) {
    return reply(
      { error: "พยายามเข้าสู่ระบบผิดพลาดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่" },
      429,
      { "Retry-After": String(ipLimit.retryAfterSeconds) },
    );
  }

  let body: unknown;
  try {
    body = await readJsonBody(req, 4096);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, 400);
  }

  if (!isObject(body)) {
    return reply({ error: "กรุณากรอกอีเมลและรหัสผ่านให้ถูกต้อง" }, 400);
  }

  const email = normalizeEmail(body.email);
  const password = body.password;
  if (
    !email ||
    typeof password !== "string" ||
    !password ||
    password.includes("\0") ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
  ) {
    return reply({ error: "กรุณากรอกอีเมลและรหัสผ่านให้ถูกต้อง" }, 400);
  }

  const accountKey = `${clientKey}:${email}`;
  const accountLimit = checkRateLimit("email-login:account", accountKey, {
    maxAttempts: LOGIN_MAX_PER_ACCOUNT,
    windowMs: LOGIN_WINDOW_MS,
  });
  if (!accountLimit.allowed) {
    return reply(
      { error: "พยายามเข้าสู่ระบบผิดพลาดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่" },
      429,
      { "Retry-After": String(accountLimit.retryAfterSeconds) },
    );
  }

  try {
    const user = await prisma.userAccount.findUnique({
      where: { email },
      select: { id: true, passwordHash: true, emailVerifiedAt: true },
    });

    const matches = await withBcryptConcurrencyLimit(() =>
      bcrypt.compare(password, user?.passwordHash ?? FALLBACK_HASH),
    );
    if (!user || !user.passwordHash || !user.emailVerifiedAt || !matches) {
      recordRateLimitAttempt("email-login:ip", clientKey, {
        maxAttempts: LOGIN_MAX_PER_IP,
        windowMs: LOGIN_WINDOW_MS,
      });
      recordRateLimitAttempt("email-login:account", accountKey, {
        maxAttempts: LOGIN_MAX_PER_ACCOUNT,
        windowMs: LOGIN_WINDOW_MS,
      });
      return reply({ error: "อีเมลหรือรหัสผ่านไม่ถูกต้อง" }, 401);
    }

    resetRateLimit("email-login:account", accountKey);

    const firstMember = await prisma.workspaceMember.findFirst({
      where: { userId: user.id, workspace: { archivedAt: null } },
      orderBy: { workspaceId: "asc" },
      select: { workspaceId: true },
    });

    const session = await createUserSession(user.id, req, firstMember?.workspaceId ?? null, {
      revokeAdminSession: true,
    });
    const response = reply({ ok: true, redirectTo: "/workspaces" }, 200);
    setAdminSessionCookie(response, origin, "", new Date(0));
    setUserSessionCookie(response, origin, session.token, session.expiresAt);
    return response;
  } catch (error) {
    if (error instanceof BcryptConcurrencyLimitError) {
      return reply(
        { error: "ระบบกำลังประมวลผลคำขอจำนวนมาก กรุณาลองใหม่อีกครั้งในอีกสักครู่" },
        429,
        { "Retry-After": "1" },
      );
    }
    return reply({ error: "ตรวจสอบการเข้าสู่ระบบไม่ได้ในขณะนี้" }, 500);
  }
}
