// API endpoint /auth/logout; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin, revokeAdminSession, revokeUserSession, setAdminSessionCookie, setUserSessionCookie } from "@/lib/auth";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: { ok: true } | { error: string }, status: number) {
  // ยกเลิก session ปัจจุบันและล้าง cookie ที่ใช้เข้าสู่ระบบ.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// เพิกถอน session ที่ส่งมากับคำขอและล้าง cookie เพื่อออกจากระบบ
export async function POST(req: NextRequest) {
  const origin = getAppOrigin();
  if (!origin) return reply({ error: "ระบบออกจากระบบยังตั้งค่าไม่พร้อม" }, 503);
  if (req.headers.get("origin") !== origin.origin) {
    return reply({ error: "ไม่อนุญาตให้ส่งคำขอจากต้นทางนี้" }, 403);
  }

  try {
    await Promise.all([revokeAdminSession(req), revokeUserSession(req)]);
    const response = reply({ ok: true }, 200);
    setAdminSessionCookie(response, origin, "", new Date(0));
    setUserSessionCookie(response, origin, "", new Date(0));
    return response;
  } catch {
    return reply({ error: "ออกจากระบบไม่ได้ในขณะนี้" }, 500);
  }
}
