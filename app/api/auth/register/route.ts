// API endpoint /auth/register; handler comments below explain request checks and responses.
import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/auth";
import {
  isEmailRegistrationAvailable,
  isLoopbackOrigin,
  MailDeliveryError,
  MailProviderNotConfiguredError,
  sendRegistrationVerificationEmail,
} from "@/lib/mail";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getClientRateLimitKey, recordRateLimitAttempt } from "@/lib/rate-limit";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

const REGISTER_WINDOW_MS = 15 * 60 * 1000;
const REGISTER_MAX_PER_IP = 10;
const REGISTER_MAX_PER_EMAIL = 5;
const VERIFICATION_TTL_MS = 30 * 60 * 1000;

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status: number, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...extraHeaders } });
}

// ตัดช่องว่างและแปลงอีเมลเป็นตัวพิมพ์เล็กก่อนค้นหาหรือบันทึก.
function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

// คำนวณ SHA-256 ของ token เพื่อค้นหา session โดยไม่เก็บ token ดิบ.
function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// Restrict test verification link exposure strictly to loopback/localhost origins.
function shouldExposeLocalhostVerificationLink(origin: URL): boolean {
  if (!isLoopbackOrigin(origin)) return false;
  return process.env.NODE_ENV !== "production" || process.env.AUTH_LOCAL_VERIFY_PREVIEW === "true";
}

// ตรวจข้อมูลสมัคร สร้างบัญชีผู้ใช้ และเริ่มขั้นตอนยืนยันอีเมล
export async function POST(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบสมัครสมาชิกยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  if (!isEmailRegistrationAvailable(origin)) {
    return reply(
      { error: "การสมัครด้วยอีเมลยังไม่พร้อมใช้งานในขณะนี้ (ยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล)" },
      503,
    );
  }

  const clientKey = getClientRateLimitKey(req);
  const ipLimit = checkRateLimit("register:ip", clientKey, {
    maxAttempts: REGISTER_MAX_PER_IP,
    windowMs: REGISTER_WINDOW_MS,
  });
  if (!ipLimit.allowed) {
    return reply(
      { error: "ส่งคำขอสมัครสมาชิกถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" },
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
    return reply({ error: "กรุณากรอกอีเมลให้ถูกต้อง" }, 400);
  }

  // Initiator must NOT be able to pre-set a password on behalf of the email owner.
  if ("password" in body || "confirmPassword" in body) {
    return reply(
      { error: "ไม่สามารถกำหนดรหัสผ่านในขั้นขอสมัครได้ กรุณากรอกอีเมลเพื่อรับลิงก์แล้วตั้งรหัสผ่านจากลิงก์ยืนยัน" },
      400,
    );
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    return reply({ error: "กรุณากรอกอีเมลให้ถูกต้อง" }, 400);
  }

  const emailLimit = checkRateLimit("register:email", email, {
    maxAttempts: REGISTER_MAX_PER_EMAIL,
    windowMs: REGISTER_WINDOW_MS,
  });
  if (!emailLimit.allowed) {
    return reply(
      { error: "ส่งคำขอสมัครสมาชิกสำหรับอีเมลนี้ถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" },
      429,
      { "Retry-After": String(emailLimit.retryAfterSeconds) },
    );
  }

  recordRateLimitAttempt("register:ip", clientKey, {
    maxAttempts: REGISTER_MAX_PER_IP,
    windowMs: REGISTER_WINDOW_MS,
  });
  recordRateLimitAttempt("register:email", email, {
    maxAttempts: REGISTER_MAX_PER_EMAIL,
    windowMs: REGISTER_WINDOW_MS,
  });

  try {
    // Reject if email is already verified in UserAccount (Google or verified password account; never auto-link).
    const existing = await prisma.userAccount.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      return reply({ error: "อีเมลนี้ถูกใช้งานแล้ว กรุณาเข้าสู่ระบบด้วยวิธีเดิมหรือใช้อีเมลอื่น" }, 409);
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);

    // Keep prior unexpired links for this email valid when resending; all remaining links are
    // invalidated once any link is successfully verified.
    const pending = await prisma.pendingRegistration.create({
      data: {
        email,
        tokenHash,
        expiresAt,
      },
      select: { id: true },
    });

    const verificationUrl = `${origin.origin}/verify-email?token=${encodeURIComponent(token)}`;
    const expiresInMinutes = Math.floor(VERIFICATION_TTL_MS / 60000);

    try {
      await sendRegistrationVerificationEmail({
        to: email,
        verificationUrl,
        expiresInMinutes,
        origin,
      });
    } catch (deliveryError) {
      // Remove the undelivered token so no unused link lingers after a failed send.
      await prisma.pendingRegistration.deleteMany({ where: { id: pending.id } }).catch(() => {});
      if (deliveryError instanceof MailProviderNotConfiguredError) {
        return reply(
          { error: "การสมัครด้วยอีเมลยังไม่พร้อมใช้งานในขณะนี้ (ยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล)" },
          503,
        );
      }
      if (deliveryError instanceof MailDeliveryError) {
        return reply(
          { error: "ส่งอีเมลยืนยันไม่สำเร็จ กรุณาลองใหม่อีกครั้ง" },
          503,
        );
      }
      throw deliveryError;
    }

    return reply(
      {
        ok: true,
        pendingVerification: true,
        expiresInMinutes,
        message: "ส่งลิงก์ยืนยันไปยังอีเมลแล้ว กรุณาเปิดลิงก์เพื่อตั้งรหัสผ่านและเปิดใช้งานบัญชีภายใน 30 นาที",
        ...(shouldExposeLocalhostVerificationLink(origin) ? { verificationUrl } : {}),
      },
      202,
    );
  } catch {
    return reply({ error: "ไม่สามารถส่งคำขอสมัครบัญชีได้ในขณะนี้ กรุณาลองใหม่" }, 500);
  }
}
