"use client";
// React component ScheduleMoveReview; the component comment describes its UI and user interactions.

import { useEffect, useRef, useState } from "react";
import { workspaceFetch } from "@/lib/workspace-fetch";
import type { ReplanConflict, ReplanPlan, ReplanSlotSnapshot } from "@/lib/replan";

export const scheduleDays = ["", "จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์"];
export type MoveSlot = { dayOfWeek: number; periodId: number; roomId: number };

type Preview = {
  status: "READY" | "CONFLICT" | "BLOCKED";
  stateHash: string;
  source: { current: ReplanSlotSnapshot };
  conflicts: ReplanConflict[];
  directPlan: ReplanPlan | null;
  alternatives: ReplanPlan[];
};

type Props = {
  scheduleId: number;
  subject: string;
  groups: string[];
  teacher?: string;
  from: MoveSlot;
  initialTarget: MoveSlot;
  periods: { id: number; periodNo: number; startTime: string; endTime: string }[];
  rooms: { id: number; name: string }[];
  onCancel: () => void;
  onSaved: (draftNumber?: number) => void;
  onRefresh: () => void;
  onTargetChange?: (target: MoveSlot) => void;
};

class ReplanRequestError extends Error {
  // เก็บ HTTP status และ conflict ที่ API ส่งกลับเพื่อให้หน้าตรวจแผนแสดงสาเหตุได้.
  constructor(message: string, readonly status: number, readonly conflicts: ReplanConflict[] = []) { super(message); }
}

// จัดการ post ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
async function post<T>(action: "preview" | "confirm", payload: object, signal?: AbortSignal): Promise<T> {
  const response = await workspaceFetch("/api/schedules/replan/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ReplanRequestError(
    data.error ?? "ระบบย้ายคาบยังไม่พร้อม กรุณาลองใหม่",
    response.status,
    Array.isArray(data.conflicts) ? data.conflicts : [],
  );
  return data as T;
}

// จัดการ slotLabel ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
function slotLabel(slot: ReplanSlotSnapshot) {
  return slot.dayName + " · คาบ " + slot.periodNo + " · " + slot.startTime + "–" + slot.endTime + " · ห้อง " + slot.roomName;
}

// แสดงผลกระทบและให้ตรวจทานก่อนยืนยันการย้ายคาบเรียน
export default function ScheduleMoveReview({
  scheduleId, subject, groups, teacher, from, initialTarget, periods, rooms, onCancel, onSaved, onRefresh, onTargetChange,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const retry = useRef<{ selection: string; key: string } | null>(null);
  const [target, setTarget] = useState(initialTarget);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [planId, setPlanId] = useState("");
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [needsPreview, setNeedsPreview] = useState(false);
  const [error, setError] = useState("");
  const [conflicts, setConflicts] = useState<ReplanConflict[]>([]);
  const [revision, setRevision] = useState(0);
  const unchanged = from.dayOfWeek === target.dayOfWeek && from.periodId === target.periodId && from.roomId === target.roomId;

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (unchanged || needsPreview) return;
    const controller = new AbortController();
    setChecking(true);
    setPreview(null);
    setPlanId("");
    retry.current = null;
    void post<Preview>("preview", {
      scheduleId,
      targetDayOfWeek: target.dayOfWeek,
      targetPeriodId: target.periodId,
      targetRoomId: target.roomId,
    }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setPreview(result);
      setPlanId(result.directPlan?.planId ?? "");
    }).catch(cause => {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "ตรวจปลายทางไม่ได้ กรุณาลองใหม่");
      setChecking(false);
      setNeedsPreview(true);
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [scheduleId, target, unchanged, needsPreview, revision]);

  const plans = preview ? [...(preview.directPlan ? [preview.directPlan] : []), ...preview.alternatives] : [];
  const plan = plans.find(item => item.planId === planId);

  useEffect(() => {
    onTargetChange?.(target);
  }, [target, onTargetChange]);

  // จัดการ changeTarget ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  function changeTarget(next: MoveSlot) {
    setError("");
    setConflicts([]);
    setPreview(null);
    setPlanId("");
    setChecking(false);
    setNeedsPreview(false);
    setTarget(next);
  }

  // จัดการ reloadPreview ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  function reloadPreview() {
    setError("");
    setConflicts([]);
    setPreview(null);
    setPlanId("");
    setNeedsPreview(false);
    setRevision(value => value + 1);
  }

  // ส่งการยืนยันรายการที่ตรวจทานแล้วไปยัง API.
  async function confirm() {
    if (!preview || !plan || checking || needsPreview || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setConflicts([]);
    try {
      const selection = preview.stateHash + ":" + plan.planId;
      if (retry.current?.selection !== selection) retry.current = { selection, key: crypto.randomUUID() };
      const result = await post<{ version?: { versionNo: number } }>("confirm", {
        expectedStateHash: preview.stateHash,
        moves: plan.moves,
        idempotencyKey: retry.current.key,
      });
      onSaved(result.version?.versionNo);
    } catch (cause) {
      if (cause instanceof ReplanRequestError && (cause.status === 409 || cause.status === 422)) {
        setPreview(null);
        setPlanId("");
        setNeedsPreview(true);
        setConflicts(cause.conflicts);
        onRefresh();
      }
      setError(cause instanceof Error ? cause.message : "บันทึกการย้ายไม่ได้ กรุณาลองใหม่");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  // จัดการ describe ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  function describe(slot: MoveSlot) {
    const period = periods.find(item => item.id === slot.periodId);
    const room = rooms.find(item => item.id === slot.roomId);
    return "วัน" + scheduleDays[slot.dayOfWeek] + (period ? " · คาบ " + period.periodNo + " · " + period.startTime + "–" + period.endTime : "")
      + (room ? " · ห้อง " + room.name : "");
  }

  const selectClass = "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-60";
  const visibleConflicts = preview?.conflicts ?? conflicts;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="move-title"
      onCancel={event => { event.preventDefault(); if (!saving) onCancel(); }}
      className="m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-900/50 sm:p-6"
    >
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void confirm(); }}>
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 id="move-title" className="text-lg font-bold text-slate-900">ตรวจผลก่อนย้ายคาบ</h2>
            <p className="mt-1 text-sm font-semibold text-indigo-700">{subject}</p>
            <div className="mt-1 flex flex-wrap gap-1.5 text-xs text-slate-600">
              {groups.length > 0 && (
                <span className={`rounded-full px-2.5 py-0.5 font-medium ${groups.length > 1 ? "bg-indigo-100 text-indigo-800" : "bg-slate-100 text-slate-700"}`}>
                  {groups.length > 1 ? `คาบร่วม ${groups.length} กลุ่ม: ` : "กลุ่มเรียน: "}
                  {groups.join(", ")}
                </span>
              )}
              {teacher && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-700">
                  ครูผู้สอน: {teacher}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            aria-label="ปิดหน้าต่าง"
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            ปิด
          </button>
        </div>

        {/* เปรียบเทียบคาบเดิม vs ปลายทางที่ขอ */}
        <dl className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm sm:grid-cols-2">
          <div className="rounded-lg bg-white p-3 ring-1 ring-slate-200/70">
            <dt className="text-xs font-semibold text-slate-500">คาบเดิม</dt>
            <dd className="mt-1 font-medium text-slate-900">{preview ? slotLabel(preview.source.current) : describe(from)}</dd>
          </div>
          <div className="rounded-lg bg-indigo-50/70 p-3 ring-1 ring-indigo-200/80">
            <dt className="text-xs font-semibold text-indigo-700">ปลายทางที่เลือก</dt>
            <dd className="mt-1 font-semibold text-indigo-950">{describe(target)}</dd>
          </div>
        </dl>

        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-1 text-xs font-semibold text-slate-600">เลือกวัน คาบ และห้องปลายทาง</legend>
          <label className="space-y-1 text-sm">
            <span className="text-xs font-medium text-slate-700">วันปลายทาง</span>
            <select className={selectClass} value={target.dayOfWeek} onChange={event => changeTarget({ ...target, dayOfWeek: Number(event.target.value) })}>
              {[1, 2, 3, 4, 5].map(day => <option value={day} key={day}>วัน{scheduleDays[day]}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-xs font-medium text-slate-700">คาบปลายทาง</span>
            <select className={selectClass} value={target.periodId} onChange={event => changeTarget({ ...target, periodId: Number(event.target.value) })}>
              {periods.map(period => <option value={period.id} key={period.id}>คาบ {period.periodNo} · {period.startTime}–{period.endTime}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-xs font-medium text-slate-700">ห้องปลายทาง</span>
            <select className={selectClass} value={target.roomId} onChange={event => changeTarget({ ...target, roomId: Number(event.target.value) })}>
              {rooms.map(room => <option value={room.id} key={room.id}>{room.name}</option>)}
            </select>
          </label>
        </fieldset>

        {unchanged && (
          <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            กรุณาเลือกวัน คาบ หรือห้องที่ต่างจากคาบเดิมเพื่อดูผลการตรวจสอบ
          </p>
        )}
        {checking && (
          <p role="status" className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm font-medium text-indigo-800">
            กำลังตรวจการชนและผลกระทบของปลายทาง…
          </p>
        )}
        {preview?.status === "BLOCKED" && (
          <p role="status" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm font-medium text-rose-800">
            ไม่มีทางเลือกที่ผ่านเงื่อนไขสำหรับปลายทางนี้ กรุณาเลือกวัน คาบ หรือห้องอื่น
          </p>
        )}
        {visibleConflicts.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950">
            <p className="font-semibold">สาเหตุที่ปลายทางติดชน ({visibleConflicts.length} รายการ)</p>
            <ul aria-label="สาเหตุที่ปลายทางใช้ไม่ได้" className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-amber-900">
              {visibleConflicts.map((conflict, index) => <li key={index}>{conflict.message}{conflict.detail ? " · " + conflict.detail : ""}</li>)}
            </ul>
          </div>
        )}
        {plans.length > 0 && (
          <fieldset disabled={saving} className="space-y-2">
            <legend className="text-sm font-semibold text-slate-900">
              {preview?.status === "READY" ? "แผนย้ายคาบที่พร้อมบันทึก" : "เลือกทางเลือกที่ผ่านเงื่อนไข"}
            </legend>
            {plans.map(item => (
              <label
                key={item.planId}
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition-colors ${
                  item.planId === planId
                    ? "border-indigo-400 bg-indigo-50/70 text-indigo-950"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <input
                  type="radio"
                  className="mt-1"
                  name="replan-choice"
                  checked={item.planId === planId}
                  onChange={() => { setPlanId(item.planId); setError(""); }}
                />
                <span className="font-medium">{item.summary} · ขยับ {item.affectedSchedules.length} คาบ</span>
              </label>
            ))}
          </fieldset>
        )}
        {plan && (
          <div className="space-y-2 text-sm">
            <h3 className="font-semibold text-slate-900">คาบทั้งหมดที่จะเปลี่ยน ({plan.affectedSchedules.length} คาบ)</h3>
            <ul className="space-y-2">
              {plan.affectedSchedules.map(item => (
                <li key={item.scheduleId} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <p className="font-semibold text-slate-900">
                    {item.subjectName} · {item.groups.map(group => group.name).join(", ")}
                    {item.teacherName ? " · " + item.teacherName : ""}
                  </p>
                  <div className="mt-1.5 grid gap-1 text-xs sm:grid-cols-2">
                    <p className="text-slate-600"><span className="font-semibold text-slate-700">เดิม:</span> {slotLabel(item.before)}</p>
                    <p className="text-emerald-800"><span className="font-semibold">ใหม่:</span> {slotLabel(item.after)}</p>
                  </div>
                </li>
              ))}
            </ul>
            {plan.warnings.length > 0 && (
              <ul aria-label="คำเตือน" className="list-disc space-y-1 rounded-xl border border-amber-200 bg-amber-50 py-2.5 pl-7 pr-3 text-xs text-amber-950">
                {plan.warnings.map((warning, index) => <li key={index}>{warning.message}{warning.detail ? " · " + warning.detail : ""}</li>)}
              </ul>
            )}
          </div>
        )}
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
          การย้ายจะบันทึกเป็นฉบับร่างโดยไม่เปลี่ยนตารางที่เผยแพร่อยู่เดิม
        </p>
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
          {needsPreview && (
            <button type="button" onClick={reloadPreview} disabled={saving} className="rounded-lg border border-indigo-300 bg-indigo-50 px-4 py-2 text-sm font-medium text-indigo-800 hover:bg-indigo-100">
              ตรวจผลใหม่
            </button>
          )}
          <button type="button" onClick={onCancel} disabled={saving} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60">
            ยกเลิก
          </button>
          <button type="submit" disabled={saving || checking || needsPreview || !plan} className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50">
            {saving ? "กำลังบันทึก…" : "ยืนยันย้ายคาบ"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
