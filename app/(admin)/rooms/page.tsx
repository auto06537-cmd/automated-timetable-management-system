"use client";
// หน้าจัดการ rooms; page function ด้านล่างอธิบายข้อมูลที่โหลดและแสดง.
import { workspaceFetch } from "@/lib/workspace-fetch";
import { useEffect, useState } from "react";

type RoomSubjectLockMode = "NONE" | "ALLOW_ANY" | "REQUIRE_ALL";

interface SubjectOption {
  id: number;
  code: string;
  name: string;
}

interface Room {
  id: number;
  name: string;
  capacity: number;
  subjectLockMode?: RoomSubjectLockMode;
  allowedSubjectIds?: number[];
  allowedSubjects?: SubjectOption[];
}

const ROOM_SUBJECT_LOCK_OPTIONS: Array<{ value: RoomSubjectLockMode; title: string; description: string }> = [
  {
    value: "NONE",
    title: "เปิดให้ทุกวิชาใช้ได้",
    description: "ไม่สงวนห้อง วิชาใดก็ได้สามารถใช้ห้องนี้ได้ (ยกเว้นวิชาที่ถูกล็อกไปห้องอื่น)",
  },
  {
    value: "ALLOW_ANY",
    title: "ห้องที่อนุญาต (เฉพาะวิชาที่กำหนด)",
    description: "สงวนห้องให้ใช้ได้เฉพาะรายวิชาที่เลือกไว้เท่านั้น วิชาอื่นไม่สามารถใช้ห้องนี้ได้",
  },
  {
    value: "REQUIRE_ALL",
    title: "ห้องที่ต้องใช้ (สงวนและต้องใช้ครบทุกวิชา)",
    description: "อนุญาตเฉพาะรายวิชาที่เลือก และทุกวิชาในรายการที่มีคาบเรียนต้องใช้ห้องนี้อย่างน้อย 1 คาบ",
  },
];

// แสดงและจัดการข้อมูลห้องเรียนใน workspace ปัจจุบัน
export default function RoomsPage() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [subjects, setSubjects] = useState<SubjectOption[]>([]);
  const [form, setForm] = useState({ name: "", capacity: "40" });
  const [subjectLockMode, setSubjectLockMode] = useState<RoomSubjectLockMode>("NONE");
  const [allowedSubjectIds, setAllowedSubjectIds] = useState<number[]>([]);
  const [editId, setEditId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [loadError, setLoadError] = useState("");

  // โหลดข้อมูลจาก API แล้วอัปเดต state ของหน้าจอตามผลตอบกลับ.
  const load = async () => {
    setLoadError("");
    try {
      const [roomRes, subjectRes] = await Promise.all([
        workspaceFetch("/api/rooms"),
        workspaceFetch("/api/subjects"),
      ]);
      const data = await roomRes.json().catch(() => null);
      if (!roomRes.ok || !Array.isArray(data)) {
        throw new Error(data && typeof data.error === "string" ? data.error : "ไม่สามารถโหลดข้อมูลห้องเรียนได้");
      }
      setRooms(data);
      const subjectData = await subjectRes.json().catch(() => null);
      if (subjectRes.ok && Array.isArray(subjectData)) {
        setSubjects(subjectData);
      }
    } catch (err) {
      setRooms([]);
      setLoadError(err instanceof Error && err.message ? err.message : "ไม่สามารถโหลดข้อมูลห้องเรียนได้");
    }
  };
  useEffect(() => { void load(); }, []);

  // จัดการ resetForm ของหน้าผู้ดูแลและอัปเดต state ที่เกี่ยวข้อง.
  const resetForm = () => {
    setForm({ name: "", capacity: "40" });
    setSubjectLockMode("NONE");
    setAllowedSubjectIds([]);
    setEditId(null);
    setSaveError("");
  };

  // สลับสถานะการเลือกรายวิชาหรือห้องในฟอร์ม.
  const toggleSubject = (subjectId: number, checked: boolean) => {
    setAllowedSubjectIds(prev => (checked ? [...new Set([...prev, subjectId])] : prev.filter(id => id !== subjectId)));
  };

  // ตรวจข้อมูลฟอร์มแล้วบันทึกรายการผ่าน API จากนั้นปรับข้อมูลที่แสดง.
  const save = async () => {
    setLoading(true);
    setSaveError("");
    try {
      if (subjectLockMode !== "NONE" && allowedSubjectIds.length === 0) {
        throw new Error("กรุณาเลือกอย่างน้อย 1 รายวิชาสำหรับโหมดสงวนห้องที่เลือก");
      }
      const method = editId ? "PUT" : "POST";
      const url = editId ? `/api/rooms/${editId}` : "/api/rooms";
      const response = await workspaceFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          capacity: Number(form.capacity),
          subjectLockMode,
          allowedSubjectIds: subjectLockMode === "NONE" ? [] : allowedSubjectIds,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "บันทึกข้อมูลห้องเรียนไม่ได้");
      }
      resetForm();
      void load();
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : "บันทึกข้อมูลห้องเรียนไม่ได้");
    } finally {
      setLoading(false);
    }
  };

  // ลบรายการที่เลือกผ่าน API และโหลดรายการใหม่หลังทำสำเร็จ.
  const del = async (id: number) => {
    if (!confirm("ลบห้องเรียนนี้?")) return;
    setDeleteError("");
    try {
      const response = await workspaceFetch(`/api/rooms/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "ลบห้องเรียนไม่ได้");
      }
      void load();
    } catch (error) {
      setDeleteError(error instanceof Error && error.message ? error.message : "ลบห้องเรียนไม่ได้");
    }
  };

  // จัดการ edit ของหน้าผู้ดูแลและอัปเดต state ที่เกี่ยวข้อง.
  const edit = (r: Room) => {
    setEditId(r.id);
    setForm({ name: r.name, capacity: String(r.capacity) });
    setSubjectLockMode(r.subjectLockMode ?? "NONE");
    setAllowedSubjectIds(r.allowedSubjectIds ?? []);
    setSaveError("");
  };

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-800">ห้องเรียน</h1>
        <p className="text-gray-500 text-sm mt-1">ห้องเรียนฟิสิคอลที่ใช้จัดตาราง และกำหนดสิทธิ์การสงวนห้องตามรายวิชา</p>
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

      <div className="bg-white rounded-xl border border-gray-100 p-5 mb-6">
        <h2 className="font-medium text-gray-700 mb-4">{editId ? "แก้ไขห้องเรียน" : "เพิ่มห้องเรียน"}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-gray-500 mb-1 block">ชื่อห้อง</label>
            <input className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
              placeholder="เช่น ห้อง 101, Lab 1"
              value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">ความจุ (คน)</label>
            <input type="number" min={1} className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
              value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} />
          </div>
        </div>

        {/* กฎสงวนห้องฝั่งห้องเรียน */}
        <fieldset className="mt-4 rounded-xl border border-gray-200 bg-gray-50/70 p-4" disabled={loading}>
          <legend className="px-1 text-sm font-medium text-gray-800">กฎสงวนห้องเรียน (ห้อง → รายวิชาที่อนุญาต)</legend>
          <p className="mb-3 text-xs text-gray-600">
            กฎนี้เป็นค่าถาวรของห้องเรียนและมีผลกับทุกภาคเรียนในชุดงานนี้
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {ROOM_SUBJECT_LOCK_OPTIONS.map(option => (
              <label
                key={option.value}
                className={`cursor-pointer rounded-lg border p-3 text-xs transition-colors ${
                  subjectLockMode === option.value
                    ? "border-indigo-500 bg-indigo-50 text-indigo-900"
                    : "border-gray-200 bg-white text-gray-700 hover:border-indigo-200"
                }`}
              >
                <div className="flex items-center gap-2 font-medium">
                  <input
                    type="radio"
                    name="roomSubjectLockMode"
                    value={option.value}
                    checked={subjectLockMode === option.value}
                    onChange={() => {
                      setSubjectLockMode(option.value);
                      if (option.value === "NONE") setAllowedSubjectIds([]);
                    }}
                  />
                  <span>{option.title}</span>
                </div>
                <p className="mt-1 pl-5 text-[11px] opacity-80">{option.description}</p>
              </label>
            ))}
          </div>

          {subjectLockMode !== "NONE" && (
            <div className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
              <div className="mb-2 text-xs font-medium text-gray-700">
                {subjectLockMode === "REQUIRE_ALL"
                  ? "เลือกรายวิชาที่อนุญาตและต้องใช้ห้องนี้ครบทุกวิชา"
                  : "เลือกรายวิชาที่อนุญาตให้ใช้ห้องนี้"}
              </div>
              {subjects.length === 0 ? (
                <p className="text-xs text-gray-400">ยังไม่มีรายวิชาในชุดงานนี้ กรุณาเพิ่มรายวิชาก่อน</p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                  {subjects.map(subject => (
                    <label key={subject.id} className="flex items-center gap-2 rounded-md border border-gray-100 px-2.5 py-1.5 text-xs hover:bg-gray-50">
                      <input
                        type="checkbox"
                        checked={allowedSubjectIds.includes(subject.id)}
                        onChange={(e) => toggleSubject(subject.id, e.target.checked)}
                      />
                      <span className="font-mono text-[11px] text-indigo-600">{subject.code}</span>
                      <span className="truncate">{subject.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </fieldset>

        <div className="flex gap-2 mt-4">
          <button onClick={save} disabled={loading || !form.name.trim()}
            className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg hover:bg-indigo-700 disabled:opacity-40 transition-colors">
            {loading ? "กำลังบันทึก..." : editId ? "บันทึก" : "เพิ่มห้อง"}
          </button>
          {editId && (
            <button onClick={resetForm}
              className="px-4 py-2 border border-gray-200 text-gray-600 text-sm rounded-lg hover:bg-gray-50">
              ยกเลิก
            </button>
          )}
        </div>
      </div>

      <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-100">
              <th className="text-left px-5 py-3 text-gray-500 font-medium">ชื่อห้อง</th>
              <th className="text-center px-5 py-3 text-gray-500 font-medium">ความจุ</th>
              <th className="text-left px-5 py-3 text-gray-500 font-medium">กฎสงวนห้อง</th>
              <th className="text-right px-5 py-3 text-gray-500 font-medium">จัดการ</th>
            </tr>
          </thead>
          <tbody>
            {rooms.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-gray-400">ยังไม่มีห้องเรียน</td></tr>}
            {rooms.map((r) => {
              const mode = r.subjectLockMode ?? "NONE";
              const allowedList = r.allowedSubjects ?? [];
              return (
                <tr key={r.id} className="border-b border-gray-50 hover:bg-gray-50">
                  <td className="px-5 py-3 text-gray-800">{r.name}</td>
                  <td className="px-5 py-3 text-center text-gray-600">{r.capacity} คน</td>
                  <td className="px-5 py-3 text-xs">
                    {mode === "NONE" || allowedList.length === 0 ? (
                      <span className="text-gray-400">เปิดให้ทุกวิชา</span>
                    ) : mode === "REQUIRE_ALL" ? (
                      <div>
                        <span className="inline-block rounded bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                          ห้องที่ต้องใช้ (ครบทุกวิชา)
                        </span>
                        <div className="mt-1 text-gray-600">
                          {allowedList.map(s => `${s.code} ${s.name}`).join(", ")}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <span className="inline-block rounded bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                          ห้องที่อนุญาต
                        </span>
                        <div className="mt-1 text-gray-600">
                          {allowedList.map(s => `${s.code} ${s.name}`).join(", ")}
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right space-x-2">
                    <button onClick={() => edit(r)} className="text-xs text-indigo-600 hover:underline">แก้ไข</button>
                    <button onClick={() => del(r.id)} className="text-xs text-red-500 hover:underline">ลบ</button>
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
