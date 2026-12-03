// ตัวช่วยตรวจและจัดรูปแบบข้อมูลตารางเรียนที่ API ส่งให้หน้าเว็บ.
// แปลงค่าเป็นจำนวนเต็มบวกหรือคืนค่าไม่สำเร็จเมื่อข้อมูลไม่ถูกต้อง
export function positiveInt(value: unknown) {
  // รวมข้อมูลหลักที่หน้าจอใช้แสดงและแก้ไขตารางเรียน.
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 2147483647 ? number : undefined;
}

// ตรวจว่าค่าที่รับมาเป็นออบเจ็กต์ข้อมูลที่นำไปตรวจต่อได้
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const scheduleInclude = {
  subject: true,
  room: true,
  period: true,
  classGroup: true,
  groups: { include: { classGroup: true } },
} as const;

// เลือกและจัดรูปแบบข้อมูลตารางเรียนของกลุ่มที่ระบุ
export function scheduleForGroup(classGroupId: number) {
  return { OR: [{ classGroupId }, { groups: { some: { classGroupId } } }] };
}

export const scheduleOrder = [
  { dayOfWeek: "asc" as const }, { period: { periodNo: "asc" as const } },
];
