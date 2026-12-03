"use client";
// React component AcceptInvitationClient; the component comment describes its UI and user interactions.

import { useState } from "react";
import Link from "next/link";

// จัดการการตอบรับคำเชิญจากฝั่งเบราว์เซอร์และแสดงผลสถานะ
export default function AcceptInvitationClient({
  token,
  isGoogleSignedIn,
  userEmail,
}: {
  token: string;
  isGoogleSignedIn: boolean;
  userEmail: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState<{ workspaceName: string; role: string } | null>(null);

  // จัดการ accept ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function accept() {
    if (busy || !token) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "รับคำเชิญไม่ได้");
      }
      setAccepted({ workspaceName: data.workspaceName, role: data.role });
    } catch (err) {
      setError(err instanceof Error ? err.message : "รับคำเชิญไม่ได้");
    } finally {
      setBusy(false);
    }
  }

  const nextUrl = `/invitations/accept?token=${encodeURIComponent(token)}`;

  return (
    <section className="mx-auto mt-12 w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
      <h1 className="text-xl font-semibold text-gray-900">รับคำเชิญเข้าร่วมชุดงาน</h1>

      {!token ? (
        <p role="alert" className="text-sm text-red-700">ลิงก์คำเชิญไม่ครบถ้วน กรุณาขอลิงก์ใหม่จากเจ้าของชุดงาน</p>
      ) : accepted ? (
        <div className="space-y-3">
          <p role="status" className="text-sm text-green-700">
            เข้าร่วมชุดงาน <strong>{accepted.workspaceName}</strong> ในบทบาท <strong>{accepted.role}</strong> เรียบร้อยแล้ว
          </p>
          <Link href="/workspaces" className="inline-block rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white">
            ไปที่หน้าชุดงาน
          </Link>
        </div>
      ) : !isGoogleSignedIn ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-600">
            กรุณาเข้าสู่ระบบด้วยบัญชี Google ที่ตรงกับอีเมลที่ได้รับเชิญ
          </p>
          <a
            href={`/api/auth/google/start?next=${encodeURIComponent(nextUrl)}`}
            className="block w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-center text-sm font-medium text-white hover:bg-indigo-700"
          >
            เข้าสู่ระบบด้วย Google
          </a>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            กำลังเข้าสู่ระบบด้วยบัญชี Google: <strong>{userEmail}</strong>
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void accept()}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {busy ? "กำลังยืนยันคำเชิญ…" : "ยืนยันรับคำเชิญ"}
          </button>
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
      )}
    </section>
  );
}
