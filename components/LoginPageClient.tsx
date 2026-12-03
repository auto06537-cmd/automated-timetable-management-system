"use client";
// React component LoginPageClient; the component comment describes its UI and user interactions.

import Link from "next/link";
import { useState, type FormEvent } from "react";
import DevelopmentPreview from "@/components/DevelopmentPreview";

// จัดการแบบฟอร์มเข้าสู่ระบบและแสดงตัวเลือกล็อกอินที่เปิดใช้งาน
export default function LoginPageClient({
  previewEnabled,
  localDemoEnabled = false,
  googleEnabled = false,
  nextPath,
}: {
  previewEnabled: boolean;
  localDemoEnabled?: boolean;
  googleEnabled?: boolean;
  nextPath?: string;
}) {
  const [pending, setPending] = useState(false);
  const [demoPending, setDemoPending] = useState(false);
  const [status, setStatus] = useState<{ message: string; ok: boolean } | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  // จัดการ enterLocalDemo ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function enterLocalDemo() {
    if (pending || demoPending) return;
    setDemoPending(true);
    setStatus(null);
    try {
      const response = await fetch("/api/auth/demo-login", { method: "POST" });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.ok === true) {
        window.location.replace(typeof result.redirectTo === "string" ? result.redirectTo : "/");
      } else {
        setStatus({
          ok: false,
          message: typeof result?.error === "string" ? result.error : "ไม่สามารถเปิดโหมดทดลองได้ในขณะนี้",
        });
      }
    } catch {
      setStatus({ ok: false, message: "เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่" });
    } finally {
      setDemoPending(false);
    }
  }

  // จัดการ submitEmailLogin ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function submitEmailLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || demoPending) return;
    const form = event.currentTarget;
    const { email, password } = Object.fromEntries(new FormData(form));
    setPending(true);
    setStatus(null);
    try {
      const response = await fetch("/api/auth/email-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const result = await response.json();
      if (response.ok && result.ok === true) {
        form.reset();
        window.location.replace(typeof result.redirectTo === "string" ? result.redirectTo : "/workspaces");
      } else {
        setStatus({
          ok: false,
          message: typeof result.error === "string" ? result.error : "ตรวจสอบการเข้าสู่ระบบไม่ได้ในขณะนี้",
        });
      }
    } catch {
      setStatus({ ok: false, message: "เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่" });
    } finally {
      setPending(false);
    }
  }

  if (showPreview && previewEnabled) {
    return <DevelopmentPreview onExit={() => setShowPreview(false)} />;
  }

  const inputClass =
    "mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:bg-slate-50";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-2xl text-white shadow-sm">
          🗓️
        </div>
        <h1 className="text-2xl font-bold text-slate-900">ระบบจัดตารางเรียนอัตโนมัติ</h1>
        <p className="mt-1 text-sm text-slate-600">เข้าสู่ระบบด้วยอีเมลหรือบัญชี Google เพื่อจัดการและตรวจดูตารางสอน</p>
      </div>

      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <h2 className="text-base font-semibold text-slate-900">เข้าสู่ระบบด้วยอีเมล</h2>
        <p className="mt-1 text-xs text-slate-500">
          สำหรับผู้ดูแลชุดงาน ผู้ช่วยจัดตาราง ผู้ตรวจดู และครูผู้สอน
        </p>

        <form method="post" onSubmit={submitEmailLogin} className="mt-4 space-y-4" aria-busy={pending}>
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-slate-800">อีเมล</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={255}
              disabled={pending || demoPending}
              placeholder="name@school.ac.th"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="email-password" className="block text-sm font-medium text-slate-800">รหัสผ่าน</label>
            <input
              id="email-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={72}
              disabled={pending || demoPending}
              placeholder="กรอกรหัสผ่านของคุณ"
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            disabled={pending || demoPending}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
          >
            {pending ? "กำลังตรวจสอบ…" : "เข้าสู่ระบบด้วยอีเมล"}
          </button>
          {status && (
            <p
              role={status.ok ? "status" : "alert"}
              className={`rounded-lg border px-3.5 py-2.5 text-sm ${
                status.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {status.message}
            </p>
          )}
        </form>

        <div className="mt-6 border-t border-slate-100 pt-5">
          <p className="mb-2.5 text-xs font-medium text-slate-600">หรือเข้าสู่ระบบด้วยบัญชี Google</p>
          {googleEnabled ? (
            <a
              href={nextPath ? `/api/auth/google/start?next=${encodeURIComponent(nextPath)}` : "/api/auth/google/start"}
              className="block w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              เข้าสู่ระบบด้วย Google
            </a>
          ) : (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
              Google Sign-In ยังไม่เปิดใช้งานในสภาพแวดล้อมนี้ กรุณาใช้อีเมลและรหัสผ่านด้านบน
            </p>
          )}
        </div>

        <p className="mt-6 border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
          ยังไม่มีบัญชี?{" "}
          <Link href="/register" className="font-semibold text-indigo-700 hover:underline">
            สมัครบัญชีใหม่
          </Link>
        </p>

        {localDemoEnabled && (
          <div className="mt-5 border-t border-slate-100 pt-5">
            <p className="mb-2 text-xs font-medium text-slate-700">ทดสอบใช้งานบนเครื่องนี้ทันที (Localhost เท่านั้น)</p>
            <button
              type="button"
              disabled={pending || demoPending}
              onClick={() => void enterLocalDemo()}
              className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
            >
              {demoPending ? "กำลังเตรียมชุดงานทดลอง…" : "เข้าโหมดทดลอง"}
            </button>
            <p className="mt-1.5 text-xs text-slate-500">
              เข้าสู่บัญชี Owner ทดลองพร้อมชุดงานตัวอย่างผ่านเซสชันปกติ (ปิดอัตโนมัติบน Staging/Production)
            </p>
          </div>
        )}

        {previewEnabled && (
          <div className="mt-5 border-t border-slate-100 pt-5">
            <p className="mb-2.5 text-xs text-slate-600">ต้องการดูหน้าจอระบบด้วยข้อมูลตัวอย่างหรือไม่</p>
            <button
              type="button"
              onClick={() => setShowPreview(true)}
              className="w-full rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-medium text-indigo-800 hover:bg-indigo-100"
            >
              เข้าใช้งานโหมดตัวอย่าง (Bypass)
            </button>
            <p className="mt-2 text-xs text-slate-500">โหมดนี้แสดงข้อมูลจำลองเท่านั้น และไม่มีการบันทึกข้อมูล</p>
          </div>
        )}
      </section>
    </main>
  );
}
