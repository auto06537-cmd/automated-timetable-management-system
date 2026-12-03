// โมดูลนี้จำกัดความถี่คำขอและงานเข้ารหัสรหัสผ่าน.
type RateLimitEntry = {
  count: number;
  resetAt: number;
};

type RateLimitConfig = {
  maxAttempts: number;
  windowMs: number;
  nowMs?: number;
};

type RateLimitRequest = {
  ip?: string | null;
  headers: { get(name: string): string | null };
};

const buckets = new Map<string, Map<string, RateLimitEntry>>();
const MAX_KEYS_PER_BUCKET = 2000;
const ALLOWED_PROXY_HEADERS = new Set(["x-forwarded-for", "x-real-ip", "cf-connecting-ip"]);
const DEFAULT_MAX_CONCURRENT_BCRYPT = 4;

let activeBcryptJobs = 0;

// ระบุข้อผิดพลาดเมื่อจำนวนงาน bcrypt พร้อมกันถึงขีดจำกัด
export class BcryptConcurrencyLimitError extends Error {
  // ใช้แจ้งว่าเกินจำนวนงาน bcrypt ที่อนุญาตให้ทำพร้อมกัน.
  constructor() {
    super("Too many concurrent password hashing or verification requests");
    this.name = "BcryptConcurrencyLimitError";
  }
}

// ปรับรูปแบบ IP address ก่อนใช้เป็น key สำหรับจำกัดคำขอ.
function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim().toLowerCase();
  if (!value || value.length > 64) return null;
  if (value.startsWith("::ffff:")) value = value.slice(7);
  // Strip optional brackets around IPv6 literal
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (!/^[0-9a-f:.]+$/.test(value)) return null;
  return value;
}

// อ่านรายการ proxy ที่ระบบเชื่อถือจากการตั้งค่า.
function getTrustedProxySet(): Set<string> {
  const raw = process.env.TRUSTED_PROXY_IPS ?? "";
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const ip = normalizeIp(part);
    if (ip) set.add(ip);
  }
  return set;
}

// เลือก header ของ proxy ที่อนุญาตให้ใช้หา IP ต้นทาง.
function getTrustedProxyHeader(): string {
  const configured = (process.env.TRUSTED_PROXY_HEADER ?? "x-forwarded-for").trim().toLowerCase();
  return ALLOWED_PROXY_HEADERS.has(configured) ? configured : "x-forwarded-for";
}

// Extracts client IP only when the direct transport peer IP is verified to be in TRUSTED_PROXY_IPS.
// When TRUSTED_PROXY_IPS is empty, or direct peer IP is missing/untrusted, forwarded headers are never trusted.
export function getClientRateLimitKey(req: RateLimitRequest): string {
  const directIp = normalizeIp(req.ip);
  const trustedProxies = getTrustedProxySet();

  if (trustedProxies.size === 0 || !directIp || !trustedProxies.has(directIp)) {
    return directIp ? `direct:${directIp}` : "direct:unknown";
  }

  const headerName = getTrustedProxyHeader();
  const headerVal = req.headers.get(headerName);
  if (!headerVal) {
    return `direct:${directIp}`;
  }

  if (headerName === "x-forwarded-for") {
    const hops = headerVal
      .split(",")
      .map(part => normalizeIp(part))
      .filter((ip): ip is string => ip !== null);
    if (hops.length === 0) {
      return `direct:${directIp}`;
    }
    // Walk right-to-left, skipping trusted proxy hops, so a client cannot spoof the leftmost entry.
    for (let i = hops.length - 1; i >= 0; i--) {
      if (!trustedProxies.has(hops[i])) {
        return `proxy:${hops[i]}`;
      }
    }
    return `proxy:${hops[0]}`;
  }

  const forwardedIp = normalizeIp(headerVal);
  return forwardedIp ? `proxy:${forwardedIp}` : `direct:${directIp}`;
}

// อ่านจำนวนงาน bcrypt สูงสุดที่อนุญาตให้ทำพร้อมกัน
export function getMaxConcurrentBcrypt(): number {
  const parsed = Number(process.env.AUTH_MAX_CONCURRENT_BCRYPT);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 16) return parsed;
  return DEFAULT_MAX_CONCURRENT_BCRYPT;
}

// รันงาน bcrypt ภายใต้ตัวจำกัดจำนวนงานพร้อมกัน
export async function withBcryptConcurrencyLimit<T>(
  operation: () => Promise<T>,
  maxConcurrent = getMaxConcurrentBcrypt(),
): Promise<T> {
  if (activeBcryptJobs >= maxConcurrent) {
    throw new BcryptConcurrencyLimitError();
  }
  activeBcryptJobs += 1;
  try {
    return await operation();
  } finally {
    activeBcryptJobs -= 1;
  }
}

// อ่านจำนวนงาน bcrypt ที่กำลังทำเพื่อใช้ตรวจสถานะ
export function getActiveBcryptJobsForTest(): number {
  return activeBcryptJobs;
}

// ดึงหรือสร้าง bucket ตัวนับสำหรับ rate limit key นั้น.
function getBucket(name: string) {
  let bucket = buckets.get(name);
  if (!bucket) {
    bucket = new Map<string, RateLimitEntry>();
    buckets.set(name, bucket);
  }
  return bucket;
}

// ลบ timestamp ที่พ้นหน้าต่างเวลาของ rate limit.
function pruneBucket(bucket: Map<string, RateLimitEntry>, nowMs: number) {
  if (bucket.size < MAX_KEYS_PER_BUCKET) return;
  for (const [key, entry] of bucket.entries()) {
    if (entry.resetAt <= nowMs) bucket.delete(key);
  }
  if (bucket.size >= MAX_KEYS_PER_BUCKET) {
    const oldest = bucket.keys().next().value;
    if (oldest !== undefined) bucket.delete(oldest);
  }
}

// ตรวจว่าคำขอจากกุญแจที่ระบุยังอยู่ในโควตาการใช้งานหรือไม่
export function checkRateLimit(bucketName: string, key: string, config: RateLimitConfig) {
  const nowMs = config.nowMs ?? Date.now();
  const bucket = getBucket(bucketName);
  const entry = bucket.get(key);
  if (!entry || entry.resetAt <= nowMs) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= config.maxAttempts) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

// บันทึกความพยายามใช้งานเพื่อบังคับ rate limit
export function recordRateLimitAttempt(bucketName: string, key: string, config: RateLimitConfig) {
  const nowMs = config.nowMs ?? Date.now();
  const bucket = getBucket(bucketName);
  pruneBucket(bucket, nowMs);
  const entry = bucket.get(key);
  if (!entry || entry.resetAt <= nowMs) {
    const next = { count: 1, resetAt: nowMs + config.windowMs };
    bucket.set(key, next);
    return { allowed: next.count <= config.maxAttempts, retryAfterSeconds: 0 };
  }
  entry.count += 1;
  if (entry.count > config.maxAttempts) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

// ล้างตัวนับ rate limit ของกุญแจที่ระบุ
export function resetRateLimit(bucketName: string, key: string) {
  buckets.get(bucketName)?.delete(key);
}

// ล้างตัวนับ rate limit ทั้งหมดในหน่วยความจำ
export function clearAllRateLimits() {
  buckets.clear();
}
