// Layout ของหน้าจัดการ; จัดวางส่วนประกอบร่วมและตรวจสิทธิ์ก่อนแสดงหน้า.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import { getAuthenticatedSession } from "@/lib/workspace-session";
import { prisma } from "@/lib/prisma";

// วางโครงหน้าส่วนผู้ดูแลและแสดงแถบนำทางร่วมกัน
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // ยืนยันสิทธิ์ผู้ใช้ก่อนแสดงส่วนจัดการระบบ.
  const session = await getAuthenticatedSession({ cookies: cookies() });
  if (!session) redirect("/login");

  const activeId = session.active?.id ?? "";
  const activeName = session.active?.name ?? "ยังไม่ได้เลือกชุดงาน";

  const activeRole = session.kind === "admin" ? "LEGACY_ADMIN" : session.role;
  const activeTerm = activeId ? await prisma.academicTerm.findFirst({
    where: { workspaceId: activeId, isActive: true },
    select: { id: true },
  }) : null;

  return (
    <div className="flex min-h-screen flex-col md:flex-row print:block print:min-h-0" data-timetable-workspace={activeId} data-timetable-term={activeTerm?.id ?? "legacy"}>
      <Sidebar workspaceName={activeName} role={activeRole} activeTermId={activeTerm?.id ?? null} />
      <main className="min-w-0 flex-1 overflow-auto p-4 sm:p-8 print:overflow-visible print:p-0">{children}</main>
    </div>
  );
}
