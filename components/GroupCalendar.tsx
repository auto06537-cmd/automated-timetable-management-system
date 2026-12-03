"use client";
// React component GroupCalendar; the component comment describes its UI and user interactions.
import { useState } from "react";
import { workspaceFetch } from "@/lib/workspace-fetch";
import { datesFromPolicy, isWeeklyClosed, type CalendarPolicy, type InternshipMode } from "@/lib/school-calendar";

const days = ["จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์"];

// แสดงปฏิทินและหมายเหตุของกลุ่มเรียนตามข้อมูลที่ได้รับ
export default function GroupCalendar({ group, onSaved }: {
  group: CalendarPolicy & { id: number; name: string };
  onSaved: (policy: CalendarPolicy) => void;
}) {
  const [closed, setClosed] = useState([1, 2, 3, 4, 5].filter(day => isWeeklyClosed(group, day)));
  const [exceptionDates, setExceptionDates] = useState(datesFromPolicy(group).join("\n"));
  const [mode, setMode] = useState<InternshipMode | "">(group.internshipMode === "BLOCK" || group.internshipMode === "EXCLUDE" ? group.internshipMode : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);

  // ตรวจข้อมูลฟอร์มแล้วบันทึกรายการผ่าน API จากนั้นปรับข้อมูลที่แสดง.
  async function save() {
    setBusy(true);
    setError(false);
    setMessage("");
    try {
      const response = await workspaceFetch(`/api/classgroups/${group.id}/calendar`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          closedDays: closed, internshipMode: mode || null,
          holidayDates: exceptionDates.split(/[\n,]+/).map(date => date.trim()).filter(Boolean),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      onSaved(data);
      setMessage("บันทึกปฏิทินกลุ่มแล้ว");
    } catch (failure) {
      setError(true);
      setMessage(failure instanceof Error && failure.message ? failure.message : "บันทึกปฏิทินกลุ่มไม่ได้");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 space-y-4 rounded border bg-white p-5 text-sm">
      <h2 className="font-medium">ปฏิทินกลุ่ม · {group.name}</h2>
      <fieldset disabled={busy} className="space-y-2">
        <legend>วันหยุดประจำสัปดาห์</legend>
        <div className="flex flex-wrap gap-3">
          {days.map((day, i) => (
            <label key={day} className="flex items-center gap-1">
              <input type="checkbox" checked={closed.includes(i + 1)} onChange={event => {
                const selected = i + 1;
                setClosed(current => event.target.checked ? [...current, selected] : current.filter(item => item !== selected));
              }} />
              {day}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">วันหยุดตามวันที่จริง
        <textarea value={exceptionDates} onChange={event => setExceptionDates(event.target.value)}
          placeholder="2026-12-07" disabled={busy} maxLength={1800} rows={3} className="mt-1 block w-full rounded border p-2" />
        <span className="text-xs text-gray-600">ใช้ ค.ศ. รูปแบบ YYYY-MM-DD หนึ่งวันต่อบรรทัด มีผลเมื่อเลือกสัปดาห์ในหน้าตารางหรือหน้าพิมพ์</span>
      </label>
      <label className="block">การฝึกงานเต็มภาค
        <select value={mode} disabled={busy} onChange={event => setMode(event.target.value as InternshipMode | "")}
          className="mt-1 block rounded border px-2 py-1">
          <option value="">จัดตารางเรียนตามปกติ</option>
          <option value="BLOCK">แสดงบล็อกฝึกงานเต็มภาค</option>
          <option value="EXCLUDE">ไม่นำกลุ่มนี้มาจัดตาราง</option>
        </select>
      </label>
      <p className="text-xs text-gray-600">การบันทึกกฎจะไม่ลบตารางเดิม ตรวจตารางก่อนเผยแพร่หรือจัดใหม่</p>
      <button type="button" onClick={save} disabled={busy}
        className="rounded bg-indigo-600 px-4 py-2 text-white disabled:opacity-50">บันทึกปฏิทินกลุ่ม</button>
      {message && <p role={error ? "alert" : "status"} className={error ? "text-red-700" : "text-emerald-700"}>{message}</p>}
    </section>
  );
}
