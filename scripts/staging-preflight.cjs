// ตรวจค่าตั้งค่าและบริการที่จำเป็นก่อนนำเว็บขึ้น Staging.
const TIMEOUT_MS = 5_000;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const redirects = new Set([301, 302, 303, 307, 308]);

// ตรวจ APP_ORIGIN ให้เป็น URL ที่ผ่านเงื่อนไขระบบ.
function parseOrigin(value, allowLocal) {
  try {
    const url = new URL(value);
    if (url.pathname !== "/" || url.username || url.password || url.search || url.hash) return null;
    const local = loopbackHosts.has(url.hostname);
    if (local && !allowLocal) return null;
    return url.protocol === "https:" || (local && url.protocol === "http:") ? url.origin : null;
  } catch {
    return null;
  }
}

// ตรวจค่าตั้งค่า Staging ที่จำเป็นและรวบรวมปัญหาที่พบ.
async function inspect(origin, path, read) {
  const response = await fetch(new URL(path, origin), {
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  try {
    return await read(response);
  } finally {
    if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
  }
}

// ตรวจเงื่อนไขหนึ่งข้อของ preflight แล้วบันทึกผลผ่านหรือไม่ผ่าน.
async function check(label, task) {
  try {
    const { ok, detail } = await task();
    console.log((ok ? "PASS " : "FAIL ") + label + " — " + detail);
    return ok;
  } catch {
    console.log("FAIL " + label + " — เชื่อมต่อหรืออ่านผลตรวจไม่ได้");
    return false;
  }
}

// เริ่มขั้นตอนนำเข้าหรือประมวลผลข้อมูลตามตัวเลือกที่กำหนด.
async function run(origin) {
  const results = await Promise.all([
    check("หน้าเข้าสู่ระบบ", () => inspect(origin, "/login", async response => {
      const html = response.ok ? await response.text() : "";
      return { ok: response.status === 200 && html.includes("เข้าสู่ระบบ"), detail: "HTTP " + response.status };
    })),
    check("หน้าสมัครด้วยอีเมลพร้อมรับคำขอ", () => inspect(origin, "/register", async response => {
      const html = response.ok ? await response.text() : "";
      const formPresent = /<input\b[^>]*\bname=["']email["']/i.test(html);
      return {
        ok: response.status === 200 && html.includes("สมัครบัญชีใหม่") && formPresent,
        detail: response.status === 200 ? (formPresent ? "พบฟอร์มสมัครบัญชี" : "ไม่พบฟอร์มสมัครบัญชี") : "HTTP " + response.status,
      };
    })),
    check("หน้าอ่านตารางเผยแพร่ปฏิเสธคำขอที่ยังไม่ได้เข้าสู่ระบบ", () => inspect(
      origin, "/api/published-timetable", response => ({ ok: response.status === 401, detail: "HTTP " + response.status }),
    )),
    check("เริ่ม Google Sign-In และส่ง callback ตรงกับ origin", () => inspect(origin, "/api/auth/google/start", response => {
      if (!redirects.has(response.status)) return { ok: false, detail: "HTTP " + response.status };
      const location = response.headers.get("location");
      if (!location) return { ok: false, detail: "ไม่มีปลายทาง OAuth" };
      let destination;
      try {
        destination = new URL(location, origin);
      } catch {
        return { ok: false, detail: "ปลายทาง OAuth ไม่ถูกต้อง" };
      }
      const params = destination.searchParams;
      const ok = destination.origin === "https://accounts.google.com"
        && destination.pathname === "/o/oauth2/v2/auth"
        && params.get("redirect_uri") === origin + "/api/auth/google/callback"
        && params.get("response_type") === "code"
        && params.get("code_challenge_method") === "S256"
        && ["client_id", "state", "nonce", "code_challenge"].every(key => Boolean(params.get(key)));
      return { ok, detail: ok ? "OAuth redirect และ callback ตรงตามที่คาด" : "OAuth redirect หรือ callback ไม่ตรงตามที่คาด" };
    })),
  ]);
  console.log("ต้องตรวจแยกผ่านเบราว์เซอร์: อีเมลเข้ากล่องจริงและ Google callback ด้วยบัญชีจริง");
  return results.every(Boolean) ? 0 : 1;
}

// ดำเนินขั้นตอน main ของสคริปต์ตรวจระบบหรือ benchmark.
async function main() {
  const [value, ...options] = process.argv.slice(2);
  const allowLocal = options.length === 1 && options[0] === "--allow-local";
  const origin = parseOrigin(value, allowLocal);
  if (!origin || (options.length !== 0 && !allowLocal)) {
    console.error("ใช้งาน: node scripts/staging-preflight.cjs https://<staging-host> [--allow-local สำหรับ loopback เท่านั้น]");
    return 2;
  }
  return run(origin);
}

void main().then(code => { process.exitCode = code; }).catch(() => {
  console.error("ไม่สามารถตรวจสถานะระบบได้");
  process.exitCode = 1;
});
