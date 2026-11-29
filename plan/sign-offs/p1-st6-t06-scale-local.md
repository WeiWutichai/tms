# P1-ST6-T06 ทดสอบขนาด 100 tenant / 50,000 ใบสั่งต่อเดือน — รอบในเครื่อง (local)

> สถานะ: **รันในเครื่องแล้ว 29 พ.ย. 2569 — ผ่านเป้าทุกข้อหลังแก้ 3 จุดใน PR นี้ · รอบ staging (X-01) ยัง OPEN**
> ที่มาของเป้า: `plan/13` แถว P1-ST6-T06 (cron เฟส 1 ครบใน < 10 นาทีที่ 100 tenant · round-robin ต่อ tenant ไม่ starve) ·
> `spec/11` §8 NFR-703 (list p95 ≤ 300 ms, p99 ≤ 800 ms) / NFR-704 (อ่านรายการเดียว p95 ≤ 200 ms) — ทั้งหมด [PROPOSED] · `docs/02` §4 Fairness
> แยก **FACT** (วัด/อ่านจากโค้ดหรือ EXPLAIN จริง) กับ **ข้อเสนอ** ชัดเจน

## 1. สรุป

| # | เป้า | ผล (รอบสุดท้าย r3 หลังแก้) | สถานะ |
|---|---|---|---|
| 1 | cron เฟส 1 ทุกตัว < 10 นาทีที่ 100 tenant | รอบกลางเดือน **2.3 วิ** · รอบสิ้นเดือน (ปิดยอด พ.ย. 100 ราย + เลื่อนรอบบิล 86 ราย) **6.0 วิ** · รันซ้ำ 0.5 วิ | **ผ่าน** (ห่างเป้า ~100 เท่า) |
| 2 | cron round-robin ต่อ tenant ไม่ starve | ปิดยอดต่อ tenant: รายใหญ่ max 243 ms · รายเล็ก p95 51 ms · 100/100 ปิดครบ · คิว job: รายใหญ่ค้าง 1,000 งาน + รายอื่น 99 ราย × 1 งาน → **99 รายได้คิวภายใน 100 claim แรก** (รายใหญ่ได้ 1) | **ผ่าน** |
| 3 | คิว job: เวลา claim | **ก่อนแก้ p50 419 / p95 529 ms ต่อ claim (~2.4 งาน/วิ)** → หลังแก้ p50 4.4 / p95 9.0 ms | **ผ่านหลังแก้** (§4.1) |
| 4 | NFR-704 อ่านรายการเดียว p95 ≤ 200 ms | `GET /v1/billing/summary` รายใหญ่ **ก่อนแก้ p95 490 ms** → หลังแก้ 45 ms · อื่น ๆ ≤ 57 ms | **ผ่านหลังแก้** (§4.2) |
| 5 | NFR-703 list p95 ≤ 300 / p99 ≤ 800 ms | `GET /v1/usage/active-vehicles` รายใหญ่ (200 แถว) **ก่อนแก้ p95 344 ms** → หลังแก้ 129 ms · Console ทุก list ≤ 72 ms | **ผ่านหลังแก้** (§4.2) |
| 6 | ผสมพร้อมกัน (10 tenant + Console 2 คน, 45 วิ) | 1,453 คำขอ ~32 คำขอ/วิ: p50 19 · **p95 64** · p99 100 · max 295 ms · error 37 = `403 tenant_suspended` ทั้งหมด (tenant ที่ cron เพิ่งระงับ — ถูกต้อง) | **ผ่าน** |

**FACT — เครื่อง:** Apple M2 8 core · RAM 16 GB · macOS (darwin 27.2.0 arm64) · Node v22.23.5 · PostgreSQL 16.13 (Docker,
`shared_buffers` 128 MB, `work_mem` 4 MB, `max_connections` 100) · **เครื่องใช้ร่วมกับ lane อื่น** (Playwright/tsc ของ lane อื่นรันอยู่):
load average 1 นาทีตอนเริ่มรอบ r3 = 8.5 (ช่วงก่อนหน้าขึ้นถึง 130 จาก lane อื่น — ไม่ได้วัดช่วงนั้น) · ระหว่างผสมพร้อมกัน 9.1–9.6

**FACT — local ไม่ใช่ staging:** ฐาน/API/worker อยู่เครื่องเดียวกัน ไม่มี network latency, ไม่มี load balancer, PostgreSQL ค่าเริ่ม Docker ·
ไม่ได้ใช้ k6 (ไม่มีในเครื่อง — `which k6` ไม่พบ, ไม่ติดตั้ง system package) → ใช้ตัววัดของ repo (`apps/api/scripts/perf/`, HTTP จริงด้วย `fetch`
แบบเดียวกับ ST9-T17) · **รอบ staging + k6 ตาม backlog ยัง OPEN (ขวางด้วย X-01)**

## 2. วิธีวัด (รันซ้ำได้)

```
pnpm --filter @tms/api perf scale          # perf seed (แม่แบบ) → scale-seed (100 tenant) → scale-run
pnpm --filter @tms/api perf scale-seed     # ต่อจาก `perf seed` เท่านั้น (ฐาน *_perf ใหม่)
pnpm --filter @tms/api perf scale-run      # ธง: --only=crons,endpoints · --n=30 · --mixed-secs=45 · --out=ไฟล์
# ใน lane: PERF_API_PORT=<พอร์ตของ lane> PERF_RECEIVER_PORT=<พอร์ตของ lane> (รอบนี้ 6860/6861)
```

- ฐาน: `<ฐาน dev>_perf` (รอบนี้ `tms_p1e1_perf`) — ตัวเรียกปฏิเสธฐานที่ไม่ลงท้าย `_perf` · ไม่แตะฐาน dev/test/e2e และฐานของ lane อื่น
- ไม่อยู่ใน `pnpm ci:local` · ผล JSON ที่ `apps/api/.data/perf/scale-r*.json` (ไม่ commit)
- ไฟล์: `apps/api/scripts/perf/scale.ts` (ใหม่) · `cli.mjs` (คำสั่ง scale*) · `seed.ts` (แก้ — ดู §4.3)

### 2.1 ข้อมูล (`scale.ts seed`) — ผลเท่าเดิมทุกครั้ง (ไม่มีค่าสุ่ม)

| ชุดข้อมูล | จำนวน |
|---|---|
| tenant | 100 (รายใหญ่ 3 × 6,000 ใบสั่ง/เดือน, 200 คัน, ผู้ใช้ 30 · กลาง 12 × 1,500, 60 คัน, 10 คน · เล็ก 85 × 50–280 (เฉลี่ย 165), 15 คัน, 3 คน) — รายใหญ่/กลางกระจายต้น-กลาง-ท้ายลำดับสร้าง |
| ใบสั่ง = DO = เที่ยว (+ จุด/บรรทัด/ราคา/บรรทัดรายได้) | ต.ค. 2569 **49,821** · พ.ย. 2569 **49,821** (+ 10,002 ของแม่แบบ ST9-T17) = รวม 109,644 ต่อชนิด |
| สถานะงาน พ.ย. | ส่งบัญชี/วางบิลแล้ว 70% · รอหลักฐาน 10% · กำลังวิ่ง 10% · วางแผน 10% (ต.ค. ปิดครบ) |
| ใบแจ้งหนี้ของลูกค้า tenant | ใบสั่ง/10 ต่อเดือน (ISSUED 40% / PAID 60%) — รวม 19,887 |
| รถ / รถ active | 2,595 คัน · `active_vehicle_usage` 5,059 แถว (ต.ค. 2,595 · พ.ย. 2,464 — นับด้วย `tms_active_vehicle_recount_all` ของ 0190) |
| ประวัติ job (SUCCEEDED) | 9,889 (ใบละ 1 งาน) |
| ใบแจ้งหนี้ค่าบริการ (platform_invoice) | 172 (ต.ค. + พ.ย. ต่อ tenant ที่จ่ายเงิน) |
| สถานการณ์ tenant | active 70 · **ค้างชำระ 12** (ใบ พ.ย. ค้าง ครบกำหนด 5 ต.ค.–18 พ.ย. → past_due / read_only / suspended) · ทดลองใช้หมดแล้ว เลือกแพ็กเกจ 4 / ไม่เลือก 4 · ทดลองใช้อยู่ 6 · เลยวันใช้งานได้ถึง 2 · ขอยกเลิกสิ้นรอบ 2 |

ข้อจำกัด (FACT): แถวงานที่ clone ยังอ้างลูกค้า/จุดรับส่ง/ประเภทรถ/หน่วยของ tenant แม่แบบ (FK ไม่ผูก tenant; bulk ด้วย
`session_replication_role = replica`) — ไม่มีผลกับ cron/endpoint ที่วัด (ไม่อ่านลูกค้า) · รถ clone ต่อ tenant (เที่ยวผูกรถของ tenant ตัวเอง)

### 2.2 การวัด (`scale.ts run`)

1. **cron** (Nest application context เดียวกับ worker, role platform) — ลำดับเดียวกับ `worker.ts`: `serviceUntil.expireDue` → `lifecycle.sweep` →
   `dunning.sweep` → `planChanges.applyDue` → `planMigrations.tick` → `overview.snapshot` (KPI) → `usage.scheduleDue` (ปิดยอด) → `usage.rollupDaily` →
   `quotaAlerts.scheduleDue` · เรียกงานจริงของแต่ละตัวตรง ๆ (ข้ามประตู "วันละครั้ง/ตั้งแต่ HH:MM" ของ scheduleDue) · นาฬิกาฉีด 3 รอบ:
   30 พ.ย. 10:00 · 1 ธ.ค. 09:00 (สิ้นเดือน) · 1 ธ.ค. 09:10 (รันซ้ำ)
2. **fairness:** เวลาปิดยอดต่อ tenant (ห่อ `finalize`) · คิว job: รายใหญ่ 1,000 งานค้าง + 99 ราย × 1 งาน แล้ว `JobQueue.claim()` จนทุกรายได้คิว
3. **endpoint:** API process แยก (`src/main.ts`, role แอป + RLS, rate limit เปิด) ยิงทีละคำขอ 30 ครั้ง/รายการ (warm 3) + ผสมพร้อมกัน 45 วิ

## 3. ผลละเอียด (รอบ r3 หลังแก้)

### 3.1 cron (วินาที)

| cron | 30 พ.ย. 10:00 | 1 ธ.ค. 09:00 | ผลที่ทำ |
|---|---|---|---|
| serviceUntil.expireDue | 0.29 | 0.00 | ระงับ 10 ราย (เลยวัน 2 + ทดลองใช้หมด 8) |
| lifecycle.sweep | 0.43 | 0.09 | 12 ราย 33 ขั้น (active → past_due → read_only → suspended) |
| dunning.sweep | 0.22 | 0.11 | เตือน 12 + 1 |
| planChanges.applyDue | 0.00 | 0.88 | เลื่อนรอบบิล/ยกเลิกสิ้นรอบ 86 ราย |
| planMigrations.tick | 0.03 | 0.00 | — |
| overview.snapshot (KPI) | 0.04 | 0.03 | snapshot ชั่วโมง |
| usage.scheduleDue (ปิดยอด) | 0.00 | **3.63** | ปิดยอด พ.ย. 100/100 ราย (recompute DO/ใบแจ้งหนี้ทั้งเดือน ~50,000 DO) |
| usage.rollupDaily | 0.11 | 0.17 | set-based ทุก tenant |
| quotaAlerts.scheduleDue | 1.22 | 1.07 | แจ้ง 3 ราย |
| **รวม** | **2.3** | **6.0** | รันซ้ำ 09:10 = 0.5 วิ (ไม่มีงานซ้ำ) |

### 3.2 fairness

- **ปิดยอดต่อ tenant (ms):** รายใหญ่ 133 / 170 / 243 · กลาง p50 56 max 324 · เล็ก p50 22 p95 51 max 110 · ทุกรายปิดในธุรกรรมของตัวเอง
  (FACT จากโค้ด: `scheduleDue` วนตาม `created_at` ทีละ tenant, `try/catch` ต่อราย — รายหนึ่งล้มไม่หยุดรายอื่น; ทุก cron เฟส 1 ใช้แบบเดียวกัน
  ยกเว้น `rollupDaily` ที่เป็น set-based คำสั่งเดียว) → รายใหญ่ที่สุดทำให้รายอื่นรอเพิ่มไม่เกิน ~0.25 วิ
- **คิว job (round-robin `JobQueue.claim`):** 100 claim แรกได้ครบ 99 ราย + รายใหญ่ 1 งาน (ไม่ starve) · claim p50 4.4 / p95 9.0 / max 13 ms

### 3.3 endpoint (ms, n = 30 ต่อรายการ)

| endpoint | ผู้เรียก | p50 | p95 | p99 | เป้า |
|---|---|---|---|---|---|
| `GET /v1/billing/summary` | รายใหญ่ / กลาง / เล็ก | 28 / 32 / 18 | **45** / 44 / 57 | 45 / 119 / 65 | NFR-704 ≤ 200 |
| `GET /v1/billing/invoices` | รายใหญ่ / กลาง / เล็ก | 10 / 10 / 7 | 42 / 41 / 25 | 57 / 46 / 58 | NFR-703 ≤ 300 |
| `GET /v1/usage/metrics?period=2026-11` | รายใหญ่ / กลาง / เล็ก | 15 / 9 / 14 | 32 / 19 / 28 | 42 / 26 / 34 | NFR-704 |
| `GET /v1/usage/active-vehicles?period=2026-11` | รายใหญ่ (200 แถว) / กลาง / เล็ก | 92 / 25 / 25 | **129** / 45 / 34 | 162 / 74 / 35 | NFR-703 |
| `GET /v1/platform/tenants?limit=50` / `limit=200` | Console | 14 / 11 | 32 / 29 | 36 / 33 | NFR-703 |
| `GET /v1/platform/tenants/{id}` | Console | 23 | 45 | 54 | NFR-704 |
| `GET /v1/platform/overview` (KPI) | Console | 5 | 7 | 9 | NFR-704 |
| `GET /v1/platform/dunning/aging` | Console | 7 | 11 | 49 | NFR-703 |
| `GET /v1/platform/billing/estimates?period=2026-11` | Console | 18 | 39 | 41 | NFR-703 |
| `GET /v1/platform/invoices` | Console | 11 | 17 | 41 | NFR-703 |
| `GET /v1/platform/tenants/{id}/usage/metrics` | Console | 4 | 6 | 15 | NFR-704 |
| `GET /v1/platform/tenants/{id}/usage/active-vehicles` | Console (รายใหญ่) | 50 | 72 | 79 | NFR-703 |

## 4. สิ่งที่พบและแก้ใน PR นี้

### 4.1 คิว job: claim ช้าเมื่อ tenant มีงานค้างมาก (migration **0212**)

- **FACT (ก่อนแก้ r2):** รายใหญ่ค้าง 1,000 งาน + ประวัติ 1,200 → `JobQueue.claim()` p50 419 / p95 529 ms (99 ราย × 1 งานใช้ 42.7 วิ)
- **สาเหตุ (EXPLAIN):** round-robin หา `max(started_at)` ของ tenant ใน LATERAL ต่อผู้สมัครแต่ละแถว ด้วย index `(tenant_id, created_at)` →
  ไล่งานทั้งหมดของ tenant ทุกแถวผู้สมัคร (O(งานค้าง × งานของ tenant))
- **แก้:** index `job (tenant_id, started_at)` (`0212_job_round_robin_index`, `@@index([tenantId, startedAt])`) → max เป็น index-only scan 1 แถว ·
  EXPLAIN 1,000 งานค้าง: 34 ms → 3 ms · วัดจริง claim p50 4.4 ms · query/ลำดับการหยิบไม่เปลี่ยน (test `jobs.test.ts` ผ่าน)

### 4.2 รถ active: นับเที่ยวต่อทะเบียนช้าใน tenant ใหญ่ (ไม่มี migration)

- **FACT (ก่อนแก้ r2):** `GET /v1/billing/summary` รายใหญ่ p95 490 ms (> 200) · `GET /v1/usage/active-vehicles` รายใหญ่ p95 344 ms (> 300)
- **สาเหตุ (EXPLAIN ANALYZE, 15,000 เที่ยว/เดือน):** `readActiveVehicles` นับเที่ยวต่อทะเบียนด้วย `trip × (2 กติกา)` → คำนวณ `tms_trip_usage_key`
  (regexp) และ `tms_trip_is_sample` ต่อแถว × 2 = ~30,000 ครั้ง → 200 ms · และสรุปบิลใช้แค่จำนวนรถแต่จ่ายค่านับเที่ยวด้วย
- **แก้ (`apps/api/src/modules/usage/active-vehicles.ts`):** (1) `tripCountsByKey` คำนวณ key ครั้งเดียวต่อเที่ยว + `count(*) FILTER` ต่อกติกา ·
  ตรวจเที่ยวตัวอย่างต่อแถวเฉพาะ tenant ที่มี `sample_record` ของรถ/รถร่วม (`tms_trip_is_sample` เป็นเท็จเสมอเมื่อไม่มี — ตรวจครั้งเดียว)
  (2) ตัวเลือก `tripCounts: false` — สรุปบิล (`BillingAccountService.summary`) และ dialog ดาวน์เกรด (`PlanChangeService.usageContext`) ไม่นับเที่ยว
  (ใช้แค่จำนวนรถ) · ผล: summary p95 490 → 45 ms · active-vehicles p95 344 → 129 ms · ความหมายเท่าเดิม (test เดิม + test ใหม่ใน `active-vehicle-usage.test.ts`)

### 4.3 seed เดิมของ ST9-T17 ค้างเกิน 15 นาที (สคริปต์ perf เท่านั้น)

- **FACT:** `perf seed` (ST9-T17) clone 10,000 เที่ยวในธุรกรรมเดียว — trigger นับรถ active (0190, มาทีหลัง ST9-T17) ทำงานต่อแถวด้วยแผนของตารางว่าง
  (seq scan + regexp) = O(n²) ค้าง > 15 นาที (ยกเลิก query เอง) · **ไม่กระทบ production** (เที่ยวสร้าง/เปลี่ยนทีละแถว แผนใช้ `trip_usage_key_idx`)
- **แก้:** seed ข้าม trigger ตอน clone เที่ยว แล้วนับใหม่ด้วย `tms_active_vehicle_recount_all` ทุกเดือนที่มีเที่ยว → seed 80–95 วิ
- **ข้อเสนอ:** งานนำเข้าเที่ยวจำนวนมากในธุรกรรมเดียว (ถ้ามีในอนาคต) ควรใช้ทางเดียวกัน (ข้าม trigger + recount ทั้งเดือน)

## 5. ค้าง / OPEN

- **[OPEN — X-01] รอบ staging:** วัดซ้ำบน staging (production-like, network จริง, PostgreSQL ที่ตั้งค่า production) ด้วย k6 ตามแถว backlog ·
  ใช้ข้อมูลชุดเดียวกัน (`perf scale-seed`) · เกณฑ์: ผลไม่แย่กว่ารอบนี้เกิน 20% (spec/11 §16 "ถดถอย > 20% บล็อก release")
- ไม่ได้วัด outbox/webhook/อีเมลที่ cron สร้าง (แจ้งเตือน dunning/quota ไปทาง notification outbox) — ช่องทางเดิมของเฟส 0 วัดแล้วใน ST9-T17
- ข้อมูลชุดนี้ = ~50,000 ใบสั่ง/เดือน × 2 เดือน · เป้า NFR-716 (200 tenant / 8,000 คัน / ผู้ใช้พร้อมกัน 1,500) ยังไม่ได้วัด — เป็นงานรอบ staging
