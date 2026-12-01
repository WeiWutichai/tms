# HANDOFF — ส่งต่องานให้คนใหม่หรือ AI session ใหม่

> อ่านไฟล์นี้ 10 นาทีแล้วควรรู้ว่า "โปรเจกต์อยู่ตรงไหน ทำอะไรต่อ ห้ามทำอะไร และหาอะไรที่ไหน" · สถานะล่าสุดอยู่ใน `PROGRESS.md` (ไฟล์นี้ไม่ซ้ำรายละเอียดนั้น)

## 1. โปรเจกต์คืออะไร (3 บรรทัด)

TMS แบบ SaaS หลายบริษัทในระบบเดียว สำหรับบริษัทขนส่งทางบกไทย 10–200 คัน (รถบริษัท + รถร่วม) ของ Innovera · เจ้าของสินค้า (PO) = Wei · stack = NestJS + Prisma + PostgreSQL (shared schema + RLS) / React + TypeScript + Vite · เฟส 0 = standalone core ให้ tenant จริงออกเอกสารภาษีครบ 1 รอบเดือน แล้วต่อ KRS connector ปิดงวด 2 เดือน (`PLAN.md` §2, ทางเลือก C)

## 2. ลำดับอ่าน (อ่านแค่นี้ก่อนเริ่มงานใดก็ตาม)

1. `PROGRESS.md` — สถานะ, คำถามค้าง, บันทึกล่าสุด
2. `PLAN.md` — แผนเฟส 0, §1.1 สิ่งที่ยังขาด, §8 สิ่งที่ต้องทำ
3. `CLAUDE.md` — กติกาที่ห้ามละเมิดและลำดับความสำคัญของเอกสาร (ใช้กับคนด้วย ไม่ใช่แค่ AI)
4. `plan/10-engineering-loop.md` — วิธีทำงาน plan → dev → QA → deploy
5. `plan/00-source-of-truth.md` → แล้วค่อยเปิด `docs/`, `spec/`, `plan/01` ตามงานที่จะทำ

## 3. แผนที่โฟลเดอร์

| ที่ | คืออะไร | ใครแก้ |
|---|---|---|
| `docs/` | ข้อกำหนด v2 ของ PO: สถาปัตยกรรม (01), product/commercial (02), design brief (03), functional requirements P0/P1/P2 + รายการ K "ไม่ทำ" (04) — **ชนะเมื่อขัดกับ spec** | PO (ทีมเสนอแก้ผ่าน PR/คำถาม) |
| `spec/` | Function spec ระดับหน้าจอ/ฟิลด์/เกณฑ์ตรวจรับ 13 ไฟล์ — เขียนจากต้นแบบก่อนอ่าน docs จึงมีจุดขัดกัน (รายการใน `plan/00a`, `00b`) | ทีม (งาน ST0-T19 แก้ให้ตรง docs) |
| `plan/` | แผนเฟส 0: reconcile (00a/00b), backlog 204 งาน (01), ADR (02), test plan (03), risk (04), decisions 52 ข้อ (05), คำถามถึงนักบัญชี/ทนาย/KRS (06–08), pilot (09), loop วิศวกรรม (10), templates, sign-offs | ทีม + PO |
| `research/` | ข้อเท็จจริงและที่มา: ภาษีไทย (`thai-tax-docs-research.md`), API benchmark, ราคา, payment gateway, ตรวจบริษัท, TRCloud API/MCP, AI/MCP plan, **บันทึกทุกรอบ Claude Design** (`design-briefs.md`) | ใครก็ได้ (ต้องแยก FACT/OPINION) |
| `design/` | ต้นแบบ UI ที่ export จาก Claude Design 10 พ.ย. (เปิดด้วย http server ตาม `design/README.md`) — **ทำ UI ตามนี้อย่างเคร่งครัด** ยกเว้นกฎธุรกิจ/ภาษี/สถานะ/สิทธิ์ที่ยึด docs/spec · ต้นฉบับบน Claude Design ปิดบริการ 14 ธ.ค. 2569 | PO |
| `apps/api` | NestJS 11 + Prisma 6 — `/v1`, RLS, idempotency, cursor, ETag, state machine, job queue (+ `src/worker.ts`), PDF engine (`src/pdf`), test ใน `test/` | ทีม |
| `apps/web` | React 18 + Vite 6 — shell ตามต้นแบบ, i18n (`src/i18n`), หน้า "ระบบดีไซน์" + ตัวอย่างนิติบุคคล | ทีม |
| `apps/driver` | แอปคนขับ (เฟส 2) — React Native + Expo SDK 58 (TypeScript), Android ก่อน · tokens จาก `TMS Driver App.dc.html` (`src/theme`), ข้อความ `src/i18n/th.ts`, เรียก `/v1` ผ่าน `@tms/contracts` · วิธีรันใน `apps/driver/README.md` | ทีม |
| `packages/domain` | เงิน (สตางค์ bigint), ภาษีต่อบรรทัด, state machine — ไม่มี I/O | ทีม (TL review) |
| `packages/ui` | design system ที่พอร์ตจากต้นแบบ (ค่าตรงต้นแบบ) | ทีม |
| `packages/contracts` | `openapi.json` + client ที่ generate | generate อัตโนมัติ |
| `infra/` | docker compose (project `tms`, พอร์ต 54329) + role ฐานข้อมูล | ทีม |

## 4. งานถัดไป (ตามลำดับ)

ดู `PLAN.md` §8 — สรุป: (1) ระบุทีม + เปิดที่เก็บโค้ด/CI/บอร์ด (2) PO ส่งคำถาม `plan/06`–`08` และขอตัวอย่างเอกสารจริง (3) เปิดบัญชี cloud (4) เริ่ม ST0 ตาม `plan/01` ST0-T01 → T02 → T04 → T05 → T06 โดยใช้ loop ใน `plan/10`

ST0 เริ่มแล้ว 10 พ.ย. — งานที่เหลือของ ST0 ดูตารางใน `PROGRESS.md` (T01 บางส่วน, T03 บางส่วน, T18 รอ PO, T19 ยังไม่เริ่ม) · วิธีรันทั้งหมดอยู่ใน `CLAUDE.md` §คำสั่ง

## 5. ข้อห้ามและกับดักที่เคยเจอ

- **อย่าตอบว่า "ไม่มีเอกสาร" โดยไม่ค้นทั้งโฟลเดอร์** — เคยพลาดบอกว่าไม่มี function spec ทั้งที่ `docs/04` มีอยู่
- **อย่าเอา spec ชนะ docs** และอย่าเลือกเองเมื่อขัดกัน → เพิ่มใน `plan/00a`/`00b` แล้วถาม PO
- **อย่าแต่งกฎภาษี** — ข้อเท็จจริงอยู่ใน `research/thai-tax-docs-research.md`; ค่าที่ยังไม่แน่ใจต้องเป็นคำถามถึงนักบัญชี (`plan/06`)
- **อย่า hard-code ERP ใด** — KRS เป็น adapter ตัวหนึ่งหลัง `ErpAdapter`; ทุก flow ต้องจบได้แบบ standalone
- **อย่าส่งอีเมล/ข้อความแทน PO** — ชุดคำถาม 06–08 ให้ PO ส่งเอง
- **อย่าทำงานนอก backlog เฟส 0** แม้มีดีไซน์แล้ว (แอปคนขับ, 3D, AI, custom fields ฯลฯ) → "ผู้สมัครเพิ่ม" ใน `plan/01` §5
- **เครื่องนี้มีโปรเจกต์อื่นใช้ Docker/พอร์ตอยู่มาก** — compose ต้องมี `name:` ของตัวเองเสมอ (เคยทำให้ container ของ PropSpace ถูกแทนที่), ตรวจพอร์ตว่างก่อนใช้ (`lsof -iTCP:<port> -sTCP:LISTEN`) — 3000, 3100, 5432, 5433 มีคนใช้แล้ว
- **อย่าใช้ `tsx` รัน NestJS** — ไม่มี decorator metadata ทำให้ DI/Swagger พัง ใช้ `node -r @swc-node/register` (script ใน package.json ตั้งไว้แล้ว)
- **Prisma บล็อก `migrate reset` ถ้าไม่มีคนยืนยัน** — อย่าแก้ migration ที่ deploy แล้ว ให้สร้าง migration ใหม่
- **อย่าปรับหน้าตา UI เอง** — ต้องตรงต้นแบบ `design/prototype/` อย่างเคร่งครัด; ต่างได้เฉพาะข้อยกเว้นใน `design/README.md`
- **deploy หลัง load balancer ต้องตั้ง `TRUST_PROXY`** (ST7-T01) — ไม่ตั้ง = นอก dev/test ไม่เชื่อ X-Forwarded-For (IP ทุกคำขอ = IP ของ LB: rate limit ต่อ IP/IP allowlist ของ API key ใช้ไม่ได้ตามตั้งใจ) · และต้องตั้ง `API_KEY_PEPPER` + `OAUTH_SIGNING_KEYS_DIR` ไม่งั้น API ไม่ยอมเริ่ม — ดู `.env.example`
- **UAT / production ต้องตั้ง `TRUST_PROXY` และกุญแจจริง (ST9-T13 รอบสุดท้าย):** เพดานต่อ IP ของ `/v1/public/*`, `/v1/platform/auth/*`, `/v1/auth/invitations/*` = 60 ครั้ง/นาที/IP นอก dev/test (ตัวนับแยกต่อกลุ่ม · ปรับด้วย `PUBLIC_RATE_LIMIT_PER_MIN`) — ไม่ตั้ง `TRUST_PROXY` = ผู้ใช้ทุกคนใช้เพดานเดียวกัน (IP ของ load balancer) · `FIELD_ENCRYPTION_KEYS` / `BLIND_INDEX_KEY` ห้ามใช้ค่าจาก `.env.example` (API/worker ไม่ยอมเริ่ม) · ตั้ง `NODE_ENV` ชัด ๆ ทุก process และทุกสคริปต์ (seed, `scripts/platform-user.ts`) — ไม่ตั้ง = ถือว่าไม่ใช่ dev (fail closed)
- **หน้าติดตามสาธารณะ (ST4-T14)** ล็อกค้นผิด 5 ครั้ง/ชม. ต่อ IP (EXE-062) — ไม่ตั้ง `TRUST_PROXY` = ผู้รับทุกคนเป็น IP ของ load balancer ล็อกพร้อมกันทั้งระบบ · ผู้รับหลัง CGNAT เดียวกันใช้เพดานร่วมกัน (ยอมรับตาม spec/12 §3) · ตัวนับอยู่ในหน่วยความจำต่อ instance — หลาย instance ให้ตั้งที่ WAF ซ้อน
- **อย่าใช้ tile แผนที่สาธารณะของ OSM ใน production** (ต้นแบบใช้ชั่วคราว) — D-31/D-52
- **อย่าใช้โค้ด/โมเดลจาก repo อ้างอิงที่ไม่มี license** (เช่น ตัวอย่าง 3D ของ BC WareHouse)
- **อย่าเอา key เก่าออกจาก `FIELD_ENCRYPTION_KEYS`** — งานเข้ารหัสใหม่ตอนหมุน key มีเฉพาะ credential ของ connector (`ConnectorsService.reencryptCredentials`, ST7-T14); TOTP, เลขบัตรคนขับ, เลขบัญชี/เลขภาษีรถร่วม, secret webhook, token LINE, PIN POD ยังเข้ารหัสด้วย key เดิม — [OPEN] ต้องมีงานเข้ารหัสใหม่ทั้งระบบ (ST9 / runbook ops) ก่อน
- **ตั้ง `NODE_ENV` ของ staging ให้ไม่ใช่ `production`** (เช่น `staging`) ถ้าต้องการ DemoProvider — `NODE_ENV=production` ปิด demo เสมอแม้ตั้ง `ERP_DEMO_ADAPTERS=1`
- ดีไซน์ต้องไม่ดูเป็น AI: ไม่มี gradient ม่วง, glassmorphism, emoji, eyebrow label, icon grid ซ้ำ ๆ; ฟอนต์ IBM Plex Sans Thai Looped; น้ำหนักไม่เกิน 600

## 5.1 ทำงานขนานหลาย worktree (lane)

แต่ละ worktree ใช้ฐานข้อมูลและพอร์ตของตัวเอง ("lane") จึงรัน dev server / `pnpm test` / `pnpm ci:local` พร้อมกันได้โดยไม่ชนกัน — ใช้ PostgreSQL container เดียวกัน (`pnpm db:up`) แยกกันที่ชื่อฐาน

```bash
git worktree add .claude/worktrees/<ชื่อ> -b <branch> origin/main && cd .claude/worktrees/<ชื่อ>
pnpm install
bash scripts/lane-init.sh l2 4600    # เขียน .env + สร้างฐาน tms_l2 + migrate + seed (รันซ้ำได้ ไม่ลบอะไร)
pnpm ci:local                        # ใช้ tms_l2_test / tms_l2_e2e + พอร์ต E2E 4600/4601
```

- `lane-init.sh <lane> <portBase>` ตั้งใน `.env`: `DATABASE_URL`/`APP_DATABASE_URL`/`PLATFORM_DATABASE_URL` → ฐาน `tms_<lane>` · `E2E_API_PORT`=base · `E2E_WEB_PORT`=base+1 · `API_PORT`=base+2 · `WEB_PORT`=base+3 (เตือนถ้าพอร์ตมีคนใช้)
- ฐาน test/e2e ตามชื่อฐานใน `DATABASE_URL` เสมอ: `<ฐาน>_test` (vitest `apps/api/test/env.ts`) · `<ฐาน>_e2e` (`apps/web/e2e/prepare.mjs`) — สร้างเองตอนรัน; ค่าเริ่มต้น `tms` → `tms_test` / `tms_e2e` เหมือนเดิม · สร้าง/ล้างได้เฉพาะฐานที่ลงท้าย `_test`/`_e2e`/`_qa`
- พอร์ต E2E: `E2E_API_PORT` (4510) / `E2E_WEB_PORT` (4520) จาก env หรือ `.env` (`apps/web/playwright.config.ts` → spec ใช้ `E2E_WEB` จาก `e2e/fixtures.ts`) · web dev อ่าน `WEB_PORT` (4420) และ proxy `/v1` → `VITE_API_TARGET` หรือ `API_PORT` (4410) จาก `.env` ราก · สคริปต์ `compare-*.mjs` ใช้ `WEB` หรือ `WEB_PORT`
- API dev/worker ไม่อ่าน `.env` เอง: `set -a; . ./.env; set +a; pnpm --filter @tms/api dev`
- อย่าตั้ง `PUBLIC_WEB_BASE_URL` ใน `.env` ของ lane (test ตรวจลิงก์ค่าเริ่มต้น 4420) — ลิงก์ในอีเมลของ API dev ใน lane จึงชี้ 4420 ให้แก้พอร์ตเองตอนเปิด
- ลบ lane: ลบ worktree แล้ว `DROP DATABASE tms_<lane>, tms_<lane>_test, tms_<lane>_e2e` (ห้ามแตะ `tms`)

## 6. วิธีทำงานกับ Claude Design (ถ้าต้องส่งรอบต่อ)

- เปิดไฟล์ด้วย URL โปรเจกต์ + `?file=<ชื่อไฟล์>.dc.html`; ต่อ `&present=1` เพื่อดูแบบใช้งานจริง
- คำสั่งยาว: วางเป็น "Pasted text" แล้วพิมพ์โน้ตสั้นกำกับ; ส่งทีละเรื่องไม่เกิน ~15 ข้อ ไม่งั้นค้าง/ทำครึ่งเดียว
- ทุกคำสั่งต้องลงท้าย: "แก้ทีละส่วน ตรวจ console ไม่ให้หน้าเดิมพัง, รายงานสิ่งที่ทำไม่ได้"
- หลังเสร็จ: เปิด Present mode ตรวจเองก่อนรายงาน PO และบันทึกใน `research/design-briefs.md` ทุกครั้ง (รอบ + วันที่ + สิ่งที่สั่ง + ผลตรวจ)
- แชตยาว > ~400k tokens จะช้า — เปิด New chat (ระบบพกสรุปให้)

## 7. วิธีอัปเดตไฟล์ส่งต่อ (ทุกคน ทุก session)

1. จบงาน → เพิ่มบรรทัดใน `PROGRESS.md` "บันทึกรายวัน" (ทำอะไร, ไฟล์ไหน, ค้างอะไร) และแก้ตาราง "สถานะรวม"/"คำถามค้าง" ถ้าเปลี่ยน
2. คำตอบจาก PO/คนนอก → บันทึกในไฟล์ต้นทาง (`plan/05`–`08`) ก่อน แล้วแก้ `docs/`/`spec/` ให้ตรง — ไม่ปล่อยไว้ในแชต
3. ตัดสินใจเทคนิคใหม่ → ADR ใน `plan/02` (ย้ายไป `docs/adr/` เมื่อมี repo)
4. ไฟล์นี้แก้เฉพาะเมื่อ "วิธีทำงาน/แผนที่โฟลเดอร์/ข้อห้าม" เปลี่ยน

## 8. ผู้ติดต่อและช่องทาง

| บทบาท | ชื่อ | ช่องทาง |
|---|---|---|
| PO | Wei (Innovera) | *เติม* |
| TL | *ยังไม่ระบุ* | |
| นักบัญชีของ tenant นำร่อง | *ยังไม่ระบุ* | |
| ทีม KRS | *ยังไม่ระบุ* | |
| ทนาย/PDPA | *ยังไม่ระบุ* | |
