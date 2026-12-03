// โครงหลักของเว็บ: metadata ฟอนต์ และองค์ประกอบที่ครอบทุก route.
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ระบบจัดตารางเรียนอัตโนมัติ",
  description: "ระบบจัดตารางเรียนอัตโนมัติสำหรับสถานศึกษา",
};

// กำหนดโครง HTML และองค์ประกอบร่วมที่ครอบทุกหน้าเว็บ
export default function RootLayout({ children }: { children: React.ReactNode }) {
  // กำหนดโครงหน้าและ metadata ที่ใช้ร่วมกันทั้งเว็บไซต์.
  return (
    <html lang="th">
      <body className="min-h-screen bg-slate-50 font-sans text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
