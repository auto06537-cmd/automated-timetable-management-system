// API endpoint /classgroups/[id]/requirements; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { isSubjectEligible } from "@/lib/group-subject-requirements";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

type Context = { params: { id: string } };

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  // ตรวจจำนวนคาบที่กำหนดให้แต่ละวิชาของกลุ่มเรียน.
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// อ่านจำนวนคาบรายวิชาที่กำหนดให้กลุ่มเรียนนี้ต่อสัปดาห์
export async function GET(req: NextRequest, { params }: Context) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;
  const id = positiveInt(params.id);
  if (!id) return reply({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, 400);
  try {
    const group = await prisma.classGroup.findUnique({
      where: { id },
      select: { year: true, subjectRequirements: { select: { subjectId: true, periodsPerWeek: true } } },
    });
    if (!group) return reply({ error: "ไม่พบกลุ่มเรียน" }, 404);
    const subjects = await prisma.subject.findMany({
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, periodsPerWeek: true, eligibleYears: { select: { year: true } } },
    });
    return reply({ subjects, year: group.year, requirements: group.subjectRequirements });
  } catch {
    return reply({ error: "อ่านรายวิชาของกลุ่มไม่ได้" }, 500);
  }
}

// ตรวจและบันทึกข้อกำหนดจำนวนคาบรายวิชาของกลุ่มเรียน
export async function PUT(req: NextRequest, { params }: Context) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;
  const { prisma } = authz;
  const id = positiveInt(params.id);
  if (!id) return reply({ error: "รหัสกลุ่มเรียนไม่ถูกต้อง" }, 400);
  try {
    const body = await readJsonBody(req, 64 * 1024);
    if (!isObject(body) || !Array.isArray(body.requirements) || body.requirements.length > 500) {
      return reply({ error: "รายการรายวิชาไม่ถูกต้อง" }, 400);
    }
    const requirements = new Map<number, number>();
    for (const row of body.requirements) {
      const subjectId = isObject(row) && positiveInt(row.subjectId);
      const count = isObject(row) && positiveInt(row.periodsPerWeek);
      if (!subjectId || !count || requirements.has(subjectId)) {
        return reply({ error: "รายการวิชาซ้ำหรือจำนวนคาบไม่ถูกต้อง" }, 400);
      }
      requirements.set(subjectId, count);
    }
    return await prisma.$transaction(async tx => {
      const group = await tx.classGroup.findUnique({ where: { id }, select: { year: true } });
      if (!group) {
        return reply({ error: "ไม่พบกลุ่มเรียน" }, 404);
      }
      if (requirements.size) {
        const subjects = await tx.subject.findMany({
          where: { id: { in: [...requirements.keys()] } },
          select: { id: true, eligibleYears: { select: { year: true } } },
        });
        if (subjects.some(subject => !isSubjectEligible(subject, group.year))) {
          return reply({ error: "มีรายวิชาที่ไม่เปิดให้ชั้นปีของกลุ่มนี้" }, 422);
        }
        if (subjects.length !== requirements.size) return reply({ error: "ไม่พบวิชาบางรายการ" }, 422);
      }
      await tx.classGroupSubject.deleteMany({ where: { classGroupId: id } });
      if (requirements.size) {
        await tx.classGroupSubject.createMany({
          data: [...requirements].map(([subjectId, periodsPerWeek]) => ({ classGroupId: id, subjectId, periodsPerWeek })),
        });
      }
      return reply({ ok: true, configured: requirements.size > 0 });
    });
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "บันทึกรายวิชาของกลุ่มไม่ได้" }, 500);
  }
}
