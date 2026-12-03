// API endpoint /auth/verify-email; handler comments below explain request checks and responses.
import { createHash } from "node:crypto";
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
  withBcryptConcurrencyLimit,
} from "@/lib/rate-limit";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

const VERIFY_WINDOW_MS = 15 * 60 * 1000;
const VERIFY_MAX_PER_IP = 15;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status: number, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...extraHeaders } });
}

// คำนวณ SHA-256 ของ token เพื่อค้นหา session โดยไม่เก็บ token ดิบ.
function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// ตรวจว่า Prisma แจ้งอีเมลซ้ำจากข้อจำกัด unique หรือไม่.
function isUniqueEmailError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "P2002") return true;
  if ("message" in error && typeof error.message === "string" && error.message.includes("UNIQUE constraint failed")) {
    return true;
  }
  return false;
}

// ตรวจ token ยืนยันอีเมลและเปลี่ยนบัญชีที่ยืนยันสำเร็จให้เข้าสู่สถานะใช้งาน
export async function POST(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบยืนยันอีเมลยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  const clientKey = getClientRateLimitKey(req);
  const ipLimit = checkRateLimit("verify-email:ip", clientKey, {
    maxAttempts: VERIFY_MAX_PER_IP,
    windowMs: VERIFY_WINDOW_MS,
  });
  if (!ipLimit.allowed) {
    return reply(
      { error: "ส่งคำขอยืนยันอีเมลถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" },
      429,
      { "Retry-After": String(ipLimit.retryAfterSeconds) },
    );
  }
  recordRateLimitAttempt("verify-email:ip", clientKey, {
    maxAttempts: VERIFY_MAX_PER_IP,
    windowMs: VERIFY_WINDOW_MS,
  });

  let body: unknown;
  try {
    body = await readJsonBody(req, 4096);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, 400);
  }

  if (!isObject(body) || typeof body.token !== "string") {
    return reply({ error: "ลิงก์ยืนยันอีเมลไม่ถูกต้อง" }, 400);
  }
  const token = body.token.trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    return reply({ error: "ลิงก์ยืนยันอีเมลไม่ถูกต้อง" }, 400);
  }

  const password = body.password;
  const confirmPassword = body.confirmPassword;
  if (
    typeof password !== "string" ||
    typeof confirmPassword !== "string" ||
    password.includes("\0") ||
    confirmPassword.includes("\0")
  ) {
    return reply({ error: "กรุณากรอกรหัสผ่านและยืนยันรหัสผ่านให้ถูกต้อง" }, 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return reply({ error: `รหัสผ่านต้องมีความยาวอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร` }, 400);
  }
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return reply({ error: `รหัสผ่านต้องไม่เกิน ${MAX_PASSWORD_BYTES} ไบต์` }, 400);
  }
  if (password !== confirmPassword) {
    return reply({ error: "รหัสผ่านและยืนยันรหัสผ่านไม่ตรงกัน" }, 400);
  }

  const rawDisplayName = body.displayName;
  if (rawDisplayName !== undefined && rawDisplayName !== null && typeof rawDisplayName !== "string") {
    return reply({ error: "ชื่อที่แสดงไม่ถูกต้อง" }, 400);
  }
  const displayName = typeof rawDisplayName === "string" && rawDisplayName.trim()
    ? rawDisplayName.trim().slice(0, 100)
    : null;

  const tokenHash = hashToken(token);
  const preNow = new Date();

  try {
    // Pre-validate pending token before spending CPU on bcrypt.
    const prePending = await prisma.pendingRegistration.findUnique({
      where: { tokenHash },
      select: { id: true, email: true, expiresAt: true, consumedAt: true },
    });
    if (!prePending) {
      return reply({ error: "ไม่พบลิงก์ยืนยันอีเมลนี้" }, 404);
    }
    if (prePending.consumedAt) {
      return reply({ error: "ลิงก์ยืนยันอีเมลนี้ถูกใช้งานหรือยกเลิกไปแล้ว" }, 409);
    }
    if (prePending.expiresAt.getTime() <= preNow.getTime()) {
      await prisma.pendingRegistration.updateMany({
        where: { id: prePending.id, consumedAt: null },
        data: { consumedAt: preNow },
      });
      return reply({ error: "ลิงก์ยืนยันอีเมลนี้หมดอายุแล้ว กรุณาสมัครใหม่อีกครั้ง" }, 410);
    }

    const preExisting = await prisma.userAccount.findUnique({
      where: { email: prePending.email },
      select: { id: true },
    });
    if (preExisting) {
      return reply(
        { error: "อีเมลนี้มีบัญชีที่ยืนยันแล้วในระบบ ระบบไม่ผูกบัญชีให้อัตโนมัติ กรุณาเข้าสู่ระบบด้วยวิธีเดิม" },
        409,
      );
    }

    const passwordHash = await withBcryptConcurrencyLimit(() => bcrypt.hash(password, 10));
    const now = new Date();

    const outcome = await prisma.$transaction(async tx => {
      const pending = await tx.pendingRegistration.findUnique({
        where: { tokenHash },
      });
      if (!pending) {
        return { kind: "error" as const, status: 404, error: "ไม่พบลิงก์ยืนยันอีเมลนี้" };
      }
      if (pending.consumedAt) {
        return { kind: "error" as const, status: 409, error: "ลิงก์ยืนยันอีเมลนี้ถูกใช้งานหรือยกเลิกไปแล้ว" };
      }
      if (pending.expiresAt.getTime() <= now.getTime()) {
        await tx.pendingRegistration.updateMany({
          where: { id: pending.id, consumedAt: null },
          data: { consumedAt: now },
        });
        return { kind: "error" as const, status: 410, error: "ลิงก์ยืนยันอีเมลนี้หมดอายุแล้ว กรุณาสมัครใหม่อีกครั้ง" };
      }

      // Single-use atomic claim prevents duplicate activation under concurrent requests.
      const claimed = await tx.pendingRegistration.updateMany({
        where: { id: pending.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (claimed.count !== 1) {
        return { kind: "error" as const, status: 409, error: "ลิงก์ยืนยันอีเมลนี้ถูกใช้งานไปแล้ว" };
      }

      // Never auto-link to an existing Google or verified password account.
      const existing = await tx.userAccount.findUnique({
        where: { email: pending.email },
        select: { id: true },
      });
      if (existing) {
        return {
          kind: "error" as const,
          status: 409,
          error: "อีเมลนี้มีบัญชีที่ยืนยันแล้วในระบบ ระบบไม่ผูกบัญชีให้อัตโนมัติ กรุณาเข้าสู่ระบบด้วยวิธีเดิม",
        };
      }

      const created = await tx.userAccount.create({
        data: {
          email: pending.email,
          passwordHash,
          googleSubject: null,
          emailVerifiedAt: now,
          displayName,
        },
        select: { id: true },
      });

      await tx.pendingRegistration.updateMany({
        where: { email: pending.email, consumedAt: null },
        data: { consumedAt: now },
      });

      return { kind: "ok" as const, userId: created.id };
    });

    if (outcome.kind === "error") {
      return reply({ error: outcome.error }, outcome.status);
    }

    const session = await createUserSession(outcome.userId, req, null, { revokeAdminSession: true });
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
    if (isUniqueEmailError(error)) {
      return reply(
        { error: "อีเมลนี้มีบัญชีที่ยืนยันแล้วในระบบ ระบบไม่ผูกบัญชีให้อัตโนมัติ กรุณาเข้าสู่ระบบด้วยวิธีเดิม" },
        409,
      );
    }
    return reply({ error: "ไม่สามารถยืนยันอีเมลได้ในขณะนี้ กรุณาลองใหม่" }, 500);
  }
}
