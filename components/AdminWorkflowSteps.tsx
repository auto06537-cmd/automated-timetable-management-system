"use client";
// React component AdminWorkflowSteps; the component comment describes its UI and user interactions.

import Link from "next/link";

const WORKFLOW_STEPS = [
  { step: 1, key: "import", label: "นำเข้า Excel", href: "/import" },
  { step: 2, key: "locked-slots", label: "ล็อกคาบ (ถ้าต้องการ)", href: "/locked-slots" },
  { step: 3, key: "schedules", label: "จัดตารางเรียน", href: "/schedules" },
  { step: 4, key: "edit-schedule", label: "ตรวจและย้ายคาบ", href: "/edit-schedule" },
  { step: 5, key: "publications", label: "เผยแพร่ตาราง", href: "/publications" },
] as const;

export type WorkflowStepKey = (typeof WORKFLOW_STEPS)[number]["key"];

// แสดงลำดับขั้นตอนการตั้งค่าระบบสำหรับผู้ดูแล
export default function AdminWorkflowSteps({ current }: { current: WorkflowStepKey }) {
  // จัดลำดับขั้นตอนที่ผู้ดูแลใช้เตรียมและเผยแพร่ตาราง.
  const currentIndex = WORKFLOW_STEPS.findIndex(item => item.key === current);

  return (
    <nav aria-label="ขั้นตอนหลักการจัดตาราง" className="print:hidden mb-5 overflow-x-auto">
      <ol className="flex min-w-max items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-2 shadow-xs">
        {WORKFLOW_STEPS.map((item, index) => {
          const isCurrent = item.key === current;
          const isCompleted = index < currentIndex;
          return (
            <li key={item.key} className="flex items-center gap-1.5">
              {index > 0 && <span aria-hidden="true" className="text-slate-300">→</span>}
              <Link
                href={item.href}
                aria-current={isCurrent ? "step" : undefined}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm ${
                  isCurrent
                    ? "bg-indigo-600 text-white shadow-xs"
                    : isCompleted
                      ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <span
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-xs font-semibold ${
                    isCurrent
                      ? "bg-white/20 text-white"
                      : isCompleted
                        ? "bg-emerald-200 text-emerald-900"
                        : "bg-slate-200 text-slate-700"
                  }`}
                >
                  {item.step}
                </span>
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
