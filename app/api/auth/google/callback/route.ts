// API endpoint /auth/google/callback; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import {
  createUserSession,
  setAdminSessionCookie,
  setUserSessionCookie,
} from "@/lib/auth";
import {
  constantTimeEqual,
  decodeOidcFlowCookie,
  exchangeGoogleAuthorizationCode,
  fetchGoogleJwks,
  getGoogleOidcConfig,
  GOOGLE_OIDC_COOKIE_NAME,
  GoogleAccountEmailConflictError,
  sanitizeInternalRedirect,
  upsertGoogleUserAccount,
  verifyGoogleIdToken,
} from "@/lib/google-oidc";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

// ลบ cookie ชั่วคราวของ Google OIDC flow หลังจบขั้นตอน.
function clearFlowCookie(response: NextResponse, origin: URL) {
  response.cookies.set(GOOGLE_OIDC_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: origin.protocol === "https:",
    path: "/api/auth/google/callback",
    expires: new Date(0),
  });
}

// สร้างผลลัพธ์การเข้าสู่ระบบที่ล้มเหลวและล้างข้อมูล OIDC ชั่วคราว.
function fail(origin: URL, message: string, status: number) {
  const response = NextResponse.json({ error: message }, { status, headers: NO_STORE_HEADERS });
  clearFlowCookie(response, origin);
  return response;
}

// ตรวจ callback จาก Google, ยืนยันตัวตนและผูกบัญชี ก่อนสร้าง session และกลับเข้าระบบ
export async function GET(req: NextRequest) {
  const config = getGoogleOidcConfig();
  if (!config) {
    return NextResponse.json(
      { error: "ยังไม่ได้ตั้งค่า Google Sign-In ในสภาพแวดล้อมนี้" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const rawCookie = req.cookies.get(GOOGLE_OIDC_COOKIE_NAME)?.value;
  const flow = decodeOidcFlowCookie(rawCookie);
  if (!flow) {
    return fail(config.origin, "เซสชันการเข้าสู่ระบบด้วย Google หมดอายุหรือไม่ถูกต้อง", 400);
  }

  const params = req.nextUrl.searchParams;
  if (params.get("error")) {
    return fail(config.origin, "ยกเลิกหรือเข้าสู่ระบบด้วย Google ไม่สำเร็จ", 401);
  }

  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state || !constantTimeEqual(state, flow.state)) {
    return fail(config.origin, "ข้อมูลยืนยันสถานะ (state) ไม่ถูกต้อง", 400);
  }

  const safeRedirect = sanitizeInternalRedirect(flow.redirectTo, config.origin, "/workspaces");
  if (!safeRedirect) {
    return fail(config.origin, "ปลายทางหลังเข้าสู่ระบบไม่ถูกต้อง", 400);
  }

  try {
    const { idToken } = await exchangeGoogleAuthorizationCode({
      code,
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri,
      codeVerifier: flow.codeVerifier,
    });

    let jwks = await fetchGoogleJwks();
    let identity;
    try {
      identity = verifyGoogleIdToken(idToken, {
        clientId: config.clientId,
        expectedNonce: flow.nonce,
        jwks,
      });
    } catch (firstError) {
      if (firstError instanceof Error && firstError.message === "Signing key not found") {
        jwks = await fetchGoogleJwks(fetch, true);
        identity = verifyGoogleIdToken(idToken, {
          clientId: config.clientId,
          expectedNonce: flow.nonce,
          jwks,
        });
      } else {
        throw firstError;
      }
    }

    const user = await upsertGoogleUserAccount(prisma, identity);

    // Pick the first non-archived workspace where this user already has membership (if any),
    // never automatically assigning legacy workspace ownership.
    const firstMember = await prisma.workspaceMember.findFirst({
      where: { userId: user.id, workspace: { archivedAt: null } },
      orderBy: { workspaceId: "asc" },
      select: { workspaceId: true },
    });

    const session = await createUserSession(user.id, req, firstMember?.workspaceId ?? null, {
      revokeUserTokenHashes: [flow.previousUserTokenHash],
      revokeAdminSession: true,
    });

    const response = NextResponse.redirect(new URL(safeRedirect, config.origin), {
      status: 302,
      headers: NO_STORE_HEADERS,
    });
    clearFlowCookie(response, config.origin);
    setAdminSessionCookie(response, config.origin, "", new Date(0));
    setUserSessionCookie(response, config.origin, session.token, session.expiresAt);
    return response;
  } catch (error) {
    if (error instanceof GoogleAccountEmailConflictError) {
      return fail(
        config.origin,
        "อีเมลนี้ถูกสมัครใช้งานด้วยรหัสผ่านไว้แล้ว ระบบไม่ผูกบัญชีให้อัตโนมัติ กรุณาเข้าสู่ระบบด้วยอีเมลและรหัสผ่าน",
        409,
      );
    }
    const message = error instanceof Error && error.message === "Google email is not verified"
      ? "บัญชี Google นี้ยังไม่ได้ยืนยันอีเมล"
      : "ยืนยันตัวตนด้วย Google ไม่สำเร็จ";
    return fail(config.origin, message, 401);
  }
}
