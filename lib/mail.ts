// โมดูลนี้จัดการช่องทางและการส่งอีเมลยืนยันบัญชี.
export type VerificationEmailMessage = {
  to: string;
  subject: string;
  verificationUrl: string;
  expiresInMinutes: number;
  sentAt: Date;
};

export type MailTransport = (message: VerificationEmailMessage) => Promise<void>;

// ระบุข้อผิดพลาดเมื่อยังไม่ได้ตั้งค่าผู้ให้บริการส่งอีเมล
export class MailProviderNotConfiguredError extends Error {
  // ใช้ระบุว่ายังไม่ได้กำหนดผู้ให้บริการส่งอีเมลใน environment นี้.
  constructor() {
    super("Email delivery provider is not configured for this environment");
    this.name = "MailProviderNotConfiguredError";
  }
}

// ระบุข้อผิดพลาดที่เกิดระหว่างส่งอีเมล
export class MailDeliveryError extends Error {
  // ส่งต่อสาเหตุที่ผู้ให้บริการปฏิเสธหรือส่งอีเมลไม่สำเร็จ.
  constructor(message = "Email provider rejected the delivery request") {
    super(message);
    this.name = "MailDeliveryError";
  }
}

const MAX_MOCK_MESSAGES = 100;
const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;
const MIN_WEBHOOK_TIMEOUT_MS = 50;
const MAX_WEBHOOK_TIMEOUT_MS = 30_000;
const mockMailbox: VerificationEmailMessage[] = [];
let customTransport: MailTransport | null = null;

// อ่านและตรวจ timeout สำหรับการเรียก webhook.
function getWebhookTimeoutMs(): number {
  const parsed = Number(process.env.MAIL_WEBHOOK_TIMEOUT_MS);
  if (Number.isInteger(parsed) && parsed >= MIN_WEBHOOK_TIMEOUT_MS && parsed <= MAX_WEBHOOK_TIMEOUT_MS) {
    return parsed;
  }
  return DEFAULT_WEBHOOK_TIMEOUT_MS;
}

// กำหนดตัวขนส่งอีเมลที่ใช้ส่งข้อความในระบบ
export function setMailTransport(transport: MailTransport | null) {
  customTransport = transport;
}

// อ่านรายการอีเมลจำลองที่เก็บไว้สำหรับโหมดทดสอบ
export function getMockMailbox(): readonly VerificationEmailMessage[] {
  return mockMailbox;
}

// ล้างรายการอีเมลจำลองที่เก็บไว้ในหน่วยความจำ
export function clearMockMailbox() {
  mockMailbox.length = 0;
}

// ตรวจว่า origin เป็น localhost หรือ loopback address หรือไม่
export function isLoopbackOrigin(origin: URL | null): boolean {
  if (!origin) return false;
  return ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
}

// Restricts the in-memory mock mailbox strictly to test/localhost QA environments.
export function isMockMailboxAllowed(origin: URL | null): boolean {
  if (process.env.NODE_ENV === "test") return true;
  if (!isLoopbackOrigin(origin)) return false;
  return process.env.NODE_ENV !== "production" || process.env.AUTH_LOCAL_VERIFY_PREVIEW === "true";
}

// สร้างตัวส่งอีเมล webhook เมื่อมีการตั้งค่า provider ครบ.
function getConfiguredWebhookProvider(): { url: URL; from: string; apiKey: string | null } | null {
  const rawUrl = process.env.MAIL_WEBHOOK_URL?.trim();
  const from = process.env.MAIL_FROM?.trim();
  if (!rawUrl || !from) return null;
  try {
    const url = new URL(rawUrl);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return { url, from, apiKey: process.env.MAIL_API_KEY?.trim() || null };
  } catch {
    return null;
  }
}

// ตรวจว่ามีการตั้งค่าผู้ให้บริการส่งอีเมลจริงหรือไม่
export function hasRealMailProvider(): boolean {
  return customTransport !== null || getConfiguredWebhookProvider() !== null;
}

// ตรวจว่าสามารถเปิดสมัครสมาชิกด้วยอีเมลในสภาพแวดล้อมนี้ได้หรือไม่
export function isEmailRegistrationAvailable(origin: URL | null): boolean {
  return hasRealMailProvider() || isMockMailboxAllowed(origin);
}

// ส่งอีเมลยืนยันการสมัครผ่าน transport ที่ระบบกำหนด
export async function sendRegistrationVerificationEmail(params: {
  to: string;
  verificationUrl: string;
  expiresInMinutes: number;
  origin: URL | null;
}): Promise<void> {
  const message: VerificationEmailMessage = {
    to: params.to,
    subject: "ยืนยันอีเมลเพื่อตั้งรหัสผ่านและเปิดใช้งานบัญชี",
    verificationUrl: params.verificationUrl,
    expiresInMinutes: params.expiresInMinutes,
    sentAt: new Date(),
  };

  if (customTransport) {
    try {
      await customTransport(message);
      return;
    } catch (error) {
      if (error instanceof MailProviderNotConfiguredError || error instanceof MailDeliveryError) {
        throw error;
      }
      throw new MailDeliveryError();
    }
  }

  const webhook = getConfiguredWebhookProvider();
  if (webhook) {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (webhook.apiKey) headers.Authorization = `Bearer ${webhook.apiKey}`;
    const timeoutMs = getWebhookTimeoutMs();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(webhook.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          from: webhook.from,
          to: message.to,
          subject: message.subject,
          verificationUrl: message.verificationUrl,
          expiresInMinutes: message.expiresInMinutes,
        }),
        redirect: "manual",
        signal: controller.signal,
        cache: "no-store",
      });
    } catch {
      throw new MailDeliveryError("Mail provider request timed out or failed");
    } finally {
      clearTimeout(timer);
    }
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {});
      throw new MailDeliveryError(`Mail provider redirected with status ${response.status}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new MailDeliveryError(`Mail provider returned status ${response.status}`);
    }
    await response.body?.cancel().catch(() => {});
    return;
  }

  if (!isMockMailboxAllowed(params.origin)) {
    throw new MailProviderNotConfiguredError();
  }

  // Test/localhost-only in-memory mock mailbox (never logs tokens or links to stdout).
  if (mockMailbox.length >= MAX_MOCK_MESSAGES) {
    mockMailbox.shift();
  }
  mockMailbox.push(message);
}
