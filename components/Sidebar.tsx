"use client";
// React component Sidebar; the component comment describes its UI and user interactions.

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { workspaceFetch } from "@/lib/workspace-fetch";

type SidebarRole = "LEGACY_ADMIN" | "OWNER" | "EDITOR" | "VIEWER" | "TEACHER" | null;
type NavItem = { href: string; icon: string; label: string };
type NavGroup = { title: string; items: NavItem[] };
type TermOption = { id: number; academicYear: number; termNo: number; label: string; isActive: boolean };

const ROLE_META: Record<Exclude<SidebarRole, null>, { label: string; badgeClass: string }> = {
  LEGACY_ADMIN: { label: "ผู้ดูแลระบบ", badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  OWNER: { label: "เจ้าของชุดงาน", badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  EDITOR: { label: "ผู้ช่วยจัดตาราง", badgeClass: "bg-sky-100 text-sky-800 border-sky-200" },
  VIEWER: { label: "ผู้ตรวจดูตาราง", badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  TEACHER: { label: "ครูผู้สอน", badgeClass: "bg-amber-100 text-amber-900 border-amber-200" },
};

// แสดงเมนูหลักและรายการนำทางตามสิทธิ์กับ workspace ปัจจุบัน
export default function Sidebar({ workspaceName, role, activeTermId }: { workspaceName: string; role: SidebarRole; activeTermId: number | null }) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const [terms, setTerms] = useState<TermOption[]>([]);
  const [switchingTerm, setSwitchingTerm] = useState(false);

  const isManager = role === "LEGACY_ADMIN" || role === "OWNER" || role === "EDITOR";

  useEffect(() => {
    if (!isManager) return;
    let active = true;
    workspaceFetch("/api/terms")
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (!active || !data || !Array.isArray(data.terms)) return;
        setTerms(data.terms);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [isManager, pathname]);

  // จัดการ switchActiveTerm ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function switchActiveTerm(termId: number | null) {
    if (switchingTerm) return;
    setSwitchingTerm(true);
    try {
      const res = await workspaceFetch("/api/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "activate", termId }),
      });
      if (res.ok) {
        window.location.reload();
        return;
      }
    } finally {
      setSwitchingTerm(false);
    }
  }
  const publishedLink: NavItem = {
    href: "/published-timetable",
    icon: "📅",
    label: role === "TEACHER" ? "ตารางสอนของฉัน" : "ตารางฉบับเผยแพร่",
  };

  const groups: NavGroup[] = isManager
    ? [
        {
          title: "ขั้นตอนหลัก",
          items: [
            { href: "/", icon: "🏠", label: "ภาพรวม" },
            { href: "/import", icon: "📥", label: "1. นำเข้าข้อมูล Excel" },
            { href: "/locked-slots", icon: "🔒", label: "2. ล็อกคาบ (ถ้าต้องการ)" },
            { href: "/schedules", icon: "⚡", label: "3. จัดตารางเรียน" },
            { href: "/edit-schedule", icon: "✏️", label: "4. ตรวจและย้ายคาบ" },
            { href: "/publications", icon: "🚀", label: "5. เผยแพร่ตาราง" },
            publishedLink,
          ],
        },
        {
          title: "ตรวจสอบและรายงาน",
          items: [
            { href: "/year-overview", icon: "📊", label: "ภาพรวมรายชั้นปี" },
            { href: "/teacher-schedule", icon: "📋", label: "ตารางสอนครู" },
            { href: "/room-usage", icon: "🏢", label: "การใช้ห้องเรียน" },
            { href: "/print", icon: "🖨️", label: "พิมพ์ตารางร่าง" },
          ],
        },
        {
          title: "ข้อมูลพื้นฐาน",
          items: [
            { href: "/subjects", icon: "📚", label: "รายวิชา" },
            { href: "/teachers", icon: "🧑‍🏫", label: "ครูผู้สอน" },
            { href: "/classgroups", icon: "👥", label: "ห้องนักเรียน" },
            { href: "/rooms", icon: "🚪", label: "ห้องเรียน" },
            { href: "/periods", icon: "⏰", label: "คาบเวลา" },
          ],
        },
      ]
    : role === "VIEWER" || role === "TEACHER"
      ? [{ title: "เมนูของคุณ", items: [publishedLink] }]
      : [];

  const roleMeta = role ? ROLE_META[role] : null;

  // จัดการ logout ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function logout() {
    setLoggingOut(true);
    setLogoutError(false);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Logout failed");
      window.location.replace("/login");
    } catch {
      setLogoutError(true);
      setLoggingOut(false);
    }
  }

  return (
    <aside className="print:hidden flex w-full flex-col border-b border-slate-200 bg-white md:min-h-screen md:w-64 md:shrink-0 md:border-b-0 md:border-r">
      {/* แถบหัวด้านบน */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3.5 md:px-5 md:py-4">
        <Link href={isManager ? "/" : "/published-timetable"} className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-base text-white">
            🗓️
          </span>
          <div className="min-w-0">
            <span className="block truncate text-sm font-semibold text-slate-900">ระบบจัดตารางเรียน</span>
            {roleMeta && (
              <span className={`mt-0.5 inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${roleMeta.badgeClass}`}>
                {roleMeta.label}
              </span>
            )}
          </div>
        </Link>

        {/* ปุ่มเปิดเมนูบนมือถือ (สำหรับผู้ดูแลที่มีหลายเมนู) หรือปุ่มออกจากระบบแบบกระชับสำหรับครู/Viewer */}
        <div className="flex items-center gap-2 md:hidden">
          {isManager ? (
            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls="sidebar-nav-panel"
              onClick={() => setMobileOpen(prev => !prev)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {mobileOpen ? "ปิดเมนู" : "เมนู"}
            </button>
          ) : (
            <button
              type="button"
              onClick={logout}
              disabled={loggingOut}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {loggingOut ? "กำลังออก…" : "ออกจากระบบ"}
            </button>
          )}
        </div>
      </div>

      {/* แจ้งเตือนออกจากระบบไม่สำเร็จบนมือถือ (ใกล้ปุ่มออกจากระบบในแถบหัวสำหรับครูและ Viewer) */}
      {!isManager && logoutError && (
        <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 md:hidden">
          <p role="alert" className="text-xs font-medium text-rose-800">
            ออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง
          </p>
        </div>
      )}

      {/* ชุดงานที่กำลังเปิด */}
      <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-2.5 md:px-5 md:py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-slate-500">ชุดงานที่กำลังเปิด</p>
            <p className="truncate text-sm font-semibold text-slate-900" title={workspaceName}>
              {workspaceName}
            </p>
          </div>
          <Link
            href="/workspaces"
            className="shrink-0 rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
          >
            เปลี่ยนชุดงาน
          </Link>
        </div>
        {isManager && terms.length > 0 && (
          <div className="mt-2.5 border-t border-slate-200/80 pt-2">
            <label className="block text-[11px] font-medium text-slate-500">
              ภาคเรียนที่กำลังจัดตาราง
              <select
                aria-label="ภาคเรียนที่กำลังจัดตาราง"
                disabled={switchingTerm}
                value={activeTermId ?? ""}
                onChange={e => {
                  void switchActiveTerm(e.target.value ? Number(e.target.value) : null);
                }}
                className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-indigo-400 focus:outline-none"
              >
                <option value="">ตารางเดิม</option>
                {terms.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>

      {/* เมนูนำทาง */}
      <div
        id="sidebar-nav-panel"
        className={`${isManager ? (mobileOpen ? "block" : "hidden md:flex") : "flex"} flex-1 flex-col`}
      >
        <nav aria-label="เมนูหลัก" className="flex-1 space-y-4 overflow-y-auto px-3 py-3 md:py-4">
          {groups.map(group => (
            <div key={group.title} className="space-y-1">
              <p className="px-3 text-[11px] font-semibold tracking-wide text-slate-400">
                {group.title}
              </p>
              <div className={isManager ? "space-y-0.5" : "flex flex-wrap gap-1.5 md:block md:space-y-0.5"}>
                {group.items.map(item => {
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      aria-current={active ? "page" : undefined}
                      href={item.href}
                      onClick={() => setMobileOpen(false)}
                      className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                        active
                          ? "bg-indigo-50 font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200/70"
                          : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      <span aria-hidden="true" className="shrink-0 text-base leading-none">{item.icon}</span>
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className={`${isManager ? "block" : "hidden md:block"} border-t border-slate-100 px-4 py-3.5`}>
          <button
            type="button"
            onClick={logout}
            disabled={loggingOut}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-center text-sm font-medium text-slate-700 hover:bg-slate-50 hover:text-rose-700 disabled:opacity-60"
          >
            {loggingOut ? "กำลังออกจากระบบ…" : "ออกจากระบบ"}
          </button>
          {logoutError && (
            <p role="alert" className="mt-2 text-xs text-rose-700">
              ออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
