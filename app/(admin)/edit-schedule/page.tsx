"use client";
// หน้าจัดการ edit-schedule; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { workspaceFetch } from "@/lib/workspace-fetch";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import AdminWorkflowSteps from "@/components/AdminWorkflowSteps";
import ScheduleMoveReview, { scheduleDays as DAYS, type MoveSlot } from "@/components/ScheduleMoveReview";

interface ClassGroup { id: number; name: string; year: number; }
interface Period { id: number; periodNo: number; startTime: string; endTime: string; isLunch: boolean; }
interface Room { id: number; name: string; }
interface Schedule {
  id: number; dayOfWeek: number; isLocked: boolean;
  subject: { name: string; code: string };
  room: { id: number; name: string };
  period: { id: number; periodNo: number };
  classGroup: { name: string };
  teacher?: { name: string } | null;
  groups: { classGroup: { name: string } }[];
}
interface Issue { type: "error" | "warning"; message: string; detail?: string; }

const PUBLICATION_BLOCKERS: Record<string, string> = {
  EMPTY_TIMETABLE: "ยังไม่มีคาบในตาราง",
  VALIDATION_ERRORS: "พบข้อผิดพลาดในตาราง",
  MISSING_PERIODS: "จำนวนคาบยังไม่ครบ",
};

const COLORS = [
  "bg-indigo-50 text-indigo-800 border-indigo-100",
  "bg-emerald-50 text-emerald-800 border-emerald-100",
  "bg-amber-50 text-amber-800 border-amber-100",
  "bg-rose-50 text-rose-800 border-rose-100",
  "bg-purple-50 text-purple-800 border-purple-100",
  "bg-cyan-50 text-cyan-800 border-cyan-100",
];

// โหลดข้อมูลตั้งต้นสำหรับหน้าแก้ไขตารางเรียนและตรวจสิทธิ์ของผู้ใช้
export default function EditSchedulePage() {
  const [groups, setGroups] = useState<ClassGroup[]>([]);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<number | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [validating, setValidating] = useState(false);
  const [missingPeriods, setMissingPeriods] = useState<number | null>(null);
  const [validationError, setValidationError] = useState("");
  const [publicationCheck, setPublicationCheck] = useState<{ ready: boolean; blockers: string[] } | null>(null);
  const validationRun = useRef(0);
  const dragging = useRef<Schedule | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [scheduleError, setScheduleError] = useState("");
  const [loadedGroup, setLoadedGroup] = useState<number | null>(null);
  const [hasLegacyTools, setHasLegacyTools] = useState(false);
  const [review, setReview] = useState<{ lesson: Schedule; target: MoveSlot } | null>(null);
  const [highlightTarget, setHighlightTarget] = useState<MoveSlot | null>(null);
  const [scheduleRefresh, setScheduleRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const response = await workspaceFetch("/api/schedules/replan/context", { signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "โหลดข้อมูลตารางไม่ได้");
      if (controller.signal.aborted) return;
      setGroups(data.groups);
      setPeriods(data.periods);
      setRooms(data.rooms);
      setHasLegacyTools(data.hasLegacyTools === true);
      setSelectedGroup(data.groups[0]?.id ?? null);
    })().catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "โหลดข้อมูลตารางไม่ได้");
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (selectedGroup === null) return;
    const controller = new AbortController();
    setScheduleError("");
    setLoadedGroup(null);
    void (async () => {
      try {
        const response = await workspaceFetch("/api/schedules/replan/context?classGroupId=" + selectedGroup, { signal: controller.signal });
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.schedules)) throw new Error(data.error ?? "โหลดตารางของกลุ่มนี้ไม่ได้");
        if (!controller.signal.aborted) {
          setSchedules(data.schedules);
          setLoadedGroup(selectedGroup);
        }
      } catch (cause) {
        if (!controller.signal.aborted) setScheduleError(cause instanceof Error ? cause.message : "โหลดตารางของกลุ่มนี้ไม่ได้");
      }
    })();
    return () => controller.abort();
  }, [selectedGroup, scheduleRefresh]);

  // ล้างผลตรวจตารางเดิมก่อนเริ่มตรวจรอบใหม่.
  const clearValidation = () => {
    validationRun.current++;
    setIssues([]);
    setMissingPeriods(null);
    setPublicationCheck(null);
    setValidationError("");
    setValidating(false);
  };

  // ส่งตารางไปตรวจข้อกำหนดและเก็บผลที่จะแสดงให้ผู้ใช้.
  const validate = async (wholeWorkspace: boolean) => {
    clearValidation();
    const run = validationRun.current;
    setValidating(true);
    try {
      const res = await workspaceFetch(`/api/validate${!wholeWorkspace && selectedGroup ? `?classGroupId=${selectedGroup}` : ""}`);
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.issues) || !Number.isSafeInteger(data.missingPeriods)) {
        throw new Error("Invalid validation response");
      }
      if (run !== validationRun.current) return;
      if (wholeWorkspace) {
        const readiness = data.publicationReadiness;
        if (typeof readiness?.ready !== "boolean" || !Array.isArray(readiness.blockers)) {
          throw new Error("Invalid publication readiness response");
        }
        setPublicationCheck(readiness);
      }
      setIssues(data.issues);
      setMissingPeriods(data.missingPeriods);
    } catch {
      if (run === validationRun.current) setValidationError("ตรวจสอบตารางไม่ได้ กรุณาลองอีกครั้ง");
    } finally {
      if (run === validationRun.current) setValidating(false);
    }
  };

  // ค้นหาคาบที่ตรงกับกลุ่ม วัน และช่วงเวลาที่ระบุ.
  const lessonSlot = (lesson: Schedule): MoveSlot => ({
    dayOfWeek: lesson.dayOfWeek, periodId: lesson.period.id, roomId: lesson.room.id,
  });

  // เตรียมข้อมูลการย้ายคาบและเปิดหน้าตรวจทานก่อนยืนยัน.
  function openReview(lesson: Schedule, target = lessonSlot(lesson)) {
    if (lesson.isLocked) return;
    setMsg("");
    setReview({ lesson, target });
  }

  // แปลงตำแหน่งลากวางเป็นคำขอย้ายคาบและขอ preview ผลกระทบ.
  function handleDrop(dayOfWeek: number, periodId: number) {
    const lesson = dragging.current;
    dragging.current = null;
    setDragOver(null);
    if (!lesson || (lesson.dayOfWeek === dayOfWeek && lesson.period.id === periodId)) return;
    openReview(lesson, { dayOfWeek, periodId, roomId: lesson.room.id });
  }

  // โหลดตารางล่าสุดหลังแก้ไข ย้าย หรือลบคาบ.
  function refreshSchedules() {
    setLoadedGroup(null);
    setScheduleRefresh(value => value + 1);
    clearValidation();
  }

  // ยืนยันว่าการย้ายคาบบันทึกแล้วและปรับข้อมูลตารางบนหน้า.
  function moveSaved(draftNumber?: number) {
    setReview(null);
    refreshSchedules();
    setMsg(draftNumber === undefined ? "✅ บันทึกการย้ายคาบแล้ว" : "✅ บันทึกการย้ายคาบเป็นฉบับร่างที่ " + draftNumber);
  }

  // ส่งคำขอลบคาบที่เลือกแล้วปรับตารางเมื่อสำเร็จ.
  async function deleteSlot(id: number) {
    if (!window.confirm("ลบคาบนี้?")) return;
    setMsg("");
    try {
      const response = await workspaceFetch("/api/schedules/" + id, { method: "DELETE" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "ไม่สามารถลบคาบนี้ได้");
      }
      setLoadedGroup(null);
      setScheduleRefresh(value => value + 1);
      setMsg("✅ ลบคาบแล้ว");
      clearValidation();
    } catch (cause) {
      setMsg("❌ " + (cause instanceof Error ? cause.message : "ไม่สามารถลบคาบนี้ได้"));
    }
  }

  const teachPeriods = periods.filter(p => !p.isLunch);
  const lunchPeriod = periods.find(p => p.isLunch);

  const subjectColorMap: Record<string, string> = {};
  let ci = 0;
  schedules.forEach(s => { if (!subjectColorMap[s.subject.name]) subjectColorMap[s.subject.name] = COLORS[ci++ % COLORS.length]; });

  // หาคาบของกลุ่ม วัน และเวลาเพื่อแสดงในช่องตาราง.
  const getCell = (day: number, periodId: number) =>
    loadedGroup === selectedGroup ? schedules.find(s => s.dayOfWeek === day && s.period.id === periodId) : undefined;

  return (
    <div>
      <AdminWorkflowSteps current="edit-schedule" />
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">ตรวจและย้ายคาบ</h1>
          <p className="mt-1 text-sm text-slate-600">
            ลากคาบไปวางในช่องใหม่ หรือกดปุ่ม <span className="font-semibold text-slate-800">ย้ายคาบ</span> เพื่อตรวจการชนและผลกระทบก่อนยืนยัน
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasLegacyTools && (
            <>
              <button onClick={() => validate(false)} disabled={!selectedGroup || validating}
                className="rounded-lg bg-amber-500 px-3.5 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:opacity-40">
                ตรวจกลุ่มที่เลือก
              </button>
              <button onClick={() => validate(true)} disabled={validating}
                className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-40">
                ตรวจก่อนเผยแพร่ทั้งชุดงาน
              </button>
            </>
          )}
          <Link
            href="/publications"
            className="rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100"
          >
            ขั้นตอนถัดไป: เผยแพร่ตาราง →
          </Link>
        </div>
      </div>

      {validating && <p role="status" className="mb-5 text-sm text-gray-700">กำลังตรวจตาราง...</p>}
      {publicationCheck && (
        <div role="status" className="mb-5 rounded-lg border border-gray-200 bg-white p-4 text-sm">
          <p className="font-medium text-gray-800">
            {publicationCheck.ready ? "ผลตรวจทั้งชุดงานผ่านเกณฑ์เบื้องต้น" : "ชุดงานยังไม่พร้อมเผยแพร่"}
          </p>
          {publicationCheck.blockers.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-gray-700">
              {publicationCheck.blockers.map(code => <li key={code}>{PUBLICATION_BLOCKERS[code] ?? "กรุณาดูรายละเอียดผลตรวจ"}</li>)}
            </ul>
          )}
        </div>
      )}

      {/* Validate results */}
      {issues.length > 0 && (
        <div className="mb-5 bg-white rounded-xl border border-gray-100 p-4">
          <div className="text-sm font-medium text-gray-800 mb-3">
            ผลการตรวจสอบ —
            <span className="text-red-600 ml-1">{issues.filter(i => i.type === "error").length} ข้อผิดพลาด</span>
            <span className="text-amber-600 ml-2">{issues.filter(i => i.type === "warning").length} คำเตือน</span>
          </div>
          <div className="space-y-2">
            {issues.map((issue, i) => (
              <div key={i} className={`flex items-start gap-2 px-3 py-2 rounded-lg text-sm ${
                issue.type === "error" ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-800"
              }`}>
                <span>{issue.type === "error" ? "❌" : "⚠️"}</span>
                <div>
                  <div className="font-medium">{issue.message}</div>
                  {issue.detail && <div className="text-xs opacity-75 mt-0.5">{issue.detail}</div>}
                </div>
              </div>
            ))}
          </div>
          {issues.every(i => i.type !== "error") && missingPeriods === 0 && (
            <div className="mt-2 text-sm text-emerald-700">✅ ไม่มีข้อผิดพลาด มีแค่คำเตือนบางอย่าง</div>
          )}
        </div>
      )}
            {missingPeriods !== null && missingPeriods > 0 && (
        <p className="mb-5 text-sm font-medium text-amber-800">จำนวนคาบยังไม่ครบ · ขาดรวม {missingPeriods} คาบ</p>
      )}
      {!publicationCheck && missingPeriods === 0 && issues.length === 0 && (
        <p role="status" className="mb-5 text-sm text-emerald-700">ตรวจแล้ว คาบครบและไม่มีข้อผิดพลาด</p>
      )}
      {validationError && <p role="alert" className="mb-5 text-sm text-red-700">{validationError}</p>}
      {hasLegacyTools && missingPeriods === null && !validationError && !validating && (
        <div className="mb-5 text-xs text-gray-400">เลือกตรวจเฉพาะกลุ่ม หรือตรวจความพร้อมทั้งชุดงาน</div>
      )}

      {/* Tabs */}
      <div className="mb-4">
        {[1,2,3].map(y => {
          const yGroups = groups.filter(g => g.year === y);
          if (yGroups.length === 0) return null;
          return (
            <div key={y} className="mb-2">
              <div className="text-xs text-gray-400 mb-1">ปวช.{y}</div>
              <div className="flex gap-2 flex-wrap">
                {yGroups.map(g => (
                  <button key={g.id} onClick={() => { dragging.current = null; setMsg(""); setSelectedGroup(g.id); clearValidation(); }}
                    className={`px-4 py-1.5 rounded-full text-sm border transition-colors ${
                      selectedGroup === g.id ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-gray-600 border-gray-200 hover:border-indigo-300"
                    }`}>
                    {g.name}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {msg && (
        <div role={msg.startsWith("✅") ? "status" : "alert"} className={`mb-4 px-4 py-2 rounded-lg border text-sm ${msg.startsWith("✅") ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-red-50 border-red-200 text-red-800"}`}>
          {msg}
        </div>
      )}

      {(error || scheduleError) && <p role="alert" className="mb-4 text-sm text-red-700">{error || scheduleError}</p>}
      {selectedGroup !== null && loadedGroup !== selectedGroup && !scheduleError && <p role="status" className="mb-4 text-sm text-gray-600">กำลังโหลดคาบเรียน…</p>}

      {/* ตาราง */}
      <p className="mb-2 text-xs text-slate-500 md:hidden">
        เลื่อนตารางไปทางซ้าย/ขวาเพื่อดูทุกคาบ แล้วกดปุ่ม “ย้ายคาบ” ในคาบที่ต้องการปรับ
      </p>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs">
        <table className="w-full min-w-[760px] text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              <th className="w-20 px-3 py-3 text-left font-semibold text-slate-700">วัน</th>
              {teachPeriods.map((period, idx) => (
                <Fragment key={period.id}>
                  {lunchPeriod && period.periodNo === 5 && idx > 0 && (
                    <th key="lunch" className="w-14 bg-amber-50 px-2 py-3 text-center font-semibold text-amber-800">
                      พัก<br/><span className="text-[10px] font-normal">{lunchPeriod.startTime}</span>
                    </th>
                  )}
                  <th key={period.id} className="px-2 py-3 text-center font-semibold text-slate-700">
                    คาบ {period.periodNo}<br/>
                    <span className="text-[10px] font-normal text-slate-500">{period.startTime}</span>
                  </th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {[1,2,3,4,5].map(day => (
              <tr key={day} className="border-b border-slate-100">
                <td className="bg-slate-50 px-3 py-2 font-semibold text-slate-800">{DAYS[day]}</td>
                {teachPeriods.map((period, idx) => {
                  const cell = getCell(day, period.id);
                  const dropKey = `${day}-${period.id}`;
                  const isOver = dragOver === dropKey;
                  const groupCount = cell ? new Set([cell.classGroup.name, ...cell.groups.map(g => g.classGroup.name)]).size : 0;
                  return (
                    <Fragment key={period.id}>
                      {lunchPeriod && period.periodNo === 5 && idx > 0 && (
                        <td key="lunch" className="bg-amber-50/40" />
                      )}
                      <td data-day={day} data-period={period.id}
                        data-replan-target={highlightTarget?.dayOfWeek === day && highlightTarget?.periodId === period.id ? "true" : undefined}
                        className={`px-1.5 py-1.5 transition-colors ${
                          highlightTarget?.dayOfWeek === day && highlightTarget?.periodId === period.id
                            ? "bg-indigo-100/80 ring-2 ring-inset ring-indigo-500"
                            : isOver
                              ? "bg-indigo-50"
                              : ""
                        }`}
                        onDragOver={event => { if (dragging.current) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDragOver(dropKey); } }}
                        onDragLeave={() => setDragOver(null)}
                        onDrop={event => { if (dragging.current) { event.preventDefault(); handleDrop(day, period.id); } }}>
                        {cell ? (
                          <div
                            draggable={!cell.isLocked}
                            onDragStart={event => { if (cell.isLocked) { event.preventDefault(); return; } dragging.current = cell; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(cell.id)); }}
                            onDragEnd={() => { dragging.current = null; setDragOver(null); }}
                            className={`select-none rounded-xl border px-2 py-2 text-center shadow-xs ${
                              subjectColorMap[cell.subject.name]
                            } ${cell.isLocked ? "cursor-not-allowed opacity-70" : "cursor-grab active:cursor-grabbing"}`}>
                            <div className="text-xs font-semibold leading-snug">{cell.subject.name}</div>
                            <div className="mt-0.5 text-[11px] opacity-80">{cell.room.name}</div>
                            {cell.teacher?.name && <div className="text-[10px] opacity-75">{cell.teacher.name}</div>}
                            {groupCount > 1 && (
                              <span className="mt-1 inline-block rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-indigo-900">
                                คาบร่วม {groupCount} กลุ่ม
                              </span>
                            )}
                            {!cell.isLocked && (
                              <div className="mt-1.5 flex justify-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openReview(cell)}
                                  className="rounded-md bg-white/90 px-2 py-1 text-[11px] font-semibold text-indigo-800 shadow-xs ring-1 ring-indigo-200 hover:bg-white"
                                >
                                  ย้ายคาบ
                                </button>
                                {hasLegacyTools && (
                                  <button
                                    type="button"
                                    onClick={() => deleteSlot(cell.id)}
                                    className="rounded-md bg-white/90 px-2 py-1 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50"
                                  >
                                    ลบ
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className={`h-16 rounded-xl border border-dashed transition-colors ${isOver ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-slate-50/70"}`} />
                        )}
                      </td>
                    </Fragment>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {review && (
        <ScheduleMoveReview
          scheduleId={review.lesson.id}
          subject={review.lesson.subject.name}
          groups={[...new Set([review.lesson.classGroup.name, ...review.lesson.groups.map(group => group.classGroup.name)])]}
          teacher={review.lesson.teacher?.name}
          from={lessonSlot(review.lesson)}
          initialTarget={review.target}
          periods={teachPeriods}
          rooms={rooms}
          onCancel={() => { setReview(null); setHighlightTarget(null); }}
          onSaved={(draftNumber) => { setHighlightTarget(null); moveSaved(draftNumber); }}
          onRefresh={refreshSchedules}
          onTargetChange={setHighlightTarget}
        />
      )}
    </div>
  );
}
