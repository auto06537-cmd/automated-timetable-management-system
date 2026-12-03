// โมดูลนี้สร้าง Prisma client กลางสำหรับฐานข้อมูล.
import { PrismaClient } from "@prisma/client";

// ใช้ globalThis เก็บ client ไว้เพื่อลดการสร้าง connection ซ้ำระหว่าง hot reload.
const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

// ใช้ client เดิมถ้ามี มิฉะนั้นสร้าง PrismaClient พร้อมบันทึกเฉพาะ error.
export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({ log: ["error"] });

// เก็บ client กลับในโหมดพัฒนาเพื่อให้ Next.js reuse instance เดิม.
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
