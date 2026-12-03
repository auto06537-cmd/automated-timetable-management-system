// หน้าบัญชีผู้ใช้สำหรับ register; เตรียมสถานะและแสดงแบบฟอร์มที่เกี่ยวข้อง.
import RegisterPageClient from "@/components/RegisterPageClient";
import { getAppOrigin } from "@/lib/auth";
import { isEmailRegistrationAvailable } from "@/lib/mail";

export const dynamic = "force-dynamic";

// เตรียมสถานะการสมัครและแสดงหน้าสร้างบัญชีผู้ใช้
export default function RegisterPage({
  searchParams,
}: {
  searchParams?: { next?: string };
}) {
  // เตรียมหน้าสมัครบัญชีและส่งข้อมูลยืนยันอีเมล.
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
  const emailEnabled = isEmailRegistrationAvailable(getAppOrigin());
  const nextPath = typeof searchParams?.next === "string" ? searchParams.next : undefined;

  return (
    <RegisterPageClient
      googleEnabled={googleEnabled}
      emailEnabled={emailEnabled}
      nextPath={nextPath}
    />
  );
}
