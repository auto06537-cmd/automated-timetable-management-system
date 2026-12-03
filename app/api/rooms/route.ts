// API endpoint /rooms; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseRoomSubjectLockInput, summarizeRoomSubjectRule } from "@/lib/room-rules";
import { NextRequest, NextResponse } from "next/server";
import { isObject, positiveInt } from "../schedules/data";

export const dynamic = "force-dynamic";

// อ่านรายชื่อห้องเรียนของ workspace สำหรับหน้าจัดการและจัดตาราง
export async function GET(req: NextRequest) {
  // อ่านหรือสร้างรายการห้องเรียนภายใน workspace.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const rooms = await prisma.room.findMany({
    orderBy: { name: "asc" },
    include: {
      roomRules: {
        where: { ownerType: "ROOM" },
        select: {
          ownerType: true,
          mode: true,
          subjectId: true,
          roomId: true,
          subject: { select: { id: true, code: true, name: true } },
        },
        orderBy: { subjectId: "asc" },
      },
    },
  });
  return NextResponse.json(rooms.map(room => {
    const summary = summarizeRoomSubjectRule(room.id, room.roomRules);
    return {
      ...room,
      subjectLockMode: summary.mode,
      allowedSubjectIds: summary.subjectIds,
      allowedSubjects: room.roomRules.map(rule => rule.subject),
    };
  }));
}

// ตรวจข้อมูลห้องและเพิ่มห้องเรียนใหม่
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  try {
    const body: unknown = await req.json().catch(() => null);
    if (!isObject(body) || typeof body.name !== "string" || !body.name.trim()) {
      return NextResponse.json({ error: "ต้องระบุชื่อห้อง" }, { status: 400 });
    }
    const capacity = body.capacity === undefined || body.capacity === "" ? 40 : positiveInt(body.capacity);
    if (!capacity) {
      return NextResponse.json({ error: "ความจุห้องต้องเป็นจำนวนเต็มบวก" }, { status: 400 });
    }
    const subjectLock = parseRoomSubjectLockInput(body);
    if (subjectLock.provided && !subjectLock.ok) {
      return NextResponse.json({ error: subjectLock.error }, { status: 400 });
    }

    return await prisma.$transaction(async tx => {
      if (subjectLock.provided && subjectLock.ok && subjectLock.subjectIds.length > 0) {
        const subjects = await tx.subject.findMany({
          where: { id: { in: subjectLock.subjectIds } },
          select: { id: true },
        });
        if (subjects.length !== subjectLock.subjectIds.length) {
          return NextResponse.json({ error: "พบรายวิชาที่ไม่มีอยู่ในชุดงานนี้" }, { status: 400 });
        }
      }
      const room = await tx.room.create({
        data: { name: (body.name as string).trim(), capacity },
      });
      if (subjectLock.provided && subjectLock.ok && subjectLock.mode !== "NONE" && subjectLock.subjectIds.length > 0) {
        await tx.subjectRoomRule.createMany({
          data: subjectLock.subjectIds.map(subjectId => ({
            ownerType: "ROOM",
            mode: subjectLock.mode,
            subjectId,
            roomId: room.id,
          })),
        });
      }
      return NextResponse.json(
        {
          ...room,
          subjectLockMode: subjectLock.provided && subjectLock.ok ? subjectLock.mode : "NONE",
          allowedSubjectIds: subjectLock.provided && subjectLock.ok ? subjectLock.subjectIds : [],
        },
        { status: 201 },
      );
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "ชื่อห้องนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลห้องได้ในขณะนี้" }, { status: 500 });
  }
}
