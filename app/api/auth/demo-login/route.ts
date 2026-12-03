// API endpoint /auth/demo-login; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import {
  createUserSession,
  getAppOrigin,
  setAdminSessionCookie,
  setUserSessionCookie,
} from "@/lib/auth";
import { ensureLocalDemoWorkspace, isLocalDemoModeEnabled } from "@/lib/local-demo";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status: number) {
  // ตรวจว่าการเข้าสู่ระบบตัวอย่างเปิดใช้ใน environment นี้ก่อนสร้าง session.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// เปิด session Local Demo เฉพาะเมื่อระบบอนุญาตโหมดทดลองในเครื่อง
export async function POST(req: NextRequest) {
  if (!isLocalDemoModeEnabled()) {
    return reply({ error: "โหมดทดลองใช้งานไม่ได้ในสภาพแวดล้อมนี้" }, 404);
  }

  const origin = getAppOrigin();
  if (!origin || req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  try {
    const { userId, workspaceId } = await ensureLocalDemoWorkspace(prisma);
    const session = await createUserSession(userId, req, workspaceId, {
      revokeAdminSession: true,
    });
    const response = reply({ ok: true, redirectTo: "/" }, 200);
    setAdminSessionCookie(response, origin, "", new Date(0));
    setUserSessionCookie(response, origin, session.token, session.expiresAt);
    return response;
  } catch {
    return reply({ error: "ไม่สามารถเปิดโหมดทดลองได้ในขณะนี้" }, 500);
  }
}
