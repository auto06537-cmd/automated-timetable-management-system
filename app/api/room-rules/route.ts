// API endpoint /room-rules; handler comments below explain request checks and responses.
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { parseRoomSubjectLockInput, parseSubjectRoomLockInput } from "@/lib/room-rules";
import { NextRequest, NextResponse } from "next/server";
import { isObject, positiveInt } from "../schedules/data";

export const dynamic = "force-dynamic";

// อ่านกฎการล็อกห้องของวิชาและกฎล็อกวิชาของห้อง
export async function GET(req: NextRequest) {
  // ตรวจและบันทึกกฎการใช้ห้องของวิชาใน workspace.
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const ownerType = req.nextUrl.searchParams.get("ownerType");
  if (ownerType !== null && ownerType !== "SUBJECT" && ownerType !== "ROOM") {
    return NextResponse.json({ error: "ประเภทกฎต้องเป็น SUBJECT หรือ ROOM" }, { status: 400 });
  }
  const rawSubjectId = req.nextUrl.searchParams.get("subjectId");
  const subjectId = positiveInt(rawSubjectId);
  if (rawSubjectId !== null && !subjectId) {
    return NextResponse.json({ error: "รหัสวิชาไม่ถูกต้อง" }, { status: 400 });
  }
  const rawRoomId = req.nextUrl.searchParams.get("roomId");
  const roomId = positiveInt(rawRoomId);
  if (rawRoomId !== null && !roomId) {
    return NextResponse.json({ error: "รหัสห้องเรียนไม่ถูกต้อง" }, { status: 400 });
  }

  const rules = await prisma.subjectRoomRule.findMany({
    where: {
      ...(ownerType ? { ownerType } : {}),
      ...(subjectId ? { subjectId } : {}),
      ...(roomId ? { roomId } : {}),
    },
    include: {
      subject: { select: { id: true, code: true, name: true } },
      room: { select: { id: true, name: true, capacity: true } },
    },
    orderBy: [{ ownerType: "asc" }, { subjectId: "asc" }, { roomId: "asc" }],
  });

  return NextResponse.json(rules, { headers: { "Cache-Control": "no-store" } });
}

// ตรวจและบันทึกกฎว่าบางวิชาต้อง/สามารถใช้ห้องใดบ้าง
export async function PUT(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const body: unknown = await req.json().catch(() => null);
  if (!isObject(body)) {
    return NextResponse.json({ error: "ข้อมูลคำขอไม่ถูกต้อง" }, { status: 400 });
  }

  const ownerType = body.ownerType;
  if (ownerType === "SUBJECT") {
    const subjectId = positiveInt(body.subjectId);
    if (!subjectId) {
      return NextResponse.json({ error: "รหัสวิชาไม่ถูกต้อง" }, { status: 400 });
    }
    const parsed = parseSubjectRoomLockInput({
      roomLockMode: body.mode ?? "NONE",
      lockedRoomIds: body.roomIds ?? [],
    });
    if (!parsed.provided || !parsed.ok) {
      return NextResponse.json({ error: parsed.provided ? parsed.error : "ข้อมูลกฎห้องไม่ถูกต้อง" }, { status: 400 });
    }

    return prisma.$transaction(async (tx) => {
      const subject = await tx.subject.findUnique({ where: { id: subjectId }, select: { id: true } });
      if (!subject) {
        return NextResponse.json({ error: "ไม่พบรายวิชาในชุดงานนี้" }, { status: 404 });
      }
      if (parsed.roomIds.length > 0) {
        const rooms = await tx.room.findMany({
          where: { id: { in: parsed.roomIds } },
          select: { id: true },
        });
        if (rooms.length !== parsed.roomIds.length) {
          return NextResponse.json({ error: "พบห้องเรียนที่ไม่มีอยู่ในชุดงานนี้" }, { status: 400 });
        }
      }
      await tx.subjectRoomRule.deleteMany({ where: { ownerType: "SUBJECT", subjectId } });
      if (parsed.mode !== "NONE" && parsed.roomIds.length > 0) {
        await tx.subjectRoomRule.createMany({
          data: parsed.roomIds.map((roomId) => ({
            ownerType: "SUBJECT",
            mode: parsed.mode,
            subjectId,
            roomId,
          })),
        });
      }
      return NextResponse.json({
        ok: true,
        ownerType: "SUBJECT",
        subjectId,
        mode: parsed.mode,
        roomIds: parsed.roomIds,
      });
    });
  }

  if (ownerType === "ROOM") {
    const roomId = positiveInt(body.roomId);
    if (!roomId) {
      return NextResponse.json({ error: "รหัสห้องเรียนไม่ถูกต้อง" }, { status: 400 });
    }
    const parsed = parseRoomSubjectLockInput({
      subjectLockMode: body.mode ?? "NONE",
      allowedSubjectIds: body.subjectIds ?? [],
    });
    if (!parsed.provided || !parsed.ok) {
      return NextResponse.json({ error: parsed.provided ? parsed.error : "ข้อมูลกฎห้องไม่ถูกต้อง" }, { status: 400 });
    }

    return prisma.$transaction(async (tx) => {
      const room = await tx.room.findUnique({ where: { id: roomId }, select: { id: true } });
      if (!room) {
        return NextResponse.json({ error: "ไม่พบห้องเรียนในชุดงานนี้" }, { status: 404 });
      }
      if (parsed.subjectIds.length > 0) {
        const subjects = await tx.subject.findMany({
          where: { id: { in: parsed.subjectIds } },
          select: { id: true },
        });
        if (subjects.length !== parsed.subjectIds.length) {
          return NextResponse.json({ error: "พบรายวิชาที่ไม่มีอยู่ในชุดงานนี้" }, { status: 400 });
        }
      }
      await tx.subjectRoomRule.deleteMany({ where: { ownerType: "ROOM", roomId } });
      if (parsed.mode !== "NONE" && parsed.subjectIds.length > 0) {
        await tx.subjectRoomRule.createMany({
          data: parsed.subjectIds.map((subjectId) => ({
            ownerType: "ROOM",
            mode: parsed.mode,
            subjectId,
            roomId,
          })),
        });
      }
      return NextResponse.json({
        ok: true,
        ownerType: "ROOM",
        roomId,
        mode: parsed.mode,
        subjectIds: parsed.subjectIds,
      });
    });
  }

  return NextResponse.json({ error: "ประเภทกฎต้องเป็น SUBJECT หรือ ROOM" }, { status: 400 });
}

// ลบกฎการล็อกห้องตามชนิดและรหัสที่ส่งมา
export async function DELETE(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;

  const rawId = req.nextUrl.searchParams.get("id");
  const id = positiveInt(rawId);
  if (rawId !== null) {
    if (!id) return NextResponse.json({ error: "รหัสกฎไม่ถูกต้อง" }, { status: 400 });
    const existing = await prisma.subjectRoomRule.findUnique({ where: { id }, select: { id: true } });
    if (!existing) return NextResponse.json({ error: "ไม่พบกฎที่ต้องการลบ" }, { status: 404 });
    await prisma.subjectRoomRule.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  }

  const ownerType = req.nextUrl.searchParams.get("ownerType");
  if (ownerType === "SUBJECT") {
    const subjectId = positiveInt(req.nextUrl.searchParams.get("subjectId"));
    if (!subjectId) return NextResponse.json({ error: "รหัสวิชาไม่ถูกต้อง" }, { status: 400 });
    await prisma.subjectRoomRule.deleteMany({ where: { ownerType: "SUBJECT", subjectId } });
    return NextResponse.json({ ok: true });
  }
  if (ownerType === "ROOM") {
    const roomId = positiveInt(req.nextUrl.searchParams.get("roomId"));
    if (!roomId) return NextResponse.json({ error: "รหัสห้องเรียนไม่ถูกต้อง" }, { status: 400 });
    await prisma.subjectRoomRule.deleteMany({ where: { ownerType: "ROOM", roomId } });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "ต้องระบุ id หรือ ownerType พร้อมรหัสเป้าหมาย" }, { status: 400 });
}
