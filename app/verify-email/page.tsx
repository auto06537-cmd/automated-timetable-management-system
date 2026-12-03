// หน้าบัญชีผู้ใช้สำหรับ verify-email; เตรียมสถานะและแสดงแบบฟอร์มที่เกี่ยวข้อง.
import VerifyEmailClient from "@/components/VerifyEmailClient";

export const dynamic = "force-dynamic";

// แสดงหน้าตรวจสอบและยืนยันอีเมลของบัญชี
export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams?: { token?: string };
}) {
  // อ่าน token ยืนยันอีเมลและแสดงผลการยืนยันบัญชี.
  const token = typeof searchParams?.token === "string" ? searchParams.token.trim() : "";

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <VerifyEmailClient token={token} />
    </main>
  );
}
