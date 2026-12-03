"use client";
// หน้าจัดการ subjects; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { workspaceFetch } from "@/lib/workspace-fetch";
import { useEffect, useState } from "react";

type SubjectRoomLockMode = "NONE" | "ANY_OF" | "ALL_OF";

interface RoomOption {
  id: number;
  name: string;
  capacity: number;
}

interface Subject {
  id: number;
  code: string;
  name: string;
  periodsPerWeek: number;
  isCommon: boolean;
  subjectType?: string;
  eligibleYears?: { year: number }[];
  roomLockMode?: SubjectRoomLockMode;
  lockedRoomIds?: number[];
  lockedRooms?: { id: number; name: string }[];
}

const ROOM_LOCK_OPTIONS: Array<{ value: SubjectRoomLockMode; title: string; description: string }> = [
  {
    value: "NONE",
    title: "ไม่ล็อกห้อง",
    description: "ใช้ห้องว่างใดก็ได้ที่ไม่ได้ถูกสงวนไว้ให้วิชาอื่น",
  },
  {
    value: "ANY_OF",
    title: "ห้องที่เลือกได้ (ใช้ห้องใดก็ได้จากรายการ)",
    description: "จัดวิชานี้ลงได้เฉพาะห้องที่เลือกไว้เท่านั้น (หากเลือก 1 ห้อง จะถือเป็นห้องที่ต้องใช้)",
  },
  {
    value: "ALL_OF",
    title: "ห้องที่ต้องใช้ (ต้องใช้ครบทุกห้องที่กำหนด)",
    description: "จัดวิชานี้ลงได้เฉพาะห้องในรายการ และต้องใช้ครบทุกห้องอย่างน้อยห้องละ 1 คาบ",
  },
];

// แสดงและจัดการรายวิชาและข้อกำหนดของวิชา
export default function SubjectsPage() {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [rooms, setRooms] = useState<RoomOption[]>([]);
  const [form, setForm] = useState({ code: "", name: "", periodsPerWeek: "", isCommon: false, subjectType: "REGULAR" });
  const [eligibleYears, setEligibleYears] = useState<number[]>([]);
  const [roomLockMode, setRoomLockMode] = useState<SubjectRoomLockMode>("NONE");
  const [lockedRoomIds, setLockedRoomIds] = useState<number[]>([]);
  const [saveError, setSaveError] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [loadError, setLoadError] = useState("");

  // โหลดข้อมูลจาก API แล้วอัปเดต state ของหน้าจอตามผลตอบกลับ.
  const load = async () => {
    setLoadError("");
    try {
      const [subjectRes, roomRes] = await Promise.all([
        workspaceFetch("/api/subjects"),
        workspaceFetch("/api/rooms"),
      ]);
      const data = await subjectRes.json().catch(() => null);
      if (!subjectRes.ok || !Array.isArray(data)) {
        throw new Error(data && typeof data.error === "string" ? data.error : "ไม่สามารถโหลดรายวิชาได้");
      }
      setSubjects(data);
      const roomData = await roomRes.json().catch(() => null);
      if (roomRes.ok && Array.isArray(roomData)) {
        setRooms(roomData);
      }
    } catch (err) {
      setSubjects([]);
      setLoadError(err instanceof Error && err.message ? err.message : "ไม่สามารถโหลดรายวิชาได้");
    }
  };
  useEffect(() => { void load(); }, []);

  // จัดการ resetForm ของหน้าผู้ดูแลและอัปเดต state ที่เกี่ยวข้อง.
  const resetForm = () => {
    setForm({ code: "", name: "", periodsPerWeek: "", isCommon: false, subjectType: "REGULAR" });
    setEligibleYears([]);
    setRoomLockMode("NONE");
    setLockedRoomIds([]);
    setEditId(null);
    setSaveError("");
  };

  // จัดการ toggleRoom ของหน้าผู้ดูแลและอัปเดต state ที่เกี่ยวข้อง.
  const toggleRoom = (roomId: number, checked: boolean) => {
    setLockedRoomIds(prev => (checked ? [...new Set([...prev, roomId])] : prev.filter(id => id !== roomId)));
  };

  // ตรวจข้อมูลฟอร์มแล้วบันทึกรายการผ่าน API จากนั้นปรับข้อมูลที่แสดง.
  const save = async () => {
    setLoading(true);
    setSaveError("");
    try {
      if (roomLockMode !== "NONE" && lockedRoomIds.length === 0) {
        throw new Error("กรุณาเลือกอย่างน้อย 1 ห้องเรียนสำหรับโหมดล็อกห้องที่เลือก");
      }
      const method = editId ? "PUT" : "POST";
      const url = editId ? `/api/subjects/${editId}` : "/api/subjects";
      const response = await workspaceFetch(url, {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          periodsPerWeek: Number(form.periodsPerWeek),
          eligibleYears,
          roomLockMode,
          lockedRoomIds: roomLockMode === "NONE" ? [] : lockedRoomIds,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "บันทึกรายวิชาไม่ได้");
      }
      resetForm();
      void load();
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : "บันทึกรายวิชาไม่ได้");
    } finally {
      setLoading(false);
    }
  };

  // ลบรายการที่เลือกผ่าน API และโหลดรายการใหม่หลังทำสำเร็จ.
  const del = async (id: number) => {
    if (!confirm("ลบรายวิชานี้?")) return;
    setDeleteError("");
    try {
      const response = await workspaceFetch(`/api/subjects/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "ลบรายวิชาไม่ได้");
      }
      void load();
    } catch (error) {
      setDeleteError(error instanceof Error && error.message ? error.message : "ลบรายวิชาไม่ได้");
    }
  };

  // จัดการ edit ของหน้าผู้ดูแลและอัปเดต state ที่เกี่ยวข้อง.
  const edit = (s: Subject) => {
    setEditId(s.id);
    setEligibleYears(s.eligibleYears?.map(rule => rule.year) ?? []);
    setRoomLockMode(s.roomLockMode ?? "NONE");
    setLockedRoomIds(s.lockedRoomIds ?? []);
    setSaveError("");
    setForm({
      code: s.code,
      name: s.name,
      periodsPerWeek: String(s.periodsPerWeek),
      isCommon: s.isCommon,
      subjectType: s.subjectType === "INTERNSHIP" ? "INTERNSHIP" : "REGULAR",
    });
  };

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-800">รายวิชา</h1>
        <p className="text-gray-500 text-sm mt-1">จัดการรายวิชา จำนวนคาบต่อสัปดาห์ และกฎล็อกห้องเรียนประจำวิชา</p>
      </div>
      {loadError && (
        <div role="alert" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span>{loadError}</span>
          <button type="button" onClick={() => void load()} className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100">
            ลองใหม่
          </button>
        </div>
      )}

      {deleteError && <p role="alert" className="mb-4 text-sm text-red-700">{deleteError}</p>}

      {saveError && <p role="alert" className="mb-4 text-sm text-red-700">{saveError}</p>}

      {/* Form */}
      <div className="bg-white rounded-xl border border-gray-100 p-5 mb-6">
        <h2 className="font-medium text-gray-700 mb-4">{editId ? "แก้ไขรายวิชา" : "เพิ่มรายวิชา"}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
          <div>
            <label className="text-xs text-gray-500 mb-1 block">รหัสวิชา</label>
            <input className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
              placeholder="เช่น 20000-1101" value={form.code}
              onChange={(e) => setForm({ ...form, code: e.target.value })} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">ชื่อวิชา</label>
            <input className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
              placeholder="เช่น ภาษาไทยพื้นฐาน" value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">คาบต่อสัปดาห์ (ช.)</label>
            <input type="number" min={1} max={10}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
              placeholder="เช่น 3" value={form.periodsPerWeek}
              onChange={(e) => setForm({ ...form, periodsPerWeek: e.target.value })} />
          </div>
        </div>

        {/* เลือกประเภทวิชา */}
        <div className="mb-4">
          <label className="text-xs text-gray-500 mb-2 block">ประเภทวิชา</label>
          <div className="flex gap-2">
            <button type="button" onClick={() => setForm({ ...form, isCommon: false })}
              className={`px-4 py-2 rounded-lg text-sm border transition-colors ${
                !form.isCommon ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-gray-600 border-gray-200 hover:border-indigo-300"
              }`}>
              🔧 วิชาแผนก (เรียนแยกแต่ละกลุ่ม)
            </button>
            <button type="button" onClick={() => setForm({ ...form, isCommon: true })}
              className={`px-4 py-2 rounded-lg text-sm border transition-colors ${
                form.isCommon ? "bg-amber-500 text-white border-amber-500" : "bg-white text-gray-600 border-gray-200 hover:border-amber-300"
              }`}>
              📖 วิชาสามัญ (เรียนรวมกัน)
            </button>
          </div>
        </div>

        <label className="mb-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.subjectType === "INTERNSHIP"} disabled={loading}
            onChange={event => setForm({ ...form, subjectType: event.target.checked ? "INTERNSHIP" : "REGULAR" })} />
          เป็นวิชาฝึกงาน
        </label>
        <fieldset className="my-4" disabled={loading}>
          <legend className="text-sm font-medium text-gray-700">ชั้นปีที่เปิดให้เรียน</legend>
          <p className="mb-2 text-xs text-gray-600">เว้นว่างได้หากเปิดให้ทุกชั้นปี</p>
          <div className="flex flex-wrap gap-4 text-sm">
            {[1, 2, 3].map(year => (
              <label key={year} className="flex items-center gap-2">
                <input type="checkbox" checked={eligibleYears.includes(year)}
                  onChange={event => setEligibleYears(event.target.checked ? [...eligibleYears, year] : eligibleYears.filter(item => item !== year))} />
                ปวช.{year}
              </label>
            ))}
          </div>
        </fieldset>

        {/* กฎล็อกห้องฝั่งรายวิชา */}
        <fieldset className="my-4 rounded-xl border border-gray-200 bg-gray-50/70 p-4" disabled={loading}>
          <legend className="px-1 text-sm font-medium text-gray-800">กฎล็อกห้องเรียนของรายวิชา</legend>
          <p className="mb-3 text-xs text-gray-600">
            กฎนี้เป็นค่าถาวรของรายวิชาและมีผลกับทุกภาคเรียนในชุดงานนี้
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {ROOM_LOCK_OPTIONS.map(option => (
              <label
                key={option.value}
                className={`cursor-pointer rounded-lg border p-3 text-xs transition-colors ${
                  roomLockMode === option.value
                    ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                    : "border-gray-200 bg-white text-gray-700 hover:border-indigo-200"
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  <input
                    type="radio"
                    name="subjectRoomLockMode"
                    value={option.value}
                    checked={roomLockMode === option.value}
                    onChange={() => {
                      setRoomLockMode(option.value);
                      if (option.value === "NONE") setLockedRoomIds([]);
                    }}
                  />
                  <span>{option.title}</span>
                </div>
                <p className="mt-1 pl-5 text-[11px] opacity-80">{option.description}</p>
              </label>
            ))}
          </div>

          {roomLockMode !== "NONE" && (
            <div className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
              <div className="mb-2 text-xs font-medium text-gray-700">
                {roomLockMode === "ALL_OF"
                  ? "เลือกห้องที่ต้องใช้ (ต้องใช้ครบทุกห้องที่ติ๊ก)"
                  : "เลือกห้องที่เลือกได้ (หากเลือก 1 ห้อง จะบังคับใช้ห้องนั้น)"}
              </div>
              {rooms.length === 0 ? (
                <p className="text-xs text-gray-400">ยังไม่มีห้องเรียนในชุดงานนี้ กรุณาเพิ่มห้องเรียนก่อน</p>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                  {rooms.map(room => (
                    <label key={room.id} className="flex items-center gap-2 rounded-md border border-gray-100 px-2.5 py-1.5 text-xs hover:bg-gray-50">
                      <input
                        type="checkbox"
                        checked={lockedRoomIds.includes(room.id)}
                        onChange={(e) => toggleRoom(room.id, e.target.checked)}
                      />
                      <span className="truncate">{room.name}</span>
                      <span className="text-[10px] text-gray-400">({room.capacity})</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </fieldset>

        <div className="flex gap-2">
          <button onClick={save} disabled={loading || !form.code || !form.name || !form.periodsPerWeek}
            className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors">
            {loading ? "กำลังบันทึก..." : editId ? "บันทึก" : "เพิ่มวิชา"}
          </button>
          {editId && (
            <button onClick={resetForm}
              className="px-4 py-2 border border-gray-200 text-gray-600 text-sm rounded-lg hover:bg-gray-50 transition-colors">
              ยกเลิก
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100">
              <th className="text-left px-5 py-3 text-gray-500 font-medium">รหัสวิชา</th>
              <th className="text-left px-5 py-3 text-gray-500 font-medium">ชื่อวิชา</th>
              <th className="text-left px-5 py-3 text-gray-500 font-medium">กฎห้องเรียน</th>
              <th className="text-center px-5 py-3 text-gray-500 font-medium">ประเภท</th>
              <th className="text-center px-5 py-3 text-gray-500 font-medium">คาบ/สัปดาห์</th>
              <th className="text-right px-5 py-3 text-gray-500 font-medium">จัดการ</th>
            </tr>
          </thead>
          <tbody>
            {subjects.length === 0 && (
              <tr><td colSpan={6} className="text-center py-8 text-gray-400">ยังไม่มีรายวิชา</td></tr>
            )}
            {subjects.map((s) => {
              const mode = s.roomLockMode ?? "NONE";
              const lockedList = s.lockedRooms ?? [];
              const isRequiredSingleOrAll = mode === "ALL_OF" || (mode === "ANY_OF" && lockedList.length === 1);
              return (
                <tr key={s.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                  <td className="px-5 py-3 font-mono text-indigo-600 text-xs">{s.code}</td>
                  <td className="px-5 py-3 text-gray-800">
                    {s.name}{s.subjectType === "INTERNSHIP" ? " · ฝึกงาน" : ""}
                    <span className="block text-xs text-gray-500">
                      {s.eligibleYears?.length ? s.eligibleYears.map(rule => `ปวช.${rule.year}`).join(", ") : "ทุกชั้นปี"}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {mode === "NONE" || lockedList.length === 0 ? (
                      <span className="text-gray-400">ไม่ล็อกห้อง</span>
                    ) : isRequiredSingleOrAll ? (
                      <div>
                        <span className="inline-block rounded bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                          {mode === "ALL_OF" && lockedList.length > 1 ? "ห้องที่ต้องใช้ (ครบทุกห้อง)" : "ห้องที่ต้องใช้"}
                        </span>
                        <div className="mt-1 text-gray-600">{lockedList.map(r => r.name).join(", ")}</div>
                      </div>
                    ) : (
                      <div>
                        <span className="inline-block rounded bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                          ห้องที่เลือกได้
                        </span>
                        <div className="mt-1 text-gray-600">{lockedList.map(r => r.name).join(", ")}</div>
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 text-center">
                    {s.isCommon ? (
                      <span className="inline-block px-2 py-0.5 bg-amber-50 text-amber-700 rounded text-xs">สามัญ</span>
                    ) : (
                      <span className="inline-block px-2 py-0.5 bg-indigo-50 text-indigo-700 rounded text-xs">แผนก</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-center">
                    <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-gray-50 text-gray-700 text-xs font-medium">
                      {s.periodsPerWeek}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right space-x-2">
                    <button onClick={() => edit(s)} className="text-xs text-indigo-600 hover:underline">แก้ไข</button>
                    <button onClick={() => del(s.id)} className="text-xs text-red-500 hover:underline">ลบ</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
