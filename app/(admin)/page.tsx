"use client";
// แดชบอร์ดผู้ดูแลระบบ; page function ด้านล่างอธิบายข้อมูลสรุปที่แสดง.
import { workspaceFetch } from "@/lib/workspace-fetch";
import { useEffect, useState } from "react";
import Link from "next/link";

interface Stats {
  subjects: number;
  rooms: number;
  classGroups: number;
  periods: number;
}

// โหลดข้อมูลสรุปเพื่อแสดงหน้าแดชบอร์ดของระบบ
export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    // อ่าน response และคืนเฉพาะค่าเมื่อข้อมูลเป็น array ตามที่หน้าจอคาดไว้.
    const readArray = async (path: string) => {
      const response = await workspaceFetch(path, { signal: controller.signal });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data)) {
        throw new Error(data && typeof data.error === "string" ? data.error : "โหลดข้อมูลภาพรวมไม่ได้");
      }
      return data;
    };
    Promise.all([
      readArray("/api/subjects"),
      readArray("/api/rooms"),
      readArray("/api/classgroups"),
      readArray("/api/periods"),
    ])
      .then(([subjects, rooms, classGroups, periods]) => {
        if (controller.signal.aborted) return;
        setStats({
          subjects: subjects.length,
          rooms: rooms.length,
          classGroups: classGroups.length,
          periods: periods.filter((p: { isLunch: boolean }) => !p.isLunch).length,
        });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setStats(null);
          setError(cause instanceof Error && cause.message ? cause.message : "โหลดข้อมูลภาพรวมไม่ได้ กรุณาลองใหม่อีกครั้ง");
        }
      });
    return () => controller.abort();
  }, [attempt]);

  const cards = [
    { label: "รายวิชา", value: stats?.subjects ?? "—", icon: "📚", href: "/subjects", color: "bg-indigo-50 text-indigo-700" },
    { label: "ห้องเรียน", value: stats?.rooms ?? "—", icon: "🚪", href: "/rooms", color: "bg-emerald-50 text-emerald-700" },
    { label: "ห้องนักเรียน", value: stats?.classGroups ?? "—", icon: "👥", href: "/classgroups", color: "bg-amber-50 text-amber-800" },
    { label: "คาบเรียน/วัน", value: stats?.periods ?? "—", icon: "⏰", href: "/periods", color: "bg-rose-50 text-rose-700" },
  ];

  const mainSteps = [
    {
      step: "1",
      title: "นำเข้าข้อมูล Excel",
      desc: "อัปโหลดรายวิชา ห้องนักเรียน ครู และห้องเรียน พร้อมตรวจแถวผิดพลาดก่อนบันทึก",
      href: "/import",
      cta: "ไปที่หน้านำเข้า",
    },
    {
      step: "2",
      title: "จัดตารางเรียนอัตโนมัติ",
      desc: "สั่งจัดตารางรายห้องหรือทุกห้องพร้อมกัน และจับคู่วิชาสามัญอัตโนมัติ",
      href: "/schedules",
      cta: "ไปที่หน้าจัดตาราง",
    },
    {
      step: "3",
      title: "ตรวจและย้ายคาบ",
      desc: "ลากหรือกดปุ่มย้ายคาบ ดูผลกระทบและคาบชนก่อนกดยืนยัน",
      href: "/edit-schedule",
      cta: "ไปที่หน้าย้ายคาบ",
    },
    {
      step: "4",
      title: "เผยแพร่ตาราง",
      desc: "บันทึกร่าง เปรียบเทียบกับฉบับเดิม และเผยแพร่ให้ครูและผู้ตรวจดูใช้งาน",
      href: "/publications",
      cta: "ไปที่หน้าเผยแพร่",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">ภาพรวมชุดงาน</h1>
          <p className="mt-1 text-sm text-slate-600">
            ตรวจสอบความพร้อมของข้อมูลพื้นฐานและทำตาม 4 ขั้นตอนหลักเพื่อเผยแพร่ตารางเรียน
          </p>
        </div>
        <Link
          href="/import"
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700"
        >
          เริ่มนำเข้าข้อมูล Excel →
        </Link>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setAttempt(value => value + 1)}
            className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
          >
            ลองใหม่
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {cards.map((c) => (
          <Link
            href={c.href}
            key={c.label}
            className="group rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition-all hover:border-indigo-300 hover:shadow-sm"
          >
            <div className={`mb-3 inline-flex h-10 w-10 items-center justify-center rounded-lg ${c.color} text-xl`}>
              {c.icon}
            </div>
            <div className="text-2xl font-bold text-slate-900">{c.value}</div>
            <div className="mt-0.5 text-sm font-medium text-slate-600 group-hover:text-indigo-700">{c.label}</div>
          </Link>
        ))}
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">ขั้นตอนหลักสำหรับผู้ดูแลตาราง</h2>
        <p className="mt-1 text-sm text-slate-600">กดเลือกขั้นตอนที่ต้องการเพื่อเริ่มดำเนินการต่อได้ทันที</p>
        <ol className="mt-4 grid gap-3 sm:grid-cols-2">
          {mainSteps.map((item) => (
            <li key={item.step} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/50 p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">
                  {item.step}
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">{item.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{item.desc}</p>
                </div>
              </div>
              <div className="mt-3 pl-10">
                <Link href={item.href} className="text-xs font-semibold text-indigo-700 hover:underline">
                  {item.cta} →
                </Link>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
