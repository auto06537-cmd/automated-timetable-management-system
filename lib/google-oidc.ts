// โมดูลนี้จัดการ Google Sign-In ผ่าน OIDC.
import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
  type JsonWebKey as CryptoJsonWebKey,
} from "node:crypto";
import { getAppOrigin } from "./auth";

// Official Google OpenID Connect endpoints:
// https://developers.google.com/identity/openid-connect/openid-connect
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_OIDC_COOKIE_NAME = "google_oidc_flow";
export const GOOGLE_OIDC_FLOW_TTL_MS = 10 * 60 * 1000;

const ALLOWED_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_MS = 60 * 1000;

export type GoogleOidcConfig = {
  clientId: string;
  clientSecret: string;
  origin: URL;
  redirectUri: string;
};

export type GoogleOidcFlowState = {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectTo: string;
  issuedAt: number;
  previousUserTokenHash?: string | null;
};

export type VerifiedGoogleIdentity = {
  sub: string;
  email: string;
  displayName: string | null;
};

export type GoogleJwk = {
  kty: string;
  kid?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
};

// อ่านและตรวจการตั้งค่า Google OIDC ที่จำเป็นต่อการเข้าสู่ระบบ
export function getGoogleOidcConfig(): GoogleOidcConfig | null {
  const origin = getAppOrigin();
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!origin || !clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    origin,
    redirectUri: `${origin.origin}/api/auth/google/callback`,
  };
}

// จำกัดปลายทาง redirect ให้เป็นเส้นทางภายในระบบที่ปลอดภัย
export function sanitizeInternalRedirect(next: string | null | undefined, origin: URL, fallback = "/workspaces"): string | null {
  if (next === null || next === undefined || next === "") return fallback;
  if (typeof next !== "string") return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(next)) return null;
  try {
    const resolved = new URL(next, origin.origin);
    if (resolved.origin !== origin.origin) return null;
    return `${resolved.pathname}${resolved.search}`;
  } catch {
    return null;
  }
}

// สร้าง state, nonce และ PKCE verifier สำหรับป้องกันการปลอมคำขอ OIDC
export function createOidcFlowState(
  redirectTo: string,
  nowMs = Date.now(),
  previousUserTokenHash: string | null = null,
): {
  flow: GoogleOidcFlowState;
  codeChallenge: string;
} {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const flow: GoogleOidcFlowState = {
    state: randomBytes(32).toString("base64url"),
    nonce: randomBytes(32).toString("base64url"),
    codeVerifier,
    redirectTo,
    issuedAt: nowMs,
    ...(previousUserTokenHash ? { previousUserTokenHash } : {}),
  };
  return { flow, codeChallenge };
}

// เข้ารหัสข้อมูลชั่วคราวของ OIDC flow เพื่อเก็บใน cookie
export function encodeOidcFlowCookie(flow: GoogleOidcFlowState): string {
  return Buffer.from(JSON.stringify(flow), "utf8").toString("base64url");
}

// ถอดรหัสและตรวจรูปแบบข้อมูล OIDC flow จาก cookie
export function decodeOidcFlowCookie(raw: string | undefined, nowMs = Date.now()): GoogleOidcFlowState | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<GoogleOidcFlowState>;
    if (
      typeof parsed.state !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(parsed.state) ||
      typeof parsed.nonce !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(parsed.nonce) ||
      typeof parsed.codeVerifier !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(parsed.codeVerifier) ||
      typeof parsed.redirectTo !== "string" ||
      typeof parsed.issuedAt !== "number" || !Number.isFinite(parsed.issuedAt)
    ) {
      return null;
    }
    if (
      parsed.previousUserTokenHash !== undefined &&
      parsed.previousUserTokenHash !== null &&
      (typeof parsed.previousUserTokenHash !== "string" || !/^[0-9a-f]{64}$/.test(parsed.previousUserTokenHash))
    ) {
      return null;
    }
    if (nowMs - parsed.issuedAt > GOOGLE_OIDC_FLOW_TTL_MS || parsed.issuedAt - nowMs > CLOCK_SKEW_MS) {
      return null;
    }
    return parsed as GoogleOidcFlowState;
  } catch {
    return null;
  }
}

// เปรียบเทียบ secret โดยลดการรั่วของเวลาจากความต่างของข้อมูล
export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// ประกอบ URL สำหรับเริ่มขั้นตอน Google Sign-In ด้วยค่าที่ตรวจแล้ว
export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

let cachedJwks: { keys: GoogleJwk[]; expiresAt: number } | null = null;

// ดึงชุด public keys ของ Google สำหรับตรวจลายเซ็น ID token
export async function fetchGoogleJwks(
  fetchFn: typeof fetch = fetch,
  forceRefresh = false,
  nowMs = Date.now(),
): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAt > nowMs) {
    return cachedJwks.keys;
  }
  const response = await fetchFn(GOOGLE_JWKS_URL, { cache: "no-store" });
  if (!response.ok) {
    throw new Error("Failed to fetch Google JWKS");
  }
  const body = await response.json() as { keys?: unknown };
  if (!Array.isArray(body.keys)) {
    throw new Error("Invalid Google JWKS payload");
  }
  const keys = body.keys.filter((k): k is GoogleJwk => typeof k === "object" && k !== null && typeof (k as GoogleJwk).kty === "string");
  cachedJwks = { keys, expiresAt: nowMs + 60 * 60 * 1000 };
  return keys;
}

// ตรวจลายเซ็นและ claims ของ ID token แล้วคืนข้อมูลบัญชีที่เชื่อถือได้
export function verifyGoogleIdToken(
  idToken: string,
  params: {
    clientId: string;
    expectedNonce: string;
    jwks: GoogleJwk[];
    nowMs?: number;
  },
): VerifiedGoogleIdentity {
  const nowMs = params.nowMs ?? Date.now();
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed ID token");
  }
  const [rawHeader, rawPayload, rawSignature] = parts;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8")) as Record<string, unknown>;
    payload = JSON.parse(Buffer.from(rawPayload, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid ID token encoding");
  }

  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    throw new Error("Unsupported ID token algorithm or missing kid");
  }

  const jwk = params.jwks.find(k => k.kty === "RSA" && k.kid === header.kid);
  if (!jwk) {
    throw new Error("Signing key not found");
  }

  const publicKey = createPublicKey({ key: jwk as CryptoJsonWebKey, format: "jwk" });
  const signatureValid = verify(
    "RSA-SHA256",
    Buffer.from(`${rawHeader}.${rawPayload}`, "utf8"),
    publicKey,
    Buffer.from(rawSignature, "base64url"),
  );
  if (!signatureValid) {
    throw new Error("Invalid ID token signature");
  }

  if (typeof payload.iss !== "string" || !ALLOWED_ISSUERS.has(payload.iss)) {
    throw new Error("Invalid ID token issuer");
  }
  if (payload.aud !== params.clientId) {
    throw new Error("Invalid ID token audience");
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp * 1000 <= nowMs) {
    throw new Error("ID token expired");
  }
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || payload.iat * 1000 > nowMs + CLOCK_SKEW_MS) {
    throw new Error("Invalid ID token issued-at time");
  }
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, params.expectedNonce)) {
    throw new Error("ID token nonce mismatch");
  }
  if (typeof payload.sub !== "string" || !payload.sub.trim() || payload.sub.length > 255) {
    throw new Error("Invalid ID token subject");
  }
  if (payload.email_verified !== true) {
    throw new Error("Google email is not verified");
  }
  if (typeof payload.email !== "string") {
    throw new Error("Missing email claim");
  }
  const email = payload.email.trim().toLowerCase();
  if (!email || !email.includes("@") || email.length > 255) {
    throw new Error("Invalid email claim");
  }
  const displayName = typeof payload.name === "string" && payload.name.trim()
    ? payload.name.trim().slice(0, 120)
    : null;

  return { sub: payload.sub, email, displayName };
}

// แลก authorization code กับ Google เพื่อรับ token ของ OIDC flow
export async function exchangeGoogleAuthorizationCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
  fetchFn?: typeof fetch;
}): Promise<{ idToken: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
    code_verifier: params.codeVerifier,
  });
  const response = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("Google token exchange failed");
  }
  const data = await response.json() as { id_token?: unknown };
  if (typeof data.id_token !== "string" || !data.id_token) {
    throw new Error("Google token response missing id_token");
  }
  return { idToken: data.id_token };
}

// แทนข้อผิดพลาดเมื่ออีเมล Google ขัดแย้งกับบัญชีที่มีอยู่
export class GoogleAccountEmailConflictError extends Error {
  // สร้างข้อผิดพลาดเฉพาะเมื่ออีเมล Google ชนกับบัญชีที่สมัครด้วยรหัสผ่าน.
  constructor() {
    super("Google email conflicts with an existing password-based account");
    this.name = "GoogleAccountEmailConflictError";
  }
}

export type UserAccountStore = {
  userAccount: {
    findUnique(args: {
      where: { googleSubject: string } | { email: string };
      select: { id: true; googleSubject?: true; email: true; emailVerifiedAt?: true; displayName: true };
    }): Promise<{ id: number; googleSubject?: string | null; email: string; emailVerifiedAt?: Date | null; displayName: string | null } | null>;
    update(args: {
      where: { id: number };
      data: { email: string; displayName: string | null; emailVerifiedAt?: Date };
      select: { id: true; email: true; displayName: true };
    }): Promise<{ id: number; email: string; displayName: string | null }>;
    create(args: {
      data: { googleSubject: string; email: string; emailVerifiedAt: Date; displayName: string | null };
      select: { id: true; email: true; displayName: true };
    }): Promise<{ id: number; email: string; displayName: string | null }>;
  };
};

// Uses Google `sub` as the stable primary identity. Never auto-links a password-based account by email.
export async function upsertGoogleUserAccount(store: UserAccountStore, identity: VerifiedGoogleIdentity) {
  const existing = await store.userAccount.findUnique({
    where: { googleSubject: identity.sub },
    select: { id: true, email: true, emailVerifiedAt: true, displayName: true },
  });
  if (existing) {
    if (existing.email !== identity.email) {
      const collision = await store.userAccount.findUnique({
        where: { email: identity.email },
        select: { id: true, email: true, displayName: true },
      });
      if (collision && collision.id !== existing.id) {
        throw new GoogleAccountEmailConflictError();
      }
    }
    if (existing.email === identity.email && existing.displayName === identity.displayName && existing.emailVerifiedAt) {
      return existing;
    }
    return store.userAccount.update({
      where: { id: existing.id },
      data: {
        email: identity.email,
        displayName: identity.displayName,
        emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
      },
      select: { id: true, email: true, displayName: true },
    });
  }

  const existingByEmail = await store.userAccount.findUnique({
    where: { email: identity.email },
    select: { id: true, googleSubject: true, email: true, displayName: true },
  });
  if (existingByEmail) {
    throw new GoogleAccountEmailConflictError();
  }

  return store.userAccount.create({
    data: {
      googleSubject: identity.sub,
      email: identity.email,
      emailVerifiedAt: new Date(),
      displayName: identity.displayName,
    },
    select: { id: true, email: true, displayName: true },
  });
}
