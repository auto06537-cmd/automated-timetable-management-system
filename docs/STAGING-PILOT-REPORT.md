# รายงานเปิดและตรวจรับ Staging Pilot — Automated Timetable Management System

- **วันที่ทดสอบ:** 29 พฤศจิกายน 2569
- **Branch / Commit ฐาน:** `codex/setup-development` @ `199bf323a826fb53787984bf5aca8d9ea13bdcad` (`199bf32`)
- **Branch งาน staging:** `codex/staging-pilot`
- **URL Staging จริง (HTTPS):** **ยังไม่มีโฮสต์ทดสอบที่ได้รับอนุญาต** (ทดสอบรอบนี้บน production build `next start` ที่ `http://localhost:3108` + ฐาน SQLite QA แยกชั่วคราว โดยไม่แตะฐานจริง, `.env.local` หรือ `localhost:3104`)

---

## 1. สถานะโฮสต์และทางเลือกสำหรับ Staging / Production (รองรับ SQLite ถาวร)

จากการตรวจเครื่องและ repository ไม่พบ CLI/สิทธิ์โฮสต์ที่เชื่อมต่อไว้ (`fly`, `railway`, `render`, `vercel`, `gcloud` ยังไม่ได้ตั้งค่า) และ `.env.local` มีเฉพาะ `APP_ORIGIN` แบบ loopback จึงยังไม่ได้ซื้อบริการหรือเปิดโฮสต์ที่มีค่าใช้จ่ายเอง

### ทางเลือกโฮสต์ที่รองรับ Persistent Local Volume สำหรับ SQLite (งบ ~300–500 บาท/เดือน)

| ทางเลือก | สเปกแนะนำ | ค่าใช้จ่ายโดยประมาณ | ข้อดี / ข้อควรระวัง |
| --- | --- | --- | --- |
| **1. VPS + Docker + Caddy (แนะนำ)** (เช่น AWS Lightsail, DigitalOcean Droplet, Hetzner) | 1–2 vCPU, RAM 1–2 GB, SSD 25–40 GB | **~175–420 บาท/เดือน** (\$5–\$12/เดือน) | Disk ถาวรอยู่กับเครื่องโดยตรง เหมาะกับ SQLite WAL ที่สุด, ตั้ง cron `VACUUM INTO` รายวัน/รายชั่วโมงได้อิสระ, Caddy ออก HTTPS ฟรีอัตโนมัติ |
| **2. Fly.io (Single Machine + Volume)** | shared-cpu-1x (512 MB–1 GB) + Persistent Volume 1–3 GB | **~180–280 บาท/เดือน** (\$5–\$8/เดือน) | มี HTTPS + secret manager ในตัว deploy จาก `Dockerfile` ได้ทันที — ต้องจำกัด **1 instance เท่านั้น** |
| **3. Render (Starter + Persistent Disk)** | Starter Web Service + Persistent Disk 1 GB | **~255 บาท/เดือน** (\$7.25/เดือน) | ตั้งค่าง่ายผ่านหน้าเว็บ มี HTTPS + secret manager — ต้องใช้ **1 instance เท่านั้น** |

> **ข้อห้าม:** ห้าม deploy SQLite บน Serverless ที่ไม่มี persistent local disk (เช่น Vercel, Netlify) หรือ container หลาย replica ที่แชร์ NFS เพราะเสี่ยง lock และไฟล์ฐานข้อมูลเสียหาย

พร้อมเตรียม `Dockerfile`, `.dockerignore` และ `docker-compose.staging.yml` ที่ผูก volume ถาวร `/data` (`DATABASE_URL="file:/data/staging-qa.db"`) ไว้ใน branch นี้แล้วเพื่อให้ deploy ได้ทันทีหลังอนุมัติโฮสต์ (หมายเหตุ: บนเครื่องพัฒนา Windows นี้พบ Docker CLI แต่ **Docker Desktop Linux Engine ยังไม่ได้เปิดทำงาน** (`//./pipe/dockerDesktopLinuxEngine` ไม่พร้อม) จึงยังไม่ได้รัน `docker build` และเปิด container ทดสอบ volume รีสตาร์ตบนเครื่องนี้)

---

## 2. สิ่งที่ต้องให้เจ้าของบัญชีดำเนินการ (รายการเดียว — ห้ามส่งค่าลับในแชท)

ให้เจ้าของบัญชีกรอกค่าลับลงใน **Secret Manager ของโฮสต์โดยตรง** (ห้ามส่งรหัสผ่านหรือค่าลับผ่านแชท):

1. **อนุมัติและสร้างโฮสต์ Staging (HTTPS)** พร้อม Persistent Local Volume แยกจาก Production และแจ้ง URL staging (`https://<staging-host>`)
2. **ตั้งค่า Google Cloud OAuth (เข้าหน้า Google Cloud Console ด้วยบัญชีเจ้าของ):**
   - สร้าง OAuth 2.0 Client ID ประเภท **Web application**
   - เพิ่ม Authorized redirect URI: `https://<staging-host>/api/auth/google/callback`
   - เพิ่มอีเมลบัญชี QA ที่จะใช้ทดสอบใน Test Users (กรณีแอปยังอยู่ในโหมด Testing)
   - นำ `GOOGLE_CLIENT_ID` และ `GOOGLE_CLIENT_SECRET` ใส่ใน Secret Manager ของโฮสต์
3. **ตั้งค่าผู้ให้บริการส่งเมล (เข้าหน้าผู้ให้บริการด้วยบัญชีเจ้าของ):**
   - เตรียม HTTPS webhook endpoint ที่รับ JSON payload ของ `lib/mail.ts` และตอบ `2xx` โดยไม่ redirect
   - นำ `MAIL_WEBHOOK_URL`, `MAIL_FROM` และ `MAIL_API_KEY` (ถ้ามี) ใส่ใน Secret Manager ของโฮสต์
   - เตรียมกล่องอีเมล QA ที่เปิดอ่านได้จริง
4. **ตั้งค่าตัวแปรสภาพแวดล้อมบนโฮสต์ Staging:**
   - `APP_ORIGIN="https://<staging-host>"`
   - `DATABASE_URL="file:/data/staging-qa.db"` (ฐาน QA แยกจากฐานจริง)
   - `JWT_SECRET="<random-64-hex>"`
   - หลัง deploy ให้รัน `npx prisma migrate deploy` กับฐาน QA และรัน `node scripts/staging-preflight.cjs https://<staging-host>` (จาก `codex/staging-preflight` commit `61cd439`)

---

## 3. ผลตรวจรับรอบนี้ (แยกผลจำลองออกจากสิ่งที่รอ Staging จริง)

### 3.1 ผล `staging-preflight.cjs` (`http://127.0.0.1:3108 --allow-local`)
- `PASS` หน้าเข้าสู่ระบบ — `HTTP 200`
- `PASS` หน้าสมัครด้วยอีเมลพร้อมรับคำขอ — พบฟอร์มสมัครบัญชี (`HTTP 200`)
- `PASS` หน้าอ่านตารางเผยแพร่ปฏิเสธคำขอที่ยังไม่ได้เข้าสู่ระบบ — `HTTP 401`
- `FAIL` เริ่ม Google Sign-In และส่ง callback ตรงกับ origin — `HTTP 503` *(คาดการณ์ไว้แล้วเนื่องจากยังไม่ได้ตั้งค่า `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` จริง)*

### 3.2 สรุปผลตรวจรับรายข้อ

| หัวข้อ | สถานะ | วิธีทดสอบ / หลักฐาน |
| --- | --- | --- |
| **ฐาน SQLite QA + Migration + FK** | **ผ่าน (ฐานจำลอง)** | `npx prisma migrate deploy` บนฐาน QA แยกผ่าน, `PRAGMA foreign_key_check = 0` |
| **คงข้อมูลหลังรีสตาร์ตบริการ** | **ผ่าน (ฐานจำลอง)** | หยุดและเปิด `next start -p 3108` ใหม่บนฐาน QA เดิม — ฉบับเผยแพร่ v1, Viewer (4 คาบ) และครู (2 คาบ) ยังอ่านได้ครบ (`200`) |
| **สมัครด้วยอีเมล + ตั้งรหัสผ่าน + ปฏิเสธลิงก์ซ้ำ** | **ผ่าน (mock webhook 202 — ยังไม่ใช่อีเมลกล่องจริง)** | ส่งคำขอ `/api/auth/register` (`202`) → mock HTTP webhook รับลิงก์ → เปิดหน้าตั้งรหัสผ่านใน Chrome → ตั้งรหัสผ่าน → เข้า `/api/workspaces` (`200`) → ออก (`401`) → เข้ากลับ (`200`) → ใช้ลิงก์เดิมซ้ำถูกปฏิเสธ **`409`** (และยืนยันว่าถ้าไม่ตั้ง `MAIL_WEBHOOK_URL` บน production build ระบบคืน `503`) |
| **นำเข้า Excel + จัดตาราง (Owner ผ่าน Chrome + Legacy Admin + แยกสิทธิ์)** | **ผ่าน (ฐานจำลอง + Chrome จริง)** | Owner (`user_session`) อัปโหลดไฟล์ `.xlsx` ใน `/import` → ตรวจพรีวิว → ยืนยันนำเข้า → เปิด `/schedules` → จัดตารางสำเร็จ (`1` คาบในชุดงานของตน), Legacy Admin (`admin_session`) จัดตารางชุดงานเดิมได้ (`200`), ส่วน Viewer / Teacher / Outsider ถูกปฏิเสธ **`403`** ทุก route และ `npm run check` ผ่าน **149/149** (`npm run build` ผ่าน) |
| **Build และเปิด Docker Container + คงฉบับเผยแพร่หลังรีสตาร์ต (Volume แยก)** | **รอ Docker Engine / โฮสต์** | เพิ่ม `.dockerignore` แล้ว แต่ Docker Desktop Linux Engine บนเครื่องนี้ไม่ได้เปิดทำงาน (`//./pipe/dockerDesktopLinuxEngine` ไม่พบ) จึงต้องรันทดสอบ `docker compose -f docker-compose.staging.yml up -d --build` และรีสตาร์ตบนเครื่องที่เปิด Docker Engine หรือบนโฮสต์ staging ที่ได้รับอนุญาต |
| **ย้ายคาบร่วมแบบดูผลก่อนยืนยัน + เผยแพร่ (Owner)** | **ผ่าน (ฐานจำลอง)** | Owner เรียก `/api/schedules/replan/preview` → `confirm` (strategy `DIRECT`) → เผยแพร่ v1 (`200`) |
| **แยกสิทธิ์ Editor / Viewer / Teacher + Excel + PDF ภาษาไทย (Chrome จริง)** | **ผ่าน (ฐานจำลอง)** | **Editor:** เปิด `/publications` ไม่เห็นปุ่มเผยแพร่ และยิง publish ได้ `403`; **Viewer:** เข้า `/publications` ถูกส่งไป `/published-timetable`, ดาวน์โหลด Excel (4 แถว) + บันทึก PDF ภาษาไทยจริง (`97,200 bytes`, 1 หน้า), publish ได้ `403`; **Teacher:** เข้า `/publications` ถูกส่งไป `/published-timetable`, เห็นเฉพาะ 2 คาบร่วมของตน, ดาวน์โหลด Excel (2 แถว) + บันทึก PDF ภาษาไทยจริง (`89,078 bytes`, 1 หน้า), ขอของครูอื่น/ขอทั้งชุดงานได้ `403` |
| **ซ้อมกู้ Backup ของ Staging ลง SQLite ไฟล์ใหม่ + เปิดผ่านเว็บ** | **ผ่าน (ฐานจำลอง)** | `VACUUM INTO` (`409,600 bytes`, **`45.18 ms`**) → กู้ลงไฟล์ใหม่ (**`3.26 ms`**) → ตรวจ `PRAGMA integrity_check = ok`, `foreign_key_check = 0` (**`8.87 ms`**) → สตาร์ต `next start` ชี้ไฟล์ที่กู้คืนแล้ว Viewer และครูเปิดอ่านฉบับเผยแพร่ v1 ได้ (`200`) |
| **สมัครด้วยอีเมลเข้ากล่องจริง (Mail Provider จริง)** | **ยังไม่ได้ทดสอบ** | รอ URL staging HTTPS + ตั้งค่า Mail Provider จริง + กล่องอีเมล QA จริง |
| **Google Sign-In ด้วยบัญชีจริง (เจ้าของกรอกเอง)** | **ยังไม่ได้ทดสอบ** | รอ URL staging HTTPS + ตั้งค่า Google Cloud OAuth + เจ้าของบัญชี QA ลงชื่อเข้าใช้เอง |
| **ยืนยัน Deploy บนโฮสต์ HTTPS จริง** | **ยังไม่ได้ทดสอบ** | รออนุมัติโฮสต์ที่มี Persistent Local Volume สำหรับ SQLite |

### 3.3 การแก้ไขสิทธิ์ขั้นนำเข้าและจัดตาราง (ปิดข้อค้นพบเดิมแล้วบน `codex/staging-pilot`)

- **แก้ไขแล้ว:** ปรับ route ขั้นนำเข้าและจัดตารางทั้งหมด 8 เส้นทาง (`app/api/import/route.ts`, `app/api/generate/route.ts`, `app/api/generate-all/route.ts`, `app/api/schedules/route.ts`, `app/api/classgroups/route.ts`, `app/api/periods/route.ts`, `app/api/validate/route.ts`, `app/api/locked-slots/route.ts`) ให้ใช้ `authorizeWorkspaceAccess` (`workspace:read_draft` สำหรับ `GET` และ `workspace:write` สำหรับ `POST`/`DELETE`) และผูก preview HMAC token ใน `/api/import` ตามชนิด session (`admin_session` / `user_session`) + `workspaceId`
- **ผลตรวจรับ:**
  - `npm run check` (`tsc --noEmit` + unit/route tests รวมถึง `app/api/import/permissions.test.cjs`) ผ่าน **149/149**
  - `npm run build` ผ่านสมบูรณ์
  - ทดสอบบน Google Chrome จริง (`next start` + ฐาน SQLite QA แยก): **Owner** นำเข้า Excel และจัดตารางของชุดงานตนได้, **Legacy Admin** ใช้งานชุดงานเดิมได้ (`200`), และ **Viewer / ครู / คนนอกชุดงาน** ถูกปฏิเสธ **`403`**

## ผลตรวจรวมโดย Codex

- รวม `4eefc56` กับสคริปต์ preflight และคู่มือจาก `61cd439` ในสำเนาตรวจรับ เพิ่มรูปแบบ `.env*` และฐาน SQLite รวมไฟล์ประกอบทั้งที่รากและโฟลเดอร์ย่อยออกจาก Docker build context
- `npm run check` ผ่าน 149/149 และ production build ผ่าน HTTP ทดสอบด้วยบัญชี Owner เดียว นำเข้าและยืนยันห้อง จัดตาราง บันทึกร่าง และเผยแพร่สำเร็จ ส่วน Viewer ถูกปฏิเสธในขั้นนำเข้าและจัดตาราง
- `docker compose -f docker-compose.staging.yml config --quiet` ผ่านด้วยค่าจำลอง ยังต้องทดสอบการ build image การรัน container และความคงอยู่ของ volume ในระบบที่ Docker Engine พร้อม
- ทดสอบคำสั่ง preflight จากชุดรวมแล้ว ตรวจหน้า login และการจำกัดสิทธิ์ฉบับเผยแพร่ผ่าน ส่วน Google และฟอร์มสมัครถูกแจ้งว่ายังไม่พร้อมเมื่อไม่มีค่าตั้งต้นบริการจริง

---

## 4. ผลตรวจรับรอบวันที่ 30 พฤศจิกายน 2569 บน `codex/setup-development` @ `a330c55`

- **Commit ที่ใช้ตรวจรับ:** `a330c55` (`codex/setup-development`) ใน worktree แยก (`codex/staging-https-acceptance`)
- **URL Staging จริง (HTTPS):** **ยังไม่มีโฮสต์ทดสอบที่ได้รับอนุญาต** (ไม่พบ CLI โฮสต์ที่ผูกสิทธิ์ไว้และ `.env.local` ยังไม่มีค่า Google OAuth / Mail Provider จริง)
- **Production Build:** `npx prisma generate && npm run build` ผ่านสมบูรณ์

### 4.1 ผลตรวจแต่ละขั้น (แยกผลบนฐานจำลองออกจากส่วนที่ยังไม่ได้ทดสอบ)

| ขั้นการตรวจรับ | สถานะ | หลักฐาน / ข้อจำกัด |
| --- | --- | --- |
| **1. Docker Engine + Build/Run Container + Volume รีสตาร์ต** | **ติดสภาพแวดล้อมเครื่อง (ยังไม่ได้ทดสอบ Container)** | `docker compose -f docker-compose.staging.yml config --quiet` ผ่าน (`exit 0`) แต่เมื่อพยายามเริ่ม Docker Desktop บนเครื่อง Windows นี้ได้ผล `Error response from daemon: Docker Desktop is unable to start` จึงยังไม่ได้ build image, รัน container และทดสอบ volume รีสตาร์ตบน Docker |
| **2. Staging Preflight (`scripts/staging-preflight.cjs`)** | **ผ่านเฉพาะส่วนจำลอง (`--allow-local`)** | รัน `node scripts/staging-preflight.cjs http://127.0.0.1:3112 --allow-local` (ตั้ง mock mail webhook, ไม่ตั้ง Google OAuth) → `PASS` หน้าเข้าสู่ระบบ (`200`), `PASS` หน้าสมัครอีเมลพบฟอร์ม, `PASS` หน้าอ่านตารางเผยแพร่ปฏิเสธก่อนล็อกอิน (`401`), `FAIL` Google Sign-In (`503` ตามคาดเพราะยังไม่มี OAuth จริง) — รอทดสอบกับ `https://<staging-host>` จริง |
| **3. สมัครด้วยอีเมล + ตั้งรหัสผ่าน + ออก/เข้ากลับ + ปฏิเสธลิงก์ซ้ำ** | **ผ่านบนฐานจำลอง (mock webhook 202 — ยังไม่ใช่อีเมลกล่องจริง)** | `POST /api/auth/register` (`202`) → mock webhook รับลิงก์ `/verify-email?token=...` → เปิดหน้าตั้งรหัสผ่านใน Chrome จริง → ตั้งรหัสผ่าน (`200`) → เข้า `/api/workspaces` (`200`) → ออก (`401`) → เข้ากลับด้วย `/api/auth/email-login` (`200`) → ใช้ลิงก์เดิมซ้ำถูกปฏิเสธ **`409`** |
| **4. เส้นทางบัญชี Owner เดียว (Chrome จริง): นำเข้า Excel → จัดตาราง → ย้ายคาบร่วม → เผยแพร่** | **ผ่าน (ฐาน QA จำลอง + Chrome จริง)** | บัญชี Owner เดียว (`user_session`) อัปโหลด `subjects-shared.xlsx` (`COM101`, วิชาสามัญ) ใน `/import` → พรีวิว → ยืนยันนำเข้า → จัดตารางแบบจับคู่ (`ปวช.1/1` + `ปวช.1/2` เรียนร่วมกัน) และเห็นใน `/schedules` → ย้ายคาบร่วมผ่าน `replan/preview` + `replan/confirm` ไปยังวันจันทร์ คาบ 1 → บันทึกร่างและเผยแพร่ฉบับ `v2` สำเร็จ (`200`) |
| **5. บัญชีครูตรวจตาราง + ดาวน์โหลด Excel + PDF ภาษาไทย (Chrome จริง)** | **ผ่าน (ฐาน QA จำลอง + Chrome จริง)** | เปิด `/published-timetable` เห็นเฉพาะคาบสอนร่วม `COM101` ของตน (ไม่เห็น `DEP102` ของครูอื่น), ขอตารางทั้งชุดงาน/ของครูอื่นได้ **`403`**, ดาวน์โหลด Excel ได้ **1** แถวคาบร่วมที่ระบุทั้ง `ปวช.1/1` และ `ปวช.1/2` ตรงฉบับ, และพิมพ์ PDF ภาษาไทยผ่าน Chrome ได้ไฟล์ `%PDF-` สมบูรณ์ (`82,914 bytes`) |
| **6. คงฉบับเผยแพร่หลังรีสตาร์ตบริการ + ซ้อมกู้สำเนาลงไฟล์ QA ใหม่** | **ผ่าน (ฐาน QA จำลอง — ไม่ใช่ Docker Volume)** | รีสตาร์ต `next start` บนฐาน QA เดิม → ครูยังเปิดอ่านฉบับ `v2` ได้ (`200`); สำรองด้วย `VACUUM INTO` (`21.96 ms`) → กู้ลงไฟล์ QA ใหม่ (`1.52 ms`) → `PRAGMA integrity_check = ok`, `foreign_key_check = 0` → เปิด `next start` ชี้ไฟล์ที่กู้แล้วครูอ่านฉบับ `v2` ได้ครบ (`200`) |
| **7. สมัครด้วยอีเมลเข้ากล่องจริง / Google Sign-In บัญชีจริง / Deploy โฮสต์ HTTPS จริง** | **ยังไม่ได้ทดสอบ** | รอโฮสต์ HTTPS Staging ที่อนุมัติ, ค่า Google OAuth จริง, Mail Provider จริง และกล่องอีเมล QA จริง (ดูรายการเดียวที่เจ้าของต้องอนุมัติในหัวข้อ 2 ด้านบน) |
