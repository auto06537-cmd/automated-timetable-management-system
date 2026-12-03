// หน้าจัดการ publications; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import PublicationManager from "@/components/PublicationManager";
import { getAuthenticatedSession } from "@/lib/workspace-session";

// โหลดรายการเผยแพร่และประวัติเวอร์ชันสำหรับผู้ดูแล workspace
export default async function PublicationsPage() {
  // โหลดข้อมูลฉบับร่างและสถานะเผยแพร่เพื่อเตรียมหน้าจัดการ.
  const session = await getAuthenticatedSession({ cookies: cookies() });
  if (!session) redirect("/login");
  if (!session.active) redirect("/workspaces");
  if (session.kind === "user" && session.role !== "OWNER" && session.role !== "EDITOR") {
    redirect("/published-timetable");
  }
  return <PublicationManager key={session.active.id} canPublish={session.kind === "admin" || session.role === "OWNER"} />;
}
