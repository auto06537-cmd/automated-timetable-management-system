// โมดูลนี้จัดการ seed สำหรับการสุ่มตารางที่ทำซ้ำได้.
export const MAX_GENERATION_SEED = 2147483647;

// แปลง seed ที่รับมาเป็นค่าที่ใช้สร้างตารางแบบทำซ้ำผลเดิมได้
export function parseGenerationSeed(value: unknown): number | undefined {
  // แปลง seed ที่รับมาเป็นค่ากำหนดการสุ่มที่ตรวจสอบได้.
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_GENERATION_SEED
    ? value : undefined;
}

// สร้าง seed ใหม่สำหรับสุ่มผลการจัดตาราง
export function newGenerationSeed() {
  return Math.floor(Math.random() * MAX_GENERATION_SEED) + 1;
}

// Reproducible search order. This generator is only for timetable choices.
export function generationRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
