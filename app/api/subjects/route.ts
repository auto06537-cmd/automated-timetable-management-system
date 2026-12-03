// API endpoint /subjects; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseSubjectRoomLockInput, summarizeSubjectRoomRule } from "@/lib/room-rules";
import { NextRequest, NextResponse } from "next/server";
import { subjectInput, subjectYearsInput } from "./input";

export const dynamic = "force-dynamic";

// อ่านรายชื่อวิชาและข้อมูลที่หน้าจัดการวิชาต้องใช้
export async function GET(req: NextRequest) {
  // อ่านหรือสร้างรายวิชาในขอบเขต workspace ปัจจุบัน.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const subjects = await prisma.subject.findMany({
    orderBy: { code: "asc" },
    include: {
      eligibleYears: { select: { year: true }, orderBy: { year: "asc" } },
      roomRules: {
        where: { ownerType: "SUBJECT" },
        select: { ownerType: true, mode: true, subjectId: true, roomId: true, room: { select: { id: true, name: true } } },
        orderBy: { roomId: "asc" },
      },
    },
  });
  return NextResponse.json(subjects.map(subject => {
    const summary = summarizeSubjectRoomRule(subject.id, subject.roomRules);
    return {
      ...subject,
      roomLockMode: summary.mode,
      lockedRoomIds: summary.roomIds,
      lockedRooms: subject.roomRules.map(rule => rule.room),
    };
  }));
}

// ตรวจและเพิ่มวิชาใหม่ พร้อมข้อมูลจำนวนคาบ ครู และรูปแบบการเรียนที่กำหนด
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  try {
    const body = await req.json().catch(() => null);
    const data = subjectInput(body);
    const years = subjectYearsInput(body);
    const roomLock = parseSubjectRoomLockInput(body);
    if (years === null) return NextResponse.json({ error: "เลือกชั้นปีได้เฉพาะ ปวช.1 ถึง ปวช.3" }, { status: 400 });
    if (!data) return NextResponse.json({ error: "ข้อมูลวิชาหรือรูปแบบจับคู่ไม่ถูกต้อง" }, { status: 400 });
    if (roomLock.provided && !roomLock.ok) return NextResponse.json({ error: roomLock.error }, { status: 400 });

    const result = await prisma.$transaction(async tx => {
      if (roomLock.provided && roomLock.ok && roomLock.roomIds.length > 0) {
        const rooms = await tx.room.findMany({ where: { id: { in: roomLock.roomIds } }, select: { id: true } });
        if (rooms.length !== roomLock.roomIds.length) {
          return NextResponse.json({ error: "พบห้องเรียนที่ไม่มีอยู่ในชุดงานนี้" }, { status: 400 });
        }
      }
      const created = await tx.subject.create({ data });
      if (years?.length) {
        await tx.subjectYear.createMany({ data: years.map(year => ({ subjectId: created.id, year })) });
      }
      if (roomLock.provided && roomLock.ok && roomLock.mode !== "NONE" && roomLock.roomIds.length > 0) {
        await tx.subjectRoomRule.createMany({
          data: roomLock.roomIds.map(roomId => ({
            ownerType: "SUBJECT",
            mode: roomLock.mode,
            subjectId: created.id,
            roomId,
          })),
        });
      }
      return NextResponse.json(
        {
          ...created,
          roomLockMode: roomLock.provided && roomLock.ok ? roomLock.mode : "NONE",
          lockedRoomIds: roomLock.provided && roomLock.ok ? roomLock.roomIds : [],
        },
        { status: 201 },
      );
    });
    return result;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return NextResponse.json({ error: "รหัสวิชานี้มีอยู่ในระบบแล้ว" }, { status: 409 });
    }
    return NextResponse.json({ error: "ไม่สามารถบันทึกข้อมูลวิชาได้ในขณะนี้" }, { status: 500 });
  }
}
