"use client";
// React component RegisterPageClient; the component comment describes its UI and user interactions.

import Link from "next/link";
import { useState, type FormEvent } from "react";

// จัดการแบบฟอร์มสมัครบัญชีและแสดงผลการส่งข้อมูล
export default function RegisterPageClient({
  googleEnabled = false,
  emailEnabled = false,
  nextPath,
}: {
  googleEnabled?: boolean;
  emailEnabled?: boolean;
  nextPath?: string;
}) {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ message: string; ok: boolean; verificationUrl?: string } | null>(null);

  // ตรวจและส่งแบบฟอร์มไปยัง API แล้วแสดงผลการบันทึก.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const email = String(formData.get("email") ?? "").trim();

    if (!email) {
      setStatus({ ok: false, message: "กรุณากรอกอีเมลให้ถูกต้อง" });
      return;
    }

    setPending(true);
    setStatus(null);
    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json();
      if (response.ok && result.ok === true) {
        form.reset();
        setStatus({
          ok: true,
          message:
            typeof result.message === "string"
              ? result.message
              : "ส่งลิงก์ยืนยันไปยังอีเมลแล้ว กรุณาเปิดลิงก์เพื่อตั้งรหัสผ่านและเปิดใช้งานบัญชี",
          verificationUrl: typeof result.verificationUrl === "string" ? result.verificationUrl : undefined,
        });
      } else {
        setStatus({
          ok: false,
          message: typeof result.error === "string" ? result.error : "ไม่สามารถส่งคำขอสมัครบัญชีได้ในขณะนี้",
        });
      }
    } catch {
      setStatus({ ok: false, message: "เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่" });
    } finally {
      setPending(false);
    }
  }

  const googleHref = nextPath
    ? `/api/auth/google/start?next=${encodeURIComponent(nextPath)}`
    : "/api/auth/google/start";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-2xl text-white shadow-sm">
          🗓️
        </div>
        <h1 className="text-2xl font-bold text-slate-900">สมัครบัญชีใหม่</h1>
        <p className="mt-1 text-sm text-slate-600">สร้างบัญชีเพื่อจัดการชุดงานจัดตารางเรียนของคุณ</p>
      </div>

      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div>
          {googleEnabled ? (
            <a
              href={googleHref}
              className="block w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-center text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              สมัครด้วย Google
            </a>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
              <p className="font-semibold">การสมัครด้วย Google ยังไม่พร้อมใช้งานในสภาพแวดล้อมนี้</p>
              <p className="mt-1 text-amber-900">
                ผู้ดูแลระบบต้องตั้งค่า Google OAuth ก่อน คุณยังสามารถสมัครด้วยอีเมลด้านล่างได้ตามปกติ
              </p>
            </div>
          )}
        </div>

        <div className="my-5 flex items-center gap-3 text-xs text-slate-400">
          <span className="h-px flex-1 bg-slate-200" />
          <span>หรือสมัครด้วยอีเมล</span>
          <span className="h-px flex-1 bg-slate-200" />
        </div>

        {!emailEnabled ? (
          <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-950">
            <p className="font-semibold">การสมัครด้วยอีเมลยังไม่พร้อมใช้งานในระบบนี้</p>
            <p className="mt-1 text-amber-900">
              ระบบออนไลน์ยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล (MAIL_WEBHOOK_URL และ MAIL_FROM) จึงยังไม่สามารถส่งลิงก์ยืนยันอีเมลได้
            </p>
          </div>
        ) : (
          <form method="post" onSubmit={submit} className="space-y-4" aria-busy={pending}>
            <ol className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <li className="font-semibold text-indigo-700">1. กรอกอีเมล</li>
              <li aria-hidden="true">→</li>
              <li>2. เปิดลิงก์ในอีเมลเพื่อตั้งรหัสผ่าน</li>
            </ol>
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-800">อีเมล</label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={255}
                disabled={pending}
                placeholder="name@school.ac.th"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:bg-slate-50"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                ระบบจะส่งลิงก์ยืนยันแบบใช้ครั้งเดียวไปยังอีเมลนี้ เพื่อให้เจ้าของอีเมลตั้งรหัสผ่านเอง
              </p>
            </div>
            <button
              type="submit"
              disabled={pending}
              className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60"
            >
              {pending ? "กำลังส่งลิงก์ยืนยัน…" : "ส่งลิงก์ยืนยันอีเมล"}
            </button>
            {status && (
              <div className="space-y-2">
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
                {status.verificationUrl && (
                  <p className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-900">
                    ลิงก์ทดสอบสำหรับ localhost เท่านั้น:{" "}
                    <a href={status.verificationUrl} className="font-semibold underline">
                      เปิดลิงก์ยืนยันและตั้งรหัสผ่าน
                    </a>
                  </p>
                )}
              </div>
            )}
          </form>
        )}

        <p className="mt-6 border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
          มีบัญชีอยู่แล้ว?{" "}
          <Link href="/login" className="font-semibold text-indigo-700 hover:underline">
            กลับไปหน้าเข้าสู่ระบบ
          </Link>
        </p>
      </section>
    </main>
  );
}
