// API endpoint /auth/google/start; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { requestUserTokenHash } from "@/lib/auth";
import {
  buildGoogleAuthUrl,
  createOidcFlowState,
  encodeOidcFlowCookie,
  getGoogleOidcConfig,
  GOOGLE_OIDC_COOKIE_NAME,
  GOOGLE_OIDC_FLOW_TTL_MS,
  sanitizeInternalRedirect,
} from "@/lib/google-oidc";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

// ตรวจ config และ next URL, สร้าง OIDC state/nonce/PKCE cookie แล้ว redirect ไป Google Sign-In
export async function GET(req: NextRequest) {
  // เตรียม OIDC state และ cookie ก่อนเปลี่ยนเส้นทางไป Google.
  const config = getGoogleOidcConfig();
  if (!config) {
    return NextResponse.json(
      { error: "ยังไม่ได้ตั้งค่า Google Sign-In ในสภาพแวดล้อมนี้" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const nextParam = req.nextUrl.searchParams.get("next");
  const redirectTo = sanitizeInternalRedirect(nextParam, config.origin, "/workspaces");
  if (!redirectTo) {
    return NextResponse.json(
      { error: "ปลายทางหลังเข้าสู่ระบบไม่ถูกต้อง" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const previousUserTokenHash = requestUserTokenHash(req);
  const { flow, codeChallenge } = createOidcFlowState(redirectTo, Date.now(), previousUserTokenHash);
  const authUrl = buildGoogleAuthUrl({
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    state: flow.state,
    nonce: flow.nonce,
    codeChallenge,
  });

  const response = NextResponse.redirect(authUrl, { status: 302, headers: NO_STORE_HEADERS });
  response.cookies.set(GOOGLE_OIDC_COOKIE_NAME, encodeOidcFlowCookie(flow), {
    httpOnly: true,
    sameSite: "lax",
    secure: config.origin.protocol === "https:",
    path: "/api/auth/google/callback",
    maxAge: Math.floor(GOOGLE_OIDC_FLOW_TTL_MS / 1000),
  });
  return response;
}
