"use client";
// React component PublishedTimetableClient; the component comment describes its UI and user interactions.

import { useEffect, useMemo, useRef, useState } from "react";
import PublicationEntriesTable, { type PublicationEntry } from "./PublicationEntriesTable";
import {
  evaluatePrintVersionStatus,
  extractSnapshotGroups,
  filterSnapshotEntries,
  type PrintVersionCheckResult,
} from "@/lib/published-print";
import { workspaceFetch } from "@/lib/workspace-fetch";

type PublishedResponse = {
  published: boolean;
  version: {
    id?: number;
    versionNo: number;
    publishedAt: string;
    changeSummary?: string | null;
  } | null;
  entries?: PublicationEntry[];
  schedules?: PublicationEntry[];
};

type TermOption = {
  id: number;
  academicYear: number;
  termNo: number;
  label: string;
  isActive: boolean;
};

// แสดงตารางเรียนฉบับเผยแพร่และจัดการตัวกรองบนหน้าเว็บ
export default function PublishedTimetableClient({
  teacherOnly,
  workspaceName = "",
}: {
  teacherOnly: boolean;
  workspaceName?: string;
}) {
  const [terms, setTerms] = useState<TermOption[]>([]);
  const [selectedTermId, setSelectedTermId] = useState<string>("");
  const [state, setState] = useState<PublishedResponse | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selectedGroupKey, setSelectedGroupKey] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [checkingPrint, setCheckingPrint] = useState(false);
  const [printStatus, setPrintStatus] = useState<PrintVersionCheckResult | null>(null);
  const [printError, setPrintError] = useState("");
  const downloadRequest = useRef<AbortController | null>(null);
  const printCheckRequest = useRef<AbortController | null>(null);

  useEffect(() => () => {
    downloadRequest.current?.abort();
    printCheckRequest.current?.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    workspaceFetch("/api/terms", { signal: controller.signal })
      .then(async res => {
        const body = await res.json().catch(() => null);
        if (!controller.signal.aborted && res.ok && body && Array.isArray(body.terms)) {
          setTerms(body.terms);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const basePath = teacherOnly ? "/api/teacher/published-schedule" : "/api/published-timetable";
    const path = selectedTermId ? `${basePath}?termId=${encodeURIComponent(selectedTermId)}` : basePath;
    void (async () => {
      try {
        const response = await workspaceFetch(path, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "ไม่สามารถอ่านฉบับเผยแพร่ได้");
        if (!controller.signal.aborted) {
          setState(body);
          setPrintStatus(null);
          setPrintError("");
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : "ไม่สามารถอ่านฉบับเผยแพร่ได้");
        }
      }
    })();
    return () => controller.abort();
  }, [teacherOnly, attempt, selectedTermId]);

  const rawEntries = useMemo(
    () => (teacherOnly ? state?.schedules : state?.entries) ?? [],
    [state, teacherOnly],
  );
  const snapshotGroups = useMemo(
    () => (teacherOnly ? [] : extractSnapshotGroups(rawEntries)),
    [rawEntries, teacherOnly],
  );
  const selectedGroup = useMemo(
    () => snapshotGroups.find(g => g.key === selectedGroupKey) ?? null,
    [snapshotGroups, selectedGroupKey],
  );
  const visibleEntries = useMemo(
    () => (teacherOnly ? rawEntries : filterSnapshotEntries(rawEntries, selectedGroupKey)),
    [rawEntries, selectedGroupKey, teacherOnly],
  );

  const teacherLabel = teacherOnly ? (rawEntries[0]?.teacherName ?? "") : "";
  const scopeLabel = teacherOnly
    ? (teacherLabel ? `เฉพาะตารางสอนของ ${teacherLabel}` : "เฉพาะตารางสอนของฉัน")
    : (selectedGroup ? `กลุ่มเรียน ${selectedGroup.name}` : "ทุกกลุ่มเรียนในชุดงาน");

  // จัดการ reloadTimetable ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  function reloadTimetable() {
    setState(null);
    setError("");
    setDownloadError("");
    setPrintStatus(null);
    setPrintError("");
    setSelectedGroupKey("");
    setAttempt(value => value + 1);
  }

  // จัดการ downloadExcel ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function downloadExcel() {
    if (!state?.version || downloadRequest.current) return;
    const basePath = teacherOnly ? "/api/teacher/published-schedule/export" : "/api/published-timetable/export";
    const query = !teacherOnly && selectedGroup?.classGroupId
      ? `?classGroupId=${encodeURIComponent(String(selectedGroup.classGroupId))}`
      : "";
    const path = basePath + query;
    const prefix = teacherOnly ? "teacher-schedule" : "published-timetable";
    const filename = prefix + "-v" + state.version.versionNo + ".xlsx";
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownloading(true);
    setDownloadError("");
    try {
      const response = await workspaceFetch(path, { signal: controller.signal });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error ?? "ดาวน์โหลดตารางไม่ได้ กรุณาลองใหม่");
      }
      if (!response.headers.get("content-disposition")?.includes('filename="' + filename + '"')) {
        throw new Error("ฉบับเผยแพร่เปลี่ยนแล้ว กรุณาโหลดตารางใหม่ก่อนดาวน์โหลด");
      }
      if (response.headers.get("content-type")?.split(";")[0] !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
        throw new Error("ระบบไม่ได้รับไฟล์ Excel กรุณาลองใหม่");
      }
      const file = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const download = document.createElement("a");
      download.href = url;
      download.download = filename;
      document.body.append(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setDownloadError(cause instanceof Error ? cause.message : "ดาวน์โหลดตารางไม่ได้");
      }
    } finally {
      if (downloadRequest.current === controller) downloadRequest.current = null;
      if (!controller.signal.aborted) setDownloading(false);
    }
  }

  // จัดการ handlePrintClick ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  async function handlePrintClick() {
    if (!state?.version || checkingPrint) return;
    const path = teacherOnly ? "/api/teacher/published-schedule" : "/api/published-timetable";
    const controller = new AbortController();
    printCheckRequest.current?.abort();
    printCheckRequest.current = controller;
    setCheckingPrint(true);
    setPrintError("");
    try {
      const response = await workspaceFetch(path, { signal: controller.signal });
      const latest = await response.json().catch(() => null);
      if (!response.ok || !latest) {
        throw new Error(latest?.error ?? "ตรวจสอบฉบับเผยแพร่ล่าสุดไม่สำเร็จ");
      }
      if (controller.signal.aborted) return;
      const check = evaluatePrintVersionStatus(state.version.versionNo, latest);
      setPrintStatus(check);
      if (check.state === "CURRENT") {
        window.setTimeout(() => window.print(), 50);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setPrintError(
          cause instanceof Error
            ? `${cause.message} — หน้าจอกำลังแสดงฉบับที่ ${state.version.versionNo}`
            : `ตรวจสอบฉบับล่าสุดไม่สำเร็จ — หน้าจอกำลังแสดงฉบับที่ ${state.version.versionNo}`,
        );
      }
    } finally {
      if (printCheckRequest.current === controller) printCheckRequest.current = null;
      if (!controller.signal.aborted) setCheckingPrint(false);
    }
  }

  // จัดการ printLoadedVersionAnyway ของคอมโพเนนต์และอัปเดตการแสดงผลตาม state.
  function printLoadedVersionAnyway() {
    if (!state?.version) return;
    window.print();
  }

  return (
    <section className="published-print-sheet space-y-4">
      <div className="print:hidden flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {teacherOnly ? "ตารางสอนของฉัน" : "ตารางฉบับเผยแพร่"}
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">
            {teacherOnly
              ? "แสดงเฉพาะคาบสอนของคุณจากฉบับที่เผยแพร่ล่าสุด พร้อมดาวน์โหลด Excel หรือพิมพ์ PDF"
              : "ตรวจสอบตารางฉบับที่เผยแพร่ล่าสุด กรองตามกลุ่มเรียน และส่งออกเป็น Excel หรือ PDF"}
          </p>
        </div>
      </div>

      {error ? (
        <div className="print:hidden space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-4">
          <p role="alert" className="text-sm font-medium text-rose-800">{error}</p>
          <button
            type="button"
            className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            onClick={reloadTimetable}
          >
            ลองโหลดใหม่อีกครั้ง
          </button>
        </div>
      ) : !state ? (
        <p role="status" className="print:hidden rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
          กำลังโหลดตารางฉบับเผยแพร่…
        </p>
      ) : !state.published || !state.version ? (
        <div role="status" className="print:hidden rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-700">
          <p className="font-semibold text-slate-900">ชุดงานนี้ยังไม่มีตารางเผยแพร่</p>
          <p className="mt-1 text-xs text-slate-500">
            กรุณารอผู้ดูแลชุดงานเผยแพร่ตารางเรียน แล้วกดรีเฟรชหน้านี้เพื่อตรวจสอบอีกครั้ง
          </p>
        </div>
      ) : (
        <>
          {/* แถบควบคุมบนหน้าจอ (ซ่อนตอนพิมพ์) */}
          <div className="print:hidden flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-emerald-200 bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                  ฉบับใช้งานที่ {state.version.versionNo}
                </span>
                {workspaceName && (
                  <span className="text-sm font-semibold text-slate-900">{workspaceName}</span>
                )}
              </div>
              <p className="text-xs text-slate-600">
                เผยแพร่เมื่อ {new Date(state.version.publishedAt).toLocaleString("th-TH")} · {scopeLabel} ·{" "}
                <span className="font-semibold text-slate-800">{visibleEntries.length} คาบ</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {terms.length > 0 && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <span>ภาคเรียน</span>
                  <select
                    aria-label="เลือกภาคเรียน"
                    value={selectedTermId}
                    onChange={e => { setState(null); setError(""); setSelectedTermId(e.target.value); }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="">ฉบับล่าสุดของชุดงาน</option>
                    {terms.map(t => (
                      <option key={t.id} value={String(t.id)}>{t.label}</option>
                    ))}
                  </select>
                </label>
              )}

              {!teacherOnly && snapshotGroups.length > 0 && (
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <span>กลุ่มเรียน</span>
                  <select
                    aria-label="กรองกลุ่มเรียน"
                    value={selectedGroupKey}
                    onChange={e => setSelectedGroupKey(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="">ทุกกลุ่มเรียน</option>
                    {snapshotGroups.map(group => (
                      <option key={group.key} value={group.key}>{group.name}</option>
                    ))}
                  </select>
                </label>
              )}

              <button
                type="button"
                disabled={checkingPrint}
                onClick={() => void handlePrintClick()}
                className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-slate-900 disabled:opacity-50"
              >
                {checkingPrint ? "กำลังตรวจฉบับล่าสุด…" : "🖨️ พิมพ์ / บันทึก PDF"}
              </button>

              <button
                type="button"
                disabled={downloading}
                onClick={() => void downloadExcel()}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                {downloading ? "กำลังเตรียมไฟล์…" : "📥 ดาวน์โหลด Excel"}
              </button>
            </div>
          </div>

          {/* แจ้งเตือนเมื่อฉบับเผยแพร่เปลี่ยนระหว่างเปิดหน้ากับกดพิมพ์ */}
          {printStatus && printStatus.state !== "CURRENT" && (
            <div role="alert" className="print:hidden flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              <p className="font-medium">{printStatus.message}</p>
              <div className="flex flex-wrap items-center gap-2">
                {printStatus.state === "VERSION_CHANGED" && (
                  <button
                    type="button"
                    onClick={reloadTimetable}
                    className="rounded-md bg-amber-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800"
                  >
                    โหลดฉบับที่ {printStatus.latestVersionNo} ล่าสุด
                  </button>
                )}
                <button
                  type="button"
                  onClick={printLoadedVersionAnyway}
                  className="rounded-md border border-amber-700 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  พิมพ์ฉบับที่ {printStatus.loadedVersionNo} ที่เปิดอยู่นี้
                </button>
              </div>
            </div>
          )}

          {printStatus && printStatus.state === "CURRENT" && (
            <p role="status" className="print:hidden rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              {printStatus.message}
            </p>
          )}

          {printError && (
            <div role="alert" className="print:hidden flex flex-wrap items-center justify-between gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
              <p>{printError}</p>
              <button type="button" onClick={printLoadedVersionAnyway} className="font-medium underline">
                พิมพ์ฉบับที่ {state.version.versionNo} ที่เปิดอยู่นี้
              </button>
            </div>
          )}

          {downloadError && (
            <div className="print:hidden flex flex-wrap items-center gap-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">
              <p role="alert">{downloadError}</p>
              <button type="button" onClick={reloadTimetable} className="font-medium underline">โหลดตารางใหม่</button>
            </div>
          )}

          {/* หัวกระดาษสำหรับพิมพ์ / บันทึก PDF (แสดงเฉพาะตอนพิมพ์) */}
          <header className="hidden print:block mb-3 border-b-2 border-gray-800 pb-2">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h1 className="text-lg font-bold text-gray-900">
                  {teacherOnly ? "ตารางสอนประจำตัวครู (ฉบับเผยแพร่)" : "ตารางเรียนฉบับเผยแพร่"}
                </h1>
                <p className="text-xs text-gray-800">
                  {workspaceName ? `ชุดงาน: ${workspaceName} · ` : ""}{scopeLabel} · จำนวนทั้งหมด {visibleEntries.length} คาบ
                </p>
                {state.version.changeSummary && (
                  <p className="text-xs text-gray-700">หมายเหตุฉบับ: {state.version.changeSummary}</p>
                )}
              </div>
              <div className="text-right text-xs text-gray-900">
                <p className="font-bold">ฉบับที่ {state.version.versionNo}</p>
                <p>เผยแพร่เมื่อ {new Date(state.version.publishedAt).toLocaleString("th-TH")}</p>
                {printStatus?.state === "VERSION_CHANGED" && (
                  <p className="font-bold">
                    กำลังพิมพ์ฉบับที่ {printStatus.loadedVersionNo} (มีฉบับที่ {printStatus.latestVersionNo} เผยแพร่ใหม่กว่า)
                  </p>
                )}
              </div>
            </div>
          </header>

          <PublicationEntriesTable
            entries={visibleEntries}
            empty={teacherOnly ? "ฉบับนี้ยังไม่มีคาบสอนของคุณ" : "ฉบับนี้ยังไม่มีคาบเรียน"}
          />

          <footer className="hidden print:flex mt-3 justify-between border-t border-gray-400 pt-1 text-[9pt] text-gray-700">
            <span>เอกสารพิมพ์จากข้อมูลฉบับเผยแพร่ ฉบับที่ {state.version.versionNo} (snapshot คงที่)</span>
            <span>{scopeLabel}</span>
          </footer>
        </>
      )}

      <style jsx global>{`
        @media print {
          @page {
            size: A4 landscape;
            margin: 10mm;
          }
        }
      `}</style>
    </section>
  );
}
