// API endpoint /subject-offerings; handler comments below explain request checks and responses.
import { NextRequest, NextResponse } from "next/server";
import { authorizeWorkspaceAccess } from "@/lib/authorization";
import { prisma as rootPrisma } from "@/lib/prisma";
import { readJsonBody, RequestBodyError } from "@/lib/request-json";
import { isObject, positiveInt } from "@/app/api/schedules/data";

export const dynamic = "force-dynamic";

// สร้าง JSON response ของ route พร้อม status และ headers ที่กำหนด.
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

type OfferingInput = {
  subjectCode?: string;
  subjectId?: number;
  academicYear: number;
  termNo: number;
  years: number[];
  subjectType?: "REGULAR" | "INTERNSHIP" | null;
  periodsPerWeek?: number | null;
};

// อ่านรายวิชาที่เปิดสอนตามภาคเรียนและชั้นปีที่เลือก
export async function GET(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:read_draft");
  if (!authz.ok) return authz.error;

  const [terms, subjects, offerings] = await Promise.all([
    rootPrisma.academicTerm.findMany({
      where: { workspaceId: authz.workspaceId },
      orderBy: [{ academicYear: "desc" }, { termNo: "desc" }],
    }),
    rootPrisma.subject.findMany({
      where: { workspaceId: authz.workspaceId },
      orderBy: { code: "asc" },
      include: { eligibleYears: { select: { year: true }, orderBy: { year: "asc" } } },
    }),
    rootPrisma.subjectOffering.findMany({
      where: { workspaceId: authz.workspaceId },
      include: {
        term: { select: { id: true, academicYear: true, termNo: true, label: true } },
        subject: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ termId: "asc" }, { subjectId: "asc" }, { year: "asc" }],
    }),
  ]);

  const activeTerm = terms.find(t => t.isActive) ?? terms[0] ?? null;
  return reply({ terms, activeTerm, subjects, offerings });
}

// ตรวจและบันทึกรายวิชาที่เปิดสอน รวมถึงจำนวนคาบและชั้นปีในภาคเรียน
export async function POST(req: NextRequest) {
  const authz = await authorizeWorkspaceAccess(req, "workspace:write");
  if (!authz.ok) return authz.error;

  try {
    const body = await readJsonBody(req, 128 * 1024);
    if (!isObject(body) || !Array.isArray(body.offerings) || body.offerings.length === 0) {
      return reply({ error: "กรุณาระบุรายการกำหนดชั้นปีและภาคเรียนอย่างน้อย 1 รายการ" }, 400);
    }

    const parsed: OfferingInput[] = [];
    for (const raw of body.offerings) {
      if (!isObject(raw)) return reply({ error: "รูปแบบรายการเปิดสอนไม่ถูกต้อง" }, 400);
      const academicYear = positiveInt(raw.academicYear);
      const termNo = positiveInt(raw.termNo);
      if (!academicYear || academicYear < 2500 || academicYear > 2700 || !termNo || termNo < 1 || termNo > 3) {
        return reply({ error: "ปีการศึกษา (พ.ศ.) หรือภาคเรียน (1-3) ไม่ถูกต้อง" }, 400);
      }
      if (!Array.isArray(raw.years)) return reply({ error: "กรุณาระบุชั้นปีที่เปิดสอน" }, 400);
      const years = [...new Set(raw.years.map(y => Number(y)).filter(y => y === 1 || y === 2 || y === 3))];
      const subjectCode = typeof raw.subjectCode === "string" ? raw.subjectCode.trim() : undefined;
      const subjectId = raw.subjectId !== undefined ? positiveInt(raw.subjectId) ?? undefined : undefined;
      if (!subjectCode && !subjectId) {
        return reply({ error: "ต้องระบุรหัสวิชาหรือไอดีวิชา" }, 400);
      }
      const subjectType =
        raw.subjectType === "INTERNSHIP"
          ? "INTERNSHIP"
          : raw.subjectType === "REGULAR"
            ? "REGULAR"
            : null;
      const periodsPerWeek =
        raw.periodsPerWeek !== undefined && raw.periodsPerWeek !== null && raw.periodsPerWeek !== ""
          ? positiveInt(raw.periodsPerWeek) ?? null
          : null;

      parsed.push({ subjectCode, subjectId, academicYear, termNo, years, subjectType, periodsPerWeek });
    }

    const summary = await rootPrisma.$transaction(async tx => {
      const termCache = new Map<string, number>();
      let savedCount = 0;

      for (const item of parsed) {
        const termKey = `${item.academicYear}-${item.termNo}`;
        let termId = termCache.get(termKey);
        if (!termId) {
          const existingTerm = await tx.academicTerm.findUnique({
            where: {
              workspaceId_academicYear_termNo: {
                workspaceId: authz.workspaceId,
                academicYear: item.academicYear,
                termNo: item.termNo,
              },
            },
          });
          if (existingTerm) {
            termId = existingTerm.id;
          } else {
            const hasActive = await tx.academicTerm.count({
              where: { workspaceId: authz.workspaceId, isActive: true },
            });
            const createdTerm = await tx.academicTerm.create({
              data: {
                workspaceId: authz.workspaceId,
                academicYear: item.academicYear,
                termNo: item.termNo,
                label: `ภาคเรียนที่ ${item.termNo}/${item.academicYear}`,
                isActive: hasActive === 0,
              },
            });
            termId = createdTerm.id;
          }
          termCache.set(termKey, termId);
        }

        const subject = item.subjectId
          ? await tx.subject.findFirst({ where: { workspaceId: authz.workspaceId, id: item.subjectId }, select: { id: true } })
          : await tx.subject.findFirst({ where: { workspaceId: authz.workspaceId, code: item.subjectCode }, select: { id: true } });
        if (!subject) continue;

        // Replace offerings for this (termId, subjectId)
        await tx.subjectOffering.deleteMany({
          where: { workspaceId: authz.workspaceId, termId, subjectId: subject.id },
        });
        for (const year of item.years) {
          await tx.subjectOffering.create({
            data: {
              workspaceId: authz.workspaceId,
              termId,
              subjectId: subject.id,
              year,
              subjectType: item.subjectType,
              periodsPerWeek: item.periodsPerWeek,
            },
          });
          savedCount++;
        }
      }

      return { savedCount, termCount: termCache.size };
    });

    return reply({ ok: true, ...summary }, 200);
  } catch (error) {
    if (error instanceof RequestBodyError) return reply({ error: error.message }, error.status);
    return reply({ error: "ไม่สามารถบันทึกการกำหนดชั้นปีและภาคเรียนได้ในขณะนี้" }, 500);
  }
}
