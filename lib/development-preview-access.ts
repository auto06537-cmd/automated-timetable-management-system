// โมดูลนี้ควบคุมการเปิด preview ในโหมดพัฒนา.
// ตัดสินใจเปิด preview เฉพาะเมื่ออยู่ในโหมดพัฒนาและตั้งค่าอนุญาต
export function isDevelopmentPreviewEnabled(
  nodeEnv: string | undefined,
  enabledFlag: string | undefined,
): boolean {
  // จำกัดการเข้าถึง preview ตามค่าที่ตั้งไว้ใน environment.
  return nodeEnv === "development" && enabledFlag === "true";
}
