"use client";
// React component GroupSubjectRequirements; the component comment describes its UI and user interactions.
import { workspaceFetch } from "@/lib/workspace-fetch";

import { useEffect, useState } from "react";
import { isSubjectEligible } from "@/lib/group-subject-requirements";

type Subject = { id: number; name: string; code: string; periodsPerWeek: number; eligibleYears: { year: number }[] };
type Requirement = { subjectId: number; periodsPerWeek: number };

// แสดงและแก้จำนวนคาบที่แต่ละวิชาต้องเรียนในกลุ่ม
export default function GroupSubjectRequirements({ groupId, groupName }: { groupId: number; groupName: string }) {
  const [subjects, setSubjects] = useState<Subject[] | null>(null);
  const [year, setYear] = useState<number>();
  const [values, setValues] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const endpoint = `/api/classgroups/${groupId}/requirements`;

  useEffect(() => {
    const controller = new AbortController();
    workspaceFetch(endpoint, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("อ่านรายวิชาไม่ได้");
        return response.json() as Promise<{ subjects: Subject[]; year: number; requirements: Requirement[] }>;
      })
      .then(data => {
        if (controller.signal.aborted) return;
        setSubjects(data.subjects);
        setYear(data.year);
        setValues(Object.fromEntries(data.requirements.map(row => [row.subjectId, String(row.periodsPerWeek)])));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("อ่านรายวิชาของกลุ่มไม่ได้ กรุณาเปิดใหม่");
      });
    return () => controller.abort();
  }, [endpoint]);

  // ตรวจข้อมูลฟอร์มแล้วบันทึกรายการผ่าน API จากนั้นปรับข้อมูลที่แสดง.
  async function save() {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const response = await workspaceFetch(endpoint, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requirements: Object.entries(values).map(([id, count]) => ({
          subjectId: Number(id), periodsPerWeek: Number(count),
        })) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMessage(data.configured ? "บันทึกรายวิชาเฉพาะกลุ่มแล้ว" : "กลับไปใช้รายวิชาแบบเดิมแล้ว");
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : "บันทึกรายวิชาไม่ได้");
    } finally {
      setBusy(false);
    }
  }

  const visible = subjects?.filter(subject => isSubjectEligible(subject, year) || Object.hasOwn(values, subject.id));
  const invalidYear = visible?.some(subject => Object.hasOwn(values, subject.id) && !isSubjectEligible(subject, year));
  const total = Object.keys(values).length;
  const valid = Object.values(values).every(value => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 2147483647);

  return (
    <section className="mb-6 space-y-3 rounded-xl border bg-white p-5">
      <h2 className="font-medium">รายวิชาที่ต้องเรียน · {groupName}</h2>
      <p className="text-sm text-gray-600">เลือกวิชาและจำนวนคาบต่อสัปดาห์ หากบันทึกโดยไม่เลือกวิชา ระบบจะใช้จำนวนคาบมาตรฐานของวิชาที่เปิดให้ชั้นปีนี้</p>
      {!subjects && !error && <p role="status">กำลังโหลด…</p>}
      {visible?.length === 0 && <p className="text-sm text-gray-600">ไม่มีรายวิชาที่เปิดให้ชั้นปีนี้</p>}
      {visible?.map(subject => (
        <div key={subject.id} className="flex flex-wrap items-center gap-3 border-t py-2 text-sm">
          <label className="flex flex-1 items-center gap-2">
            <input type="checkbox" disabled={busy} checked={Object.hasOwn(values, subject.id)} onChange={event => {
              setMessage("");
              if (event.target.checked) setValues({ ...values, [subject.id]: String(subject.periodsPerWeek) });
              else {
                const next = { ...values };
                delete next[subject.id];
                setValues(next);
              }
            }} />
            {subject.code} · {subject.name}
            {!isSubjectEligible(subject, year) && <span className="text-red-700">ไม่เปิดให้ชั้นปีนี้</span>}
          </label>
          {Object.hasOwn(values, subject.id) && (
            <input aria-label={`คาบต่อสัปดาห์ ${subject.code}`} type="number" min={1} step={1} disabled={busy}
              className="w-24 rounded border px-2 py-1" value={values[subject.id]} onChange={event => {
                setMessage("");
                setValues({ ...values, [subject.id]: event.target.value });
              }} />
          )}
        </div>
      ))}
      {subjects && <button type="button" className="rounded bg-indigo-600 px-4 py-2 text-sm text-white disabled:opacity-40"
        disabled={busy || !valid || invalidYear || total > 500} onClick={save}>
        {busy ? "กำลังบันทึก…" : total ? "บันทึกรายวิชาของกลุ่ม" : "ใช้จำนวนคาบมาตรฐาน"}
      </button>}
      {message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}
