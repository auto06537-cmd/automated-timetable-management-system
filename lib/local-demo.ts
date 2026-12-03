// โมดูลนี้เตรียม workspace และข้อมูลสำหรับเดโมในเครื่อง.
import type { PrismaClient } from "@prisma/client";

export const LOCAL_DEMO_OWNER_EMAIL = "demo-owner@localhost.test";
export const LOCAL_DEMO_WORKSPACE_NAME = "ชุดงานทดลอง 1/2569 (Demo)";
const LOCAL_DEMO_SUBJECT = "local-demo-owner-only";

// อนุญาต HTTP origin เฉพาะ localhost หรือ loopback สำหรับเดโม.
function parseLoopbackHttpOrigin(rawOrigin?: string): URL | null {
  if (!rawOrigin || !rawOrigin.trim()) return null;
  try {
    const url = new URL(rawOrigin.trim());
    if (url.protocol !== "http:") return null;
    if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return null;
    if (url.pathname !== "/" || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Localhost-only demo login gate.
 * Disabled by default. Requires explicit opt-in via ENABLE_LOCAL_DEMO_MODE=true,
 * a strict loopback HTTP APP_ORIGIN (localhost / 127.0.0.1), and a local SQLite DATABASE_URL.
 * Never enabled on Staging/Production (HTTPS or non-loopback origin).
 */
export function isLocalDemoModeEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.ENABLE_LOCAL_DEMO_MODE?.trim().toLowerCase() !== "true") return false;
  if (!parseLoopbackHttpOrigin(env.APP_ORIGIN)) return false;
  const dbUrl = env.DATABASE_URL?.trim();
  const demoDbUrl = env.LOCAL_DEMO_DATABASE_URL?.trim();
  return Boolean(dbUrl && dbUrl.startsWith("file:") && dbUrl === demoDbUrl);
}

// เตรียม workspace และข้อมูลตัวอย่างสำหรับการใช้งานเดโมในเครื่อง
export async function ensureLocalDemoWorkspace(prisma: PrismaClient): Promise<{
  userId: number;
  workspaceId: number;
}> {
  let user = await prisma.userAccount.findUnique({
    where: { googleSubject: LOCAL_DEMO_SUBJECT },
    select: { id: true, email: true },
  });
  if (user && user.email !== LOCAL_DEMO_OWNER_EMAIL) throw new Error("Demo account identity mismatch");

  if (!user) {
    user = await prisma.userAccount.create({
      data: {
        googleSubject: LOCAL_DEMO_SUBJECT,
        email: LOCAL_DEMO_OWNER_EMAIL,
        displayName: "ผู้ดูแลโหมดทดลอง (Owner)",
        emailVerifiedAt: new Date(),
      },
      select: { id: true, email: true },
    });
  }

  let membership = await prisma.workspaceMember.findFirst({
    where: {
      userId: user.id,
      role: "OWNER",
      workspace: { name: LOCAL_DEMO_WORKSPACE_NAME, archivedAt: null, createdBy: user.id },
    },
    select: { workspaceId: true },
  });

  if (!membership) {
    const createdWorkspace = await prisma.$transaction(async tx => {
      const ws = await tx.workspace.create({
        data: {
          name: LOCAL_DEMO_WORKSPACE_NAME,
          createdBy: user.id,
        },
        select: { id: true },
      });
      await tx.workspaceMember.create({
        data: {
          workspaceId: ws.id,
          userId: user.id,
          role: "OWNER",
        },
      });
      return ws;
    });
    membership = { workspaceId: createdWorkspace.id };
  }

  const workspaceId = membership.workspaceId;

  // Seed realistic sample timetable data once if the demo workspace is still empty
  const existingPeriodCount = await prisma.period.count({ where: { workspaceId } });
  if (existingPeriodCount === 0) {
    await prisma.$transaction(async tx => {
      const periodDefs = [
        { periodNo: 1, startTime: "08:00", endTime: "09:00", isLunch: false },
        { periodNo: 2, startTime: "09:00", endTime: "10:00", isLunch: false },
        { periodNo: 3, startTime: "10:00", endTime: "11:00", isLunch: false },
        { periodNo: 4, startTime: "11:00", endTime: "12:00", isLunch: false },
        { periodNo: 5, startTime: "12:00", endTime: "13:00", isLunch: true },
        { periodNo: 6, startTime: "13:00", endTime: "14:00", isLunch: false },
        { periodNo: 7, startTime: "14:00", endTime: "15:00", isLunch: false },
      ];
      const periods = [];
      for (const p of periodDefs) {
        periods.push(await tx.period.create({ data: { workspaceId, ...p } }));
      }

      const room1 = await tx.room.create({ data: { workspaceId, name: "ห้องบรรยาย 201", capacity: 60 } });
      const room2 = await tx.room.create({ data: { workspaceId, name: "ห้องปฏิบัติการคอมฯ 301", capacity: 40 } });

      const g1 = await tx.classGroup.create({ data: { workspaceId, name: "ปวช.1/1", year: 1, pairKey: "1A" } });
      const g2 = await tx.classGroup.create({ data: { workspaceId, name: "ปวช.1/2", year: 1, pairKey: "1A" } });

      const t1 = await tx.teacher.create({ data: { workspaceId, code: "DEMO-T1", name: "ครูสมชาย (ทดลอง)" } });
      const t2 = await tx.teacher.create({ data: { workspaceId, code: "DEMO-T2", name: "ครูสมหญิง (ทดลอง)" } });

      const s1 = await tx.subject.create({
        data: { workspaceId, code: "20000-1101", name: "ภาษาไทยพื้นฐาน", periodsPerWeek: 2, isCommon: true, pairedMode: "SHARED_ROOM" },
      });
      const s2 = await tx.subject.create({
        data: { workspaceId, code: "21901-1001", name: "พื้นฐานการเขียนโปรแกรม", periodsPerWeek: 1, isCommon: false },
      });
      const s3 = await tx.subject.create({
        data: { workspaceId, code: "21901-1002", name: "ระบบเครือข่ายเบื้องต้น", periodsPerWeek: 1, isCommon: false },
      });

      await tx.teacherSubject.createMany({
        data: [
          { workspaceId, teacherId: t1.id, subjectId: s1.id },
          { workspaceId, teacherId: t1.id, subjectId: s2.id },
          { workspaceId, teacherId: t2.id, subjectId: s3.id },
        ],
      });

      const sched1 = await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 1, periodId: periods[0].id, classGroupId: g1.id, subjectId: s1.id, roomId: room1.id, teacherId: t1.id },
      });
      await tx.scheduleGroup.create({
        data: { workspaceId, scheduleId: sched1.id, classGroupId: g2.id, dayOfWeek: 1, periodId: periods[0].id },
      });

      await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 1, periodId: periods[1].id, classGroupId: g1.id, subjectId: s2.id, roomId: room2.id, teacherId: t1.id },
      });

      await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 1, periodId: periods[2].id, classGroupId: g2.id, subjectId: s2.id, roomId: room2.id, teacherId: t1.id },
      });

      await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 2, periodId: periods[0].id, classGroupId: g1.id, subjectId: s3.id, roomId: room2.id, teacherId: t2.id },
      });

      await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 2, periodId: periods[1].id, classGroupId: g2.id, subjectId: s3.id, roomId: room2.id, teacherId: t2.id },
      });

      const sched6 = await tx.schedule.create({
        data: { workspaceId, dayOfWeek: 3, periodId: periods[0].id, classGroupId: g1.id, subjectId: s1.id, roomId: room1.id, teacherId: t1.id },
      });
      await tx.scheduleGroup.create({
        data: { workspaceId, scheduleId: sched6.id, classGroupId: g2.id, dayOfWeek: 3, periodId: periods[0].id },
      });
    });
  }

  return { userId: user.id, workspaceId };
}
