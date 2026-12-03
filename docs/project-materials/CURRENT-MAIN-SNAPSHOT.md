# สถานะปัจจุบันของโปรเจกต์หลัก

อัปเดตจาก source branch main วันที่ 3 ธันวาคม 2569 ใช้เอกสารนี้ประกอบการอ่านเอกสารชุดอื่น

## แหล่งอ้างอิงหลัก

- โครงสร้างฐานข้อมูลปัจจุบันยึดไฟล์ prisma/schema.prisma บน branch main มี 30 models รวม SubjectRoomRule ซึ่งใช้เก็บข้อจำกัดการใช้ห้องของรายวิชา
- ERD ของรุ่นนี้ต้องมี SubjectRoomRule; หากตรวจชื่อ field ความสัมพันธ์ และ constraint ให้ตรวจจาก schema โดยตรง
- Data-Dictionary.docx อธิบาย 30 models แล้ว ส่วน Project Information, Slide Guidance และสไลด์ตัวอย่างยังเป็นภาพข้อมูลรุ่น 29 models จึงยังไม่ครอบคลุมการเพิ่มกฎห้อง

## ภาษาและเทคโนโลยี

- TypeScript เป็นภาษาหลักของหน้าเว็บ API และตรรกะระบบ; JavaScript ใช้ในสคริปต์และชุดทดสอบบางส่วน
- Next.js 14.1 และ React 18 ใช้สร้างเว็บไซต์และส่วนติดต่อผู้ใช้; TSX ใช้เขียน React component ด้วย TypeScript และโครงสร้างคล้าย HTML ก่อน React/Next.js แสดงผลเป็น HTML ในเบราว์เซอร์
- Tailwind CSS 3 ใช้จัดรูปแบบหน้าจอ และ CSS ใช้กำหนดกฎส่วนกลาง
- Prisma ORM 5 เชื่อมโค้ดกับ SQLite; SQLite เป็นฐานข้อมูลตามค่าตั้งค่าของโปรเจกต์
- Node.js ใช้รันเว็บและเครื่องมือ; npm ใช้ติดตั้งแพ็กเกจ; Visual Studio Code เป็นโปรแกรมแก้ไขโค้ด ไม่ใช่ภาษาโปรแกรม

## สถานะพัฒนาและการยืนยันผล

- โค้ดและเอกสารของ Scheduler, Publication, Replan และ Operations อยู่ใน repository
- ยังไม่มีการยืนยันผลทดสอบสิทธิ์ครบทุกบทบาทหรือการใช้งานบน Staging; Testing-and-Operations-Plan.docx เป็นแผน ไม่ใช่หลักฐานว่าทดสอบผ่านแล้ว
- งาน Open Web ใน VS Code เปิดเว็บแบบ localhost บนเครื่องผู้ใช้ ไม่ใช่ Staging หรือเว็บไซต์สาธารณะ

## หมายเหตุเอกสาร

- API Endpoint Inventory ใช้เส้นทาง /api/... ตาม Next.js App Router
- Project Information, Slide Guidance และ Progress Slides ใช้เป็นข้อมูลต้นทาง/ตัวอย่างจากรุ่น 29 models; ตรวจหมายเหตุใน README ก่อนนำไปอ้างเป็นข้อมูลปัจจุบัน
- Flowchart1 เป็นภาพตัวอย่างที่ไม่เกี่ยวกับระบบจัดตารางสอน จึงไม่รวมในชุดเอกสารหลัก