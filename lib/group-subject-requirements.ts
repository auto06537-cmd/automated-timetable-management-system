// โมดูลนี้คำนวณรายวิชาและจำนวนคาบที่แต่ละกลุ่มต้องเรียน.
type Subject = { id: number; periodsPerWeek: number; subjectType?: string; eligibleYears?: { year: number }[] };
type Group = { id: number; year?: number; subjectRequirements?: { subjectId: number; periodsPerWeek: number }[] };

// ตรวจว่าวิชาอยู่ในรายการที่กลุ่มเรียนสามารถเลือกได้หรือไม่
export function isSubjectEligible(subject: { eligibleYears?: { year: number }[] }, year?: number) {
  return !subject.eligibleYears?.length || subject.eligibleYears.some(rule => rule.year === year);
}

export const subjectYearMismatch = "รายวิชานี้ไม่เปิดให้ชั้นปีของกลุ่มเรียน";

// รวมจำนวนคาบที่ต้องจัดให้แต่ละกลุ่มจากข้อกำหนดรายวิชา
export function requiredPeriodsByGroup(groups: Group[], subjects: Subject[]) {
  return new Map(groups.map(group => {
    const configured = group.subjectRequirements ?? [];
    const rows = configured.length
      ? configured.map(({ subjectId, periodsPerWeek }) => [subjectId, periodsPerWeek] as const)
      : subjects.filter(subject => subject.subjectType !== "INTERNSHIP" && isSubjectEligible(subject, group.year)).map(({ id, periodsPerWeek }) => [id, periodsPerWeek] as const);
    return [group.id, new Map(rows)];
  }));
}

// สร้างลายเซ็นข้อมูลข้อกำหนดเพื่อเปรียบเทียบการเปลี่ยนแปลง
export function requirementSignature(requirements: Map<number, Map<number, number>>) {
  // ช่วยประมวลผล byId เพื่อให้โมดูลตรวจหรือบันทึกข้อมูลได้.
  const byId = <T>(a: [number, T], b: [number, T]) => a[0] - b[0];
  return JSON.stringify([...requirements.entries()].sort(byId)
    .map(([group, subjects]) => [group, [...subjects.entries()].sort(byId)]));
}

export const pairedRequirementMismatch = "จำนวนคาบวิชาร่วมของกลุ่มที่จับคู่ไม่ตรงกัน";
