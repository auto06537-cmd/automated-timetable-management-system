// โมดูลนี้เตรียม query ที่จำกัดข้อมูลตาม workspace.
import { prisma as rootPrisma } from "./prisma";

export const LEGACY_WORKSPACE_ID = 1;

const scopedModels = new Set([
  "Subject", "Room", "ClassGroup", "Period", "Teacher", "TeacherSubject",
  "TeacherBusy", "Schedule", "ScheduleGroup", "LockedSlot", "ClassGroupSubject", "SubjectYear",
  "SubjectRoomRule", "AcademicTerm", "SubjectOffering", "TermPublication",
]);
const whereOperations = new Set([
  "findMany", "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow",
  "count", "aggregate", "groupBy", "update", "updateMany", "delete", "deleteMany", "upsert",
]);
const createOperations = new Set(["create", "createMany"]);
type Fields = Record<string, unknown>;

// บังคับ workspaceId และเงื่อนไขการเขียนให้ query อยู่ในขอบเขต workspace.
function scopedWrite(data: Fields, workspaceId: number): Fields {
  if (Object.values(data).some(value => value !== null && typeof value === "object" && !(value instanceof Date))) {
    throw new Error("Nested workspace writes require an explicit scoped operation");
  }
  return { ...data, workspaceId };
}

// ครอบ Prisma ให้ query ของ model ที่กำหนดถูกกรองหรือเติม workspaceId เพื่อแยกข้อมูลระหว่างชุดงาน
export function workspacePrisma(workspaceId: number) {
  if (!Number.isSafeInteger(workspaceId) || workspaceId < 1) throw new Error("Invalid workspace");
  return rootPrisma.$extends({
    query: {
      // ช่วยประมวลผล $allOperations เพื่อให้โมดูลตรวจหรือบันทึกข้อมูลได้.
      $allOperations({ model, operation, args, query }) {
        if (!model || !scopedModels.has(model)) throw new Error("Outside workspace data scope");
        const scoped = { ...args } as typeof args & { where?: Fields; data?: Fields | Fields[]; create?: Fields; update?: Fields };
        if (whereOperations.has(operation)) {
          scoped.where = { ...scoped.where, workspaceId };
        } else if (!createOperations.has(operation)) {
          throw new Error("Unsupported workspace operation");
        }
        if (scoped.data) {
          scoped.data = Array.isArray(scoped.data)
            ? scoped.data.map((row: Fields) => scopedWrite(row, workspaceId))
            : scopedWrite(scoped.data, workspaceId);
        }
        if (scoped.create) scoped.create = scopedWrite(scoped.create, workspaceId);
        if (scoped.update) scoped.update = scopedWrite(scoped.update, workspaceId);
        return query(scoped);
      },
    },
  });
}

// Legacy Admin sessions can access only the existing workspace during the transition.
export const prisma = workspacePrisma(LEGACY_WORKSPACE_ID);

export type WorkspaceQueries = Pick<ReturnType<typeof workspacePrisma>,
  "subject" | "room" | "classGroup" | "period" | "teacher" | "teacherSubject" |
  "teacherBusy" | "schedule" | "scheduleGroup" | "lockedSlot" | "classGroupSubject" | "subjectYear" |
  "subjectRoomRule" | "academicTerm" | "subjectOffering" | "termPublication">;