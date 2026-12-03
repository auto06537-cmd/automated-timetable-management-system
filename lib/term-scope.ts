// โมดูลนี้เลือกภาคเรียนภายใน workspace.
/**
 * Shared helper for resolving which AcademicTerm scope (or legacy null scope)
 * applies to draft timetables, locked slots, replanning, and publications.
 */

export type TermScopeClient = {
  academicTerm?: {
    findFirst: (args: {
      where: { id?: number; workspaceId?: number; isActive?: boolean };
      select: { id: true };
    }) => Promise<{ id: number } | null>;
  };
};

// ตรวจ termId ที่อาจไม่มีค่าและแปลงเป็นเลขจำนวนเต็มที่ใช้ได้
export function parseOptionalTermId(raw: unknown): number | null | undefined | "INVALID" {
  // ยืนยันว่ารายการตารางอยู่ใน workspace และภาคเรียนที่ร้องขอ.
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw === "legacy" || raw === "null") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n <= 0) return "INVALID";
  return n;
}

// เลือกภาคเรียนที่ใช้ดำเนินการภายใน workspace ตามค่าคำขอ
export async function resolveWorkspaceTermId(
  db: TermScopeClient,
  workspaceId: number,
  requestedTermId?: number | null,
): Promise<{ ok: true; termId: number | null } | { ok: false; error: string }> {
  if (requestedTermId === null) {
    return { ok: true, termId: null };
  }

  if (!db.academicTerm?.findFirst) {
    return { ok: true, termId: requestedTermId ?? null };
  }

  if (requestedTermId !== undefined) {
    try {
      const found = await db.academicTerm.findFirst({
        where: { id: requestedTermId, workspaceId },
        select: { id: true },
      });
      if (!found) {
        return { ok: false, error: "ไม่พบภาคเรียนที่ระบุในชุดงานนี้" };
      }
      return { ok: true, termId: found.id };
    } catch {
      return { ok: false, error: "ไม่สามารถตรวจสอบภาคเรียนได้ในขณะนี้" };
    }
  }

  try {
    const active = await db.academicTerm.findFirst({
      where: { workspaceId, isActive: true },
      select: { id: true },
    });
    return { ok: true, termId: active?.id ?? null };
  } catch {
    return { ok: false, error: "ไม่สามารถตรวจสอบภาคเรียนได้ในขณะนี้" };
  }
}
