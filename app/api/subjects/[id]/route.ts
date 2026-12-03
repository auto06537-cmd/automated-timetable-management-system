// API endpoint /subjects/[id]; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseSubjectRoomLockInput } from "@/lib/room-rules";
import { NextRequest, NextResponse } from "next/server";
import { positiveInt } from "../../schedules/data";
import { subjectInput, subjectYearsInput } from "../input";

// ตรวจและปรับปรุงข้อมูลวิชาที่ระบุ
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  // ใช้รหัสวิชาจาก URL เพื่อตรวจและเปลี่ยนข้อมูลวิชา.
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = positiveInt(params.id);
  if (!id) return NextResponse.json({ error: "รหัสวิชาไม่ถูกต้อง" }, { status: 400 });
  const body = await req.json().catch(() => null);
  const years = subjectYearsInput(body);
  const roomLock = parseSubjectRoomLockInput(body);
  if (years === null) return NextResponse.json({ error: "ชั้นปีไม่ถูกต้อง" }, { status: 400 });
  if (roomLock.provided && !roomLock.ok) return NextResponse.json({ error: roomLock.error }, { status: 400 });

  return prisma.$transaction(async (tx) => {
    const current = await tx.subject.findUnique({ where: { id } });
    if (!current) return NextResponse.json({ error: "ไม่พบรายวิชา" }, { status: 404 });

    const data = subjectInput(body, current);
    if (!data) return NextResponse.json({ error: "ข้อมูลวิชาหรือรูปแบบจับคู่ไม่ถูกต้อง" }, { status: 400 });
    if (years?.length && await tx.classGroupSubject.findFirst({
      where: { subjectId: id, classGroup: { year: { notIn: years } } },
      select: { classGroupId: true },
    })) {
      return NextResponse.json({ error: "มีบางกลุ่มกำหนดให้ต้องเรียนวิชานี้ กรุณาแก้รายการวิชาของกลุ่มก่อนจำกัดชั้นปี" }, { status: 409 });
    }
    if (roomLock.provided && roomLock.ok && roomLock.roomIds.length > 0) {
      const rooms = await tx.room.findMany({ where: { id: { in: roomLock.roomIds } }, select: { id: true } });
      if (rooms.length !== roomLock.roomIds.length) {
        return NextResponse.json({ error: "พบห้องเรียนที่ไม่มีอยู่ในชุดงานนี้" }, { status: 400 });
      }
    }
    const updated = await tx.subject.update({ where: { id }, data });
    if (years !== undefined) {
      await tx.subjectYear.deleteMany({ where: { subjectId: id } });
      if (years.length) await tx.subjectYear.createMany({ data: years.map(year => ({ subjectId: id, year })) });
    }
    if (roomLock.provided && roomLock.ok) {
      await tx.subjectRoomRule.deleteMany({ where: { ownerType: "SUBJECT", subjectId: id } });
      if (roomLock.mode !== "NONE" && roomLock.roomIds.length > 0) {
        await tx.subjectRoomRule.createMany({
          data: roomLock.roomIds.map(roomId => ({
            ownerType: "SUBJECT",
            mode: roomLock.mode,
            subjectId: id,
            roomId,
          })),
        });
      }
    }
    return NextResponse.json(updated);
  });
}

// ลบวิชาที่ระบุเมื่อไม่ขัดกับข้อมูลการเปิดสอนหรือตารางที่อ้างอิง
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const id = positiveInt(params.id);
  if (!id) return NextResponse.json({ error: "รหัสวิชาไม่ถูกต้อง" }, { status: 400 });

  return prisma.$transaction(async (tx) => {
    if (!await tx.subject.findUnique({ where: { id } })) {
      return NextResponse.json({ error: "ไม่พบรายวิชา" }, { status: 404 });
    }
    if (await tx.classGroupSubject.findFirst({ where: { subjectId: id }, select: { classGroupId: true } })) {
      return NextResponse.json({ error: "วิชานี้อยู่ในรายการที่กลุ่มต้องเรียน กรุณานำออกจากรายการของกลุ่มก่อนลบ" }, { status: 409 });
    }
    await tx.schedule.deleteMany({ where: { subjectId: id } });
    await tx.lockedSlot.deleteMany({ where: { subjectId: id } });
    await tx.subject.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  });
}
