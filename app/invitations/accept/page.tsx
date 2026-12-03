// หน้าแสดงคำเชิญและจัดการการตอบรับเข้า workspace.
import { cookies } from "next/headers";
import AcceptInvitationClient from "@/components/AcceptInvitationClient";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedSession } from "@/lib/workspace-session";

export const dynamic = "force-dynamic";

// โหลดข้อมูลคำเชิญเพื่อให้ผู้ใช้ตรวจสอบและตอบรับเข้าร่วม workspace
export default async function AcceptInvitationPage({
  searchParams,
}: {
  searchParams?: { token?: string };
}) {
  // อ่าน token คำเชิญและเตรียมข้อมูลที่ต้องใช้ก่อนตอบรับ.
  const token = typeof searchParams?.token === "string" ? searchParams.token.trim() : "";
  const session = await getAuthenticatedSession({ cookies: cookies() });
  let userEmail: string | null = null;
  const isGoogleSignedIn = session?.kind === "user";

  if (session?.kind === "user") {
    const account = await prisma.userAccount.findUnique({
      where: { id: session.userId },
      select: { email: true },
    });
    userEmail = account?.email ?? null;
  }

  return (
    <main className="min-h-screen bg-gray-50 p-6">
      <AcceptInvitationClient
        token={token}
        isGoogleSignedIn={isGoogleSignedIn}
        userEmail={userEmail}
      />
    </main>
  );
}
