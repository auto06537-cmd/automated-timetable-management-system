// API endpoint /rooms/[id]; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseRoomSubjectLockInput } from "@/lib/room-rules";
import { NextRequest, NextResponse } from "next/server";
import { isObject, positiveInt } from "../../schedules/data";

// ตรวจและแก้ไขข้อมูลห้องเรียนที่ระบุ
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  // ตรวจรหัสห้องและรายการใช้งานก่อนเปลี่ยนข้อมูลห้อง.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = positiveInt(params.id);
  if (!id) return NextResponse.json({ error: "รหัสห้องเรียนไม่ถูกต้อง" }, { status: 400 });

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

  try {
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
      const room = await tx.room.update({
        where: { id },
        data: { name: (body.name as string).trim(), capacity },
      });
      if (subjectLock.provided && subjectLock.ok) {
        await tx.subjectRoomRule.deleteMany({ where: { ownerType: "ROOM", roomId: id } });
        if (subjectLock.mode !== "NONE" && subjectLock.subjectIds.length > 0) {
          await tx.subjectRoomRule.createMany({
            data: subjectLock.subjectIds.map(subjectId => ({
              ownerType: "ROOM",
              mode: subjectLock.mode,
              subjectId,
              roomId: id,
            })),
          });
        }
      }
      return NextResponse.json(room);
    });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "ชื่อห้องนี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    if (error && typeof error === "object" && "code" in error && error.code === "P2025") {
      return NextResponse.json({ error: "ไม่พบห้องเรียน" }, { status: 404 });
    }
    throw error;
  }
}

// ลบห้องเรียนที่ระบุเมื่อไม่มีข้อมูลตารางเรียนอ้างอิงอยู่
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = positiveInt(params.id);
  if (!id) return NextResponse.json({ error: "รหัสห้องเรียนไม่ถูกต้อง" }, { status: 400 });

  return prisma.$transaction(async tx => {
    const existing = await tx.room.findUnique({ where: { id }, select: { id: true } });
    if (!existing) {
      return NextResponse.json({ error: "ไม่พบห้องเรียน" }, { status: 404 });
    }
    await tx.schedule.deleteMany({ where: { roomId: id } });
    await tx.room.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  });
}
