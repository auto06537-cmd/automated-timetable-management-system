// หน้าจัดการ published-timetable; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import PublishedTimetableClient from "@/components/PublishedTimetableClient";
import { getAuthenticatedSession } from "@/lib/workspace-session";

// โหลดตารางเรียนฉบับเผยแพร่เพื่อแสดงแก่ผู้ใช้
export default async function PublishedTimetablePage() {
  // โหลดตารางฉบับเผยแพร่ที่ผู้ใช้เลือกดู.
  const session = await getAuthenticatedSession({ cookies: cookies() });
  if (!session) redirect("/login");
  if (!session.active) redirect("/workspaces");
  const teacherOnly = session.kind === "user" && session.role === "TEACHER";
  return (
    <PublishedTimetableClient
      key={session.active.id}
      teacherOnly={teacherOnly}
      workspaceName={session.active.name}
    />
  );
}
