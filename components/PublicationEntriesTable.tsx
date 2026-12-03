// React component PublicationEntriesTable; the component comment describes its UI and user interactions.
import { formatEntryGroupsLabel, thaiWeekday } from "@/lib/published-print";

export type PublicationEntry = {
  id: number;
  dayOfWeek: number;
  periodNo: number;
  startTime: string;
  endTime: string;
  subjectCode: string;
  subjectName: string;
  roomName: string;
  teacherName: string | null;
  primaryClassGroupName?: string;
  groups: { groupOrder: number; classGroupId?: number | null; classGroupName: string }[];
};

// แสดงรายการคาบในรุ่นเผยแพร่ในรูปแบบตาราง
export default function PublicationEntriesTable({ entries, empty }: { entries: PublicationEntry[]; empty: string }) {
  // จัดรูป snapshot เป็นแถวตารางเพื่อให้ตรวจทานก่อนเผยแพร่.
  if (!entries.length) {
    return (
      <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-600">
        {empty}
      </p>
    );
  }
  return (
    <div className="space-y-1.5">
      <p className="print:hidden text-xs text-slate-500 md:hidden">
        เลื่อนตารางไปทางขวาเพื่อดูกลุ่มเรียน ห้อง และครูผู้สอน →
      </p>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs print:overflow-visible print:rounded-none print:border-0 print:shadow-none">
        <table className="published-print-table w-full min-w-[42rem] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700">
            <tr>
              <th scope="col" className="w-[18%] px-3.5 py-3">วันและเวลา</th>
              <th scope="col" className="w-[28%] px-3.5 py-3">รายวิชา</th>
              <th scope="col" className="w-[23%] px-3.5 py-3">กลุ่มเรียน</th>
              <th scope="col" className="w-[14%] px-3.5 py-3">ห้อง</th>
              <th scope="col" className="w-[17%] px-3.5 py-3">ครูผู้สอน</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {entries.map(entry => {
              const isShared = entry.groups.length > 1;
              return (
                <tr key={entry.id} className="hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-3.5 py-3 print:whitespace-normal">
                    <p className="font-semibold text-slate-900">{thaiWeekday(entry.dayOfWeek)} · คาบ {entry.periodNo}</p>
                    <p className="text-xs text-slate-500">{entry.startTime}–{entry.endTime}</p>
                  </td>
                  <td className="break-words px-3.5 py-3">
                    <p className="font-semibold text-slate-900">{entry.subjectName}</p>
                    <span className="block text-xs text-slate-500">{entry.subjectCode}</span>
                  </td>
                  <td className="break-words px-3.5 py-3">
                    <p className="text-slate-800">{formatEntryGroupsLabel(entry)}</p>
                    {isShared && (
                      <span className="print:hidden mt-1 inline-block rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-800">
                        คาบร่วม {entry.groups.length} กลุ่ม
                      </span>
                    )}
                  </td>
                  <td className="break-words px-3.5 py-3 font-medium text-slate-800">{entry.roomName}</td>
                  <td className="break-words px-3.5 py-3 text-slate-700">{entry.teacherName ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
