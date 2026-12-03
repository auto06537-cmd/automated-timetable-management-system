# ชุดเอกสารประกอบโปรเจกต์ระบบจัดตารางสอน

โฟลเดอร์นี้รวบรวมเอกสารและภาพประกอบจาก Desktop เพื่อให้ทีมตรวจทานและนำเข้า GitHub ได้สะดวก ต้นฉบับบน Desktop ยังคงอยู่

## ไฟล์ในชุดนี้
- CURRENT-MAIN-SNAPSHOT.md — สรุป schema เทคโนโลยี และสถานะปัจจุบันของเว็บหลัก

- `documents/Project-Information-Combined-Latest.docx` — เอกสารข้อมูลโครงงานฉบับรวมที่อัปเดตล่าสุด (จัดทำจากสาย 29 models)
- `documents/Slide-Guidance-Latest.docx` — แนวทางทำสไลด์ความก้าวหน้าชิ้นงานฉบับล่าสุด (จัดทำจากสาย 29 models)
- documents/Data-Dictionary.docx — คำอธิบายข้อมูลและรายฟิลด์ที่ตรวจเทียบกับ schema ปัจจุบัน 30 models รวม SubjectRoomRule
- `documents/Web-Usage-Guide.docx` — คู่มือการใช้งานเว็บ
- `documents/API-Endpoint-Inventory.docx` — รายการและรายละเอียด API Endpoints ของระบบ
- `documents/Feature-Permissions-Matrix.docx` — ตารางสิทธิ์การใช้งานตามบทบาทและฟีเจอร์
- `documents/Testing-and-Operations-Plan.docx` — แผนการทดสอบและการปฏิบัติการ/ติดตั้งระบบ
- `diagrams/DFD-project.png`, `Sitemap-project.png`, `Use-Case-project.png` — แผนภาพระบบ
- `diagrams/ERD-dbdiagram-original.html` และ `ERD-original.png` — ERD ต้นฉบับจาก Desktop (30 ตาราง รวม `SubjectRoomRule`) เพื่อใช้อ้างอิง
- `slides/Progress-Slides-New.pptx` — สไลด์แก้ไขได้ มี Speaker Notes (**ภาพความคืบหน้าจาก branch 29 models**)
- `slides/Progress-Slides-New.pdf` — PDF สำหรับดูตัวอย่างของสไลด์ชุดเดียวกัน (**ภาพความคืบหน้าจาก branch 29 models**)

## ข้อควรยึดและสถานะของ branch main

1. **แหล่งจริงของโครงสร้างฐานข้อมูลบน `main` คือ `prisma/schema.prisma` ใน repository นี้**: ตรวจนับได้ **30 models** (รวม `SubjectRoomRule` ซึ่งเพิ่มใน commit `031d830`) ขณะที่สายพัฒนาต้นทางของชุดเอกสารนี้ (`codex/setup-development` ที่ `e4faff0`) มี **29 models** (ยังไม่มี `SubjectRoomRule`)
2. **สไลด์ `slides/Progress-Slides-New.pptx` และ `slides/Progress-Slides-New.pdf` เป็นภาพความคืบหน้าจาก branch 29 models**: ยังไม่ได้แก้เนื้อหาในไฟล์สไลด์/PDF ให้ครอบคลุม `SubjectRoomRule` (30 models) ดังนั้น **ห้ามเรียกว่าเป็นข้อมูล schema ปัจจุบันของ `main`** ให้ใช้ประกอบการนำเสนอความคืบหน้าของสาย 29 models หรือปรับปรุงก่อนอ้างอิงเป็นรุ่น 30 models
3. **ERD HTML/PNG จาก Desktop (`ERD-dbdiagram-original.html`, `ERD-original.png`)** เป็นภาพอ้างอิงที่มี 30 ตารางและมี `SubjectRoomRule` ให้ตรวจเทียบกับ `prisma/schema.prisma`, `docs/ERD.md` และ `docs/DBDIAGRAM-GEMINI.md` บน `main` เป็นหลักเสมอ (และไม่ถือเป็นหลักฐานของสายพัฒนา 29 models)
4. **`docs/erd/01-current-schema.dbml`** เป็น snapshot เก่าที่มี 12 ตาราง ณ 28 พฤศจิกายน 2569 และ **`docs/erd/02-target-proposal.dbml`** เป็นข้อเสนอ 22 ตาราง ยังไม่ใช่ schema ปัจจุบัน ให้ตรวจเทียบกับ `prisma/schema.prisma` ก่อนเรียกว่า ERD ปัจจุบัน
5. **ไม่ได้คัดลอก `โฟชารต์1.png`** เพราะภาพนั้นเป็น Flowchart ตัวอย่างระบบพยากรณ์อากาศ/ตำแหน่งที่ไม่ตรงกับโปรเจกต์นี้ ผังการใช้งานของโปรเจกต์อยู่ที่ `docs/flowcharts/01-user-journey.mmd`
6. เอกสาร Word ใน documents: Project Information, Slide Guidance และสไลด์ตัวอย่างมาจากสาย 29 models จึงเป็นเอกสารอ้างอิง/ตัวอย่าง ไม่ใช่ schema ปัจจุบัน; Data Dictionary มี 30 models; API Inventory และ Feature Permissions Matrix แก้ให้ตรงกับ branch main แล้ว ภาพบางภาพใน Word อาจเก่า ให้ยึด prisma/schema.prisma และแผนภาพที่ระบุไว้ในชุดนี้
7. **สถานะงานที่ต้องสื่อให้ตรงกัน**: ฟังก์ชันหลัก Phase 5–8 (และระบบล็อกห้องบน `main`) พัฒนาในเว็บทดลองแล้ว แต่การทดสอบสิทธิ์ครบทุกบทบาทและผลทดสอบบน Staging ยังไม่ได้ยืนยัน

## เอกสารโครงการอื่นที่มีอยู่แล้วใน repository

- `docs/ERD.md`, `docs/DBDIAGRAM-GEMINI.md` — เอกสาร ERD/DBDiagram ที่อัปเดตคู่กับ `main`
- `docs/erd/` — DBML snapshot เก่า (12 ตาราง) / ข้อเสนอ (22 ตาราง) และคำอธิบายสถานะ
- `docs/flowcharts/` — User Journey แบบ Mermaid
- `docs/reports/` — แผนพัฒนาและเอกสารรายงาน
- `docs/WORKSPACE-PHASE-4.md`, `SCHEDULER-PHASE-5.md`, `PUBLICATION-PHASE-6.md`, `REPLAN-PHASE-7.md`, `OPERATIONS-PHASE-8.md`, `RELEASE-READINESS-PHASE-9.md` — รายละเอียดการพัฒนาแต่ละเฟส
- `API-REVIEW.md`, `ARCHITECTURE.md`, `DEVELOPMENT-ROADMAP.md`, `PROJECT-PLAN.md`, `PROJECT-STATUS.md` ที่ root — API, สถาปัตยกรรม, แผนพัฒนา และสถานะโปรเจกต์
