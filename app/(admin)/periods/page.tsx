"use client";
// หน้าจัดการ periods; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { suggestNextPeriod, validatePeriodWindow } from "@/lib/period-time";
import { workspaceFetch } from "@/lib/workspace-fetch";
import { useEffect, useState, type FormEvent } from "react";

interface Period {
  id: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  isLunch: boolean;
  _count?: { schedules: number; lockedSlots: number; teacherBusy: number };
}
type PeriodForm = { periodNo: number; startTime: string; endTime: string; isLunch: boolean };

// แสดงและจัดการช่วงเวลาเรียนของ workspace
export default function PeriodsPage() {
  const [periods, setPeriods] = useState<Period[]>([]);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<PeriodForm>({ periodNo: 1, startTime: "08:00", endTime: "09:00", isLunch: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // โหลดข้อมูลจาก API แล้วอัปเดต state ของหน้าจอตามผลตอบกลับ.
  const load = async (autoSuggest = false) => {
    try {
      const response = await workspaceFetch("/api/periods");
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data)) {
        throw new Error(data && typeof data.error === "string" ? data.error : "โหลดข้อมูลคาบเรียนไม่สำเร็จ");
      }
      setPeriods(data);
      if (autoSuggest) {
        setForm(suggestNextPeriod(data));
      }
    } catch (error) {
      setPeriods([]);
      setMessage({ ok: false, text: error instanceof Error ? error.message : "โหลดข้อมูลคาบเรียนไม่สำเร็จ" });
    }
  };

  useEffect(() => { void load(true); }, []);

  const editingPeriod = editId !== null ? periods.find(p => p.id === editId) ?? null : null;
  const editingDraftCount = editingPeriod?._count?.schedules ?? 0;

  // ตรวจและส่งค่าฟอร์มไปสร้างหรือแก้ไขข้อมูลผ่าน API.
  const submitForm = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setMessage(null);

    const check = validatePeriodWindow(form, periods, editId ?? undefined);
    if (!check.ok) {
      setMessage({ ok: false, text: check.error });
      return;
    }

    setBusy(true);
    try {
      const isEdit = editId !== null;
      const response = await workspaceFetch(isEdit ? `/api/periods/${editId}` : "/api/periods", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodNo: check.periodNo,
          startTime: check.startTime,
          endTime: check.endTime,
          isLunch: form.isLunch,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === "string" ? result.error : isEdit ? "แก้ไขคาบเรียนไม่สำเร็จ" : "เพิ่มคาบเรียนไม่สำเร็จ");
      }
      setEditId(null);
      await load(true);
      const affected = typeof result.affectedDraftSchedules === "number" ? result.affectedDraftSchedules : 0;
      setMessage({
        ok: true,
        text: isEdit
          ? affected > 0
            ? `แก้ไขคาบที่ ${check.periodNo} สำเร็จ (อัปเดตเวลาในตารางร่าง ${affected} คาบ ส่วนฉบับที่เผยแพร่แล้วคงเวลาเดิม)`
            : `แก้ไขคาบที่ ${check.periodNo} สำเร็จ`
          : `เพิ่มคาบที่ ${check.periodNo} (${check.startTime}–${check.endTime}) สำเร็จ — พร้อมเพิ่มคาบถัดไปต่อได้ทันที`,
      });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "บันทึกคาบเรียนไม่สำเร็จ" });
    } finally {
      setBusy(false);
    }
  };

  // นำค่ารายการที่เลือกมาเติมในฟอร์มแก้ไข.
  const startEdit = (period: Period) => {
    setEditId(period.id);
    setForm({
      periodNo: period.periodNo,
      startTime: period.startTime,
      endTime: period.endTime,
      isLunch: period.isLunch,
    });
    setMessage(null);
  };

  // ยกเลิกโหมดแก้ไขและคืนฟอร์มสู่สถานะเริ่มต้น.
  const cancelEdit = () => {
    setEditId(null);
    setForm(suggestNextPeriod(periods));
    setMessage(null);
  };

  // ลบรายการที่เลือกและปรับรายการบนหน้าจอหลังสำเร็จ.
  const remove = async (period: Period) => {
    if (!window.confirm(`ยืนยันลบคาบที่ ${period.periodNo} หรือไม่?`)) return;
    setMessage(null);
    try {
      const response = await workspaceFetch(`/api/periods/${period.id}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "ลบคาบเรียนไม่สำเร็จ");
      if (editId === period.id) setEditId(null);
      await load(true);
      setMessage({ ok: true, text: `ลบคาบที่ ${period.periodNo} สำเร็จ` });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "ลบคาบเรียนไม่สำเร็จ" });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">คาบเวลา</h1>
        <p className="mt-1 text-sm text-slate-600">
          เพิ่มคาบต่อเนื่องและแก้ไขเวลาเริ่ม–สิ้นสุดได้จากหน้าเดียวกัน ระบบตรวจไม่ให้เวลาสลับหรือทับซ้อนกันอัตโนมัติ
        </p>
      </div>

      {message && (
        <div
          role={message.ok ? "status" : "alert"}
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            message.ok
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {message.text}
        </div>
      )}

      {/* ฟอร์มเพิ่ม / แก้ไขคาบต่อเนื่อง */}
      <form onSubmit={submitForm} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">
            {editId !== null ? `แก้ไขคาบที่ ${editingPeriod?.periodNo ?? form.periodNo}` : "เพิ่มคาบเรียนใหม่"}
          </h2>
          {editId !== null && (
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิกการแก้ไข (กลับไปเพิ่มคาบใหม่)
            </button>
          )}
        </div>

        {editId !== null && editingDraftCount > 0 && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
            <p className="font-semibold">
              คาบนี้มีตารางร่างใช้อยู่ {editingDraftCount} คาบ
            </p>
            <p className="mt-0.5 text-amber-900">
              การแก้เวลาจะกระทบเวลาแสดงผลในตารางร่างดังกล่าว ส่วนเวลาที่บันทึกไว้ในฉบับที่เผยแพร่แล้วจะยังคงเดิม
            </p>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm font-medium text-slate-700">
            หมายเลขคาบ
            <input
              type="number"
              min="1"
              max="50"
              required
              disabled={busy}
              value={form.periodNo}
              onChange={(e) => setForm({ ...form, periodNo: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            เวลาเริ่ม
            <input
              type="time"
              required
              disabled={busy}
              value={form.startTime}
              onChange={(e) => setForm({ ...form, startTime: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>
          <label className="text-sm font-medium text-slate-700">
            เวลาสิ้นสุด
            <input
              type="time"
              required
              disabled={busy}
              value={form.endTime}
              onChange={(e) => setForm({ ...form, endTime: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </label>
          <label className="flex items-center gap-2 pt-6 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              disabled={busy}
              checked={form.isLunch}
              onChange={(e) => setForm({ ...form, isLunch: e.target.checked })}
            />
            พักกลางวัน
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
          >
            {busy ? "กำลังบันทึก…" : editId !== null ? "บันทึกการแก้ไขเวลา" : "+ เพิ่มคาบ"}
          </button>
          {editId !== null && (
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              ยกเลิก
            </button>
          )}
        </div>
      </form>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs">
        <table className="w-full min-w-[36rem] text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
              <th className="px-5 py-3 text-center">คาบที่</th>
              <th className="px-5 py-3 text-center">เวลาเริ่ม</th>
              <th className="px-5 py-3 text-center">เวลาสิ้นสุด</th>
              <th className="px-5 py-3 text-center">ประเภท</th>
              <th className="px-5 py-3 text-center">การใช้งานในตารางร่าง</th>
              <th className="px-5 py-3 text-center">จัดการ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {periods.length === 0 && (
              <tr>
                <td colSpan={6} className="py-10 text-center text-slate-500">
                  ยังไม่มีคาบเวลา กรอกฟอร์มด้านบนแล้วกด “+ เพิ่มคาบ” เพื่อเริ่มต้น
                </td>
              </tr>
            )}
            {periods.map((p) => {
              const draftCount = p._count?.schedules ?? 0;
              return (
                <tr key={p.id} className={p.isLunch ? "bg-amber-50/70" : "hover:bg-slate-50/70"}>
                  <td className="px-5 py-3 text-center font-semibold text-slate-900">
                    {p.isLunch ? `พัก (${p.periodNo})` : `คาบ ${p.periodNo}`}
                  </td>
                  <td className="px-5 py-3 text-center text-slate-700">{p.startTime}</td>
                  <td className="px-5 py-3 text-center text-slate-700">{p.endTime}</td>
                  <td className="px-5 py-3 text-center">
                    {p.isLunch ? (
                      <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">พักกลางวัน</span>
                    ) : (
                      <span className="inline-block rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-800">คาบเรียน</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-center text-xs text-slate-600">
                    {draftCount > 0 ? `ใช้ในตารางร่าง ${draftCount} คาบ` : "ยังไม่มีคาบเรียน"}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 text-center">
                    <button
                      type="button"
                      onClick={() => startEdit(p)}
                      className="mr-3 text-xs font-semibold text-indigo-700 hover:underline"
                    >
                      แก้เวลา
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(p)}
                      className="text-xs font-medium text-rose-700 hover:underline"
                    >
                      ลบ
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-slate-500">
        หมายเหตุ: คาบที่มีตารางเรียนหรือข้อมูลอื่นอ้างอิงอยู่จะลบไม่ได้ แต่สามารถแก้ไขเวลาได้โดยไม่กระทบฉบับที่เผยแพร่แล้ว
      </p>
    </div>
  );
}
