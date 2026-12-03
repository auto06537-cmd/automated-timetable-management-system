// หน้าบัญชีผู้ใช้สำหรับ login; เตรียมสถานะและแสดงแบบฟอร์มที่เกี่ยวข้อง.
import LoginPageClient from "@/components/LoginPageClient";
import { isDevelopmentPreviewEnabled } from "@/lib/development-preview-access";
import { isLocalDemoModeEnabled } from "@/lib/local-demo";

export const dynamic = "force-dynamic";

// เตรียมสถานะการเข้าสู่ระบบและแสดงหน้าล็อกอิน
export default function LoginPage({
  searchParams,
}: {
  searchParams?: { next?: string };
}) {
  // NODE_ENV is inlined as "production" in production builds. The private flag
  // is an additional opt-in for the local development server only.
  const previewEnabled = isDevelopmentPreviewEnabled(
    process.env.NODE_ENV,
    process.env.ENABLE_UI_PREVIEW,
  );
  const localDemoEnabled = isLocalDemoModeEnabled();
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
  const nextPath = typeof searchParams?.next === "string" ? searchParams.next : undefined;

  return (
    <LoginPageClient
      previewEnabled={previewEnabled}
      localDemoEnabled={localDemoEnabled}
      googleEnabled={googleEnabled}
      nextPath={nextPath}
    />
  );
}
