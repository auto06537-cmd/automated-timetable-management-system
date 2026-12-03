// โมดูลนี้อ่าน JSON พร้อมตรวจขนาดและรูปแบบคำขอ.
// ระบุข้อผิดพลาดเมื่อเนื้อหา JSON ของคำขอไม่ถูกต้องหรือเกินขนาด
export class RequestBodyError extends Error {
  readonly status: number;

  // เก็บ HTTP status ที่ route ใช้ตอบเมื่อ body ผิดรูปแบบหรือเกินขนาด.
  constructor(status: number, message: string) {
    // อ่าน JSON จาก request และแปลงข้อผิดพลาดเป็นชนิดที่ route จัดการได้.
    super(message);
    this.status = status;
  }
}

// อ่าน JSON จากคำขอพร้อมตรวจขนาดและรูปแบบก่อนส่งให้ handler
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new RequestBodyError(415, "รองรับข้อมูลชนิด JSON เท่านั้น");
  }
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new RequestBodyError(413, "ข้อมูลใหญ่เกินขีดจำกัด");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestBodyError(400, "ไม่พบข้อมูล");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new RequestBodyError(413, "ข้อมูลใหญ่เกินขีดจำกัด");
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof RequestBodyError) throw error;
    throw new RequestBodyError(400, "ข้อมูล JSON ไม่ถูกต้อง");
  } finally {
    reader.releaseLock();
  }
}
