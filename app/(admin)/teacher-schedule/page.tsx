"use client";
// หน้าจัดการ teacher-schedule; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { workspaceFetch } from "@/lib/workspace-fetch";
import { useEffect, useState } from "react";

interface Teacher { id: number; code: string; name: string; }
interface Period { id: number; periodNo: number; startTime: string; endTime: string; isLunch: boolean; }
interface TeacherSchedule {
  id: number; dayOfWeek: number;
  subject: { name: string };
  room: { name: string };
  classGroup: { name: string };
  groups?: { classGroup: { name: string } }[];
  period: { id: number; periodNo: number };
}

const DAYS = ["จันทร์", "อังคาร", "พุธ", "พฤหัส", "ศุกร์"];
// สร้างชื่อกลุ่มเรียนที่อ่านง่ายจากข้อมูลชั้นปีและห้อง.
function groupLabel(schedule: TeacherSchedule) {
  return [...new Set([schedule.classGroup.name, ...(schedule.groups ?? []).map(group => group.classGroup.name)])].join(", ");
}
const COLORS = [
  "bg-indigo-50 text-indigo-800 border-indigo-100",
  "bg-emerald-50 text-emerald-800 border-emerald-100",
  "bg-amber-50 text-amber-800 border-amber-100",
  "bg-rose-50 text-rose-800 border-rose-100",
  "bg-purple-50 text-purple-800 border-purple-100",
  "bg-cyan-50 text-cyan-800 border-cyan-100",
];

// โหลดตารางสอนตามครูเพื่อแสดงมุมมองรายบุคคล
export default function TeacherSchedulePage() {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [schedules, setSchedules] = useState<TeacherSchedule[]>([]);
  const [selectedTeacher, setSelectedTeacher] = useState<Teacher | null>(null);
  const [totalPeriods, setTotalPeriods] = useState(0);
  const [summary, setSummary] = useState<{ day: number; count: number }[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  // โหลดข้อมูลตั้งต้นที่จำเป็นก่อนแสดงตารางครู.
  const loadInitial = async () => {
    setLoading(true);
    setError("");
    try {
      const [teachersRes, periodsRes] = await Promise.all([
        workspaceFetch("/api/teachers"),
        workspaceFetch("/api/periods"),
      ]);
      const [teachersData, periodsData] = await Promise.all([
        teachersRes.json().catch(() => null),
        periodsRes.json().catch(() => null),
      ]);
      if (!teachersRes.ok || !Array.isArray(teachersData)) {
        throw new Error(teachersData && typeof teachersData.error === "string" ? teachersData.error : "ไม่สามารถโหลดรายชื่อครูได้");
      }
      if (!periodsRes.ok || !Array.isArray(periodsData)) {
        throw new Error(periodsData && typeof periodsData.error === "string" ? periodsData.error : "ไม่สามารถโหลดคาบเวลาได้");
      }
      setTeachers(teachersData);
      setPeriods(periodsData);
      if (teachersData.length > 0) {
        await loadSchedule(teachersData[0]);
      } else {
        setSelectedTeacher(null);
        setSchedules([]);
        setTotalPeriods(0);
        setSummary([]);
      }
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "ไม่สามารถโหลดข้อมูลตารางสอนครูได้");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadInitial(); }, []);

  // โหลดตารางสอนของครูที่เลือกและปรับ state ของหน้า.
  const loadSchedule = async (teacher: Teacher) => {
    setSelectedTeacher(teacher);
    setError("");
    try {
      const res = await workspaceFetch(`/api/teacher-schedule?teacherId=${teacher.id}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        throw new Error(data && typeof data.error === "string" ? data.error : "ไม่สามารถโหลดตารางสอนของครูได้");
      }
      setSchedules(Array.isArray(data.schedules) ? data.schedules : []);
      setTotalPeriods(typeof data.total === "number" ? data.total : 0);
      setSummary(Array.isArray(data.summary) ? data.summary : []);
    } catch (cause) {
      setSchedules([]);
      setTotalPeriods(0);
      setSummary([]);
      setError(cause instanceof Error && cause.message ? cause.message : "ไม่สามารถโหลดตารางสอนของครูได้");
    }
  };

  // หาคาบของกลุ่ม วัน และเวลาเพื่อแสดงในช่องตาราง.
  const getCell = (day: number, periodId: number) =>
    schedules.find((s) => s.dayOfWeek === day && s.period.id === periodId);

  // color map ตามห้องนักเรียน
  const classColorMap: Record<string, string> = {};
  let colorIdx = 0;
  schedules.forEach((s) => {
    if (!classColorMap[s.classGroup.name]) {
      classColorMap[s.classGroup.name] = COLORS[colorIdx % COLORS.length];
      colorIdx++;
    }
  });

  const teachPeriods = periods.filter((p) => !p.isLunch);
  const lunchPeriod = periods.find((p) => p.isLunch);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-800">ตารางสอนครู</h1>
        <p className="text-gray-500 text-sm mt-1">ดูตารางสอนของครูแต่ละคน</p>
      </div>

      {error && (
        <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadInitial()}
            className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
          >
            ลองใหม่
          </button>
        </div>
      )}

      {!loading && !error && teachers.length === 0 && (
        <div className="mb-5 rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          ยังไม่มีข้อมูลครูผู้สอนในชุดงานนี้
        </div>
      )}

      {/* เลือกครู */}
      <div className="flex gap-2 mb-5 flex-wrap">
        {teachers.map((t) => (
          <button key={t.id} onClick={() => loadSchedule(t)}
            className={`px-4 py-1.5 rounded-full text-sm transition-colors border ${
              selectedTeacher?.id === t.id
                ? "bg-indigo-600 text-white border-indigo-600"
                : "bg-white text-gray-600 border-gray-200 hover:border-indigo-300"
            }`}>
            {t.name}
          </button>
        ))}
      </div>

      {selectedTeacher && (
        <>
          {/* สรุปข้อมูลครู */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 mb-5">
            <div className="col-span-2 sm:col-span-1 bg-white rounded-xl border border-gray-100 p-4">
              <div className="text-xs text-gray-500 mb-1">รวมทั้งหมด</div>
              <div className="text-2xl font-semibold text-indigo-600">{totalPeriods}</div>
              <div className="text-xs text-gray-400">คาบ/สัปดาห์</div>
            </div>
            {summary.map((s) => (
              <div key={s.day} className="bg-white rounded-xl border border-gray-100 p-4">
                <div className="text-xs text-gray-500 mb-1">{DAYS[s.day - 1]}</div>
                <div className="text-2xl font-semibold text-gray-800">{s.count}</div>
                <div className="text-xs text-gray-400">คาบ</div>
              </div>
            ))}
          </div>

          {/* legend ห้องนักเรียน */}
          {Object.keys(classColorMap).length > 0 && (
            <div className="flex gap-2 flex-wrap mb-4">
              {Object.entries(classColorMap).map(([name, color]) => (
                <span key={name} className={`text-xs px-3 py-1 rounded-full border ${color}`}>
                  {name}
                </span>
              ))}
            </div>
          )}

          {/* ตารางสอน (วันเป็นแถว คาบเป็นคอลัมน์) */}
          <div className="bg-white rounded-xl border border-gray-100 overflow-x-auto">
            <table className="w-full text-xs min-w-[760px]">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <th className="px-3 py-3 text-left text-gray-500 font-medium w-20">วัน</th>
                  {teachPeriods.map((period, idx) => (
                    <>
                      {lunchPeriod && period.periodNo === 5 && idx > 0 && (
                        <th key="lunch-head" className="px-2 py-3 text-center text-amber-600 font-medium bg-amber-50 w-16">
                          พัก<br/><span className="font-normal text-[10px]">{lunchPeriod.startTime}-{lunchPeriod.endTime}</span>
                        </th>
                      )}
                      <th key={period.id} className="px-2 py-3 text-center text-gray-500 font-medium">
                        คาบ {period.periodNo}<br/>
                        <span className="font-normal text-[10px] text-gray-400">{period.startTime}-{period.endTime}</span>
                      </th>
                    </>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[1, 2, 3, 4, 5].map((day) => (
                  <tr key={day} className="border-b border-gray-50">
                    <td className="px-3 py-2 text-gray-700 font-medium bg-gray-50">{DAYS[day - 1]}</td>
                    {teachPeriods.map((period, idx) => (
                      <>
                        {lunchPeriod && period.periodNo === 5 && idx > 0 && (
                          <td key="lunch-cell" className="px-1 py-1.5 bg-amber-50/40" />
                        )}
                        <td key={period.id} className="px-1.5 py-1.5">
                          {(() => {
                            const cell = getCell(day, period.id);
                            return cell ? (
                              <div className={`rounded-lg px-1.5 py-2 border text-center ${classColorMap[cell.classGroup.name]}`}>
                                <div className="font-medium leading-tight">{cell.subject.name}</div>
                                <div className="text-[10px] opacity-75 mt-0.5">{groupLabel(cell)}</div>
                                <div className="text-[10px] opacity-60">{cell.room.name}</div>
                              </div>
                            ) : (
                              <div className="h-10 rounded-lg bg-gray-50 border border-dashed border-gray-200" />
                            );
                          })()}
                        </td>
                      </>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {schedules.length === 0 && (
            <div className="text-center py-8 text-gray-400 text-sm">
              ครูคนนี้ยังไม่มีตารางสอน กรุณาจัดตารางเรียนก่อน
            </div>
          )}
        </>
      )}

      {teachers.length === 0 && (
        <div className="text-center py-12 text-gray-400">
          ยังไม่มีครู กรุณาเพิ่มครูในเมนู "ครูผู้สอน" ก่อน
        </div>
      )}
    </div>
  );
}
