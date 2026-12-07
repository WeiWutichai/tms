# 14 — Backlog เฟส 2: แอปคนขับ (Driver app M1–M9, Android ก่อน)

> ร่าง 30 พ.ย. 2569 · PO สั่ง "งั้นก็เริ่มทำ mobile ได้สิ" (30 พ.ย. 2569) · เขียนโดย lead (Claude Code) — **docs-only ยังไม่มีโค้ด**
> ฐานขอบเขต = `docs/02` §3.3 (add-on 80 บาท/คนขับ active/เดือน), §6 (ขอบเขตแอป + เทคโนโลยี), §7 แถวเฟส 2 (เฉพาะส่วน Driver app) · `docs/04` E1, E2 (E2.1 M1–M10, E2.2 ข้อกำหนดเทคนิค, E2.3 ผลกระทบ), A1 "Login คนขับ", A3 คอลัมน์ Driver, B2 ส่วน 4/6/8/9, F7, J "Mobile (Driver app E2)", K8/K9/K12 · `docs/01` §3.9 (`driver_device`, `stop_event`, `dvir_*`), §5.5 (scope `driver` + `/driver/*`), ตาราง `work_order` / `fuel_log` / `incident` · คำตัดสินใน `plan/05` (D-03, D-11, D-47, D-48, D-49, D-76, D-83, D-84) อยู่เหนือทั้งหมด · `spec/04` §6–§22 (DRV-*) ใช้เสริมรายละเอียดจอ/ฟิลด์/เกณฑ์ตรวจรับเฉพาะที่ไม่ขัด docs · ต้นแบบ **`design/prototype/TMS Driver App.dc.html`** (M1–M18 + S1–S5, กรอบ 390×844) — **`TMS Driver.dc.html` เป็นฉบับเก่า ไม่ใช้อ้างอิง** (`design/README.md`)
> รูปแบบเดียวกับ `plan/13-phase1-backlog.md` · วิธีทำงานตาม `plan/10-engineering-loop.md`
> **สถานะตอนเริ่ม:** เฟส 1 งานในบ้าน merge ครบแล้ว ที่เหลือติดคนนอก (X-01–X-12 ใน `plan/13` §4.2) · M10 ลิงก์รถร่วม (เว็บไม่ต้อง login) ใช้งานได้ตั้งแต่เฟส 0 (ST3/ST4) และ**ไม่อยู่ใน backlog นี้** — แอปใช้ event model / POD checklist / reason master / `stop_event` ชุดเดียวกับที่ M10 ใช้อยู่
> **ขอบเขตไฟล์นี้:** เฉพาะแอปคนขับของแถวเฟส 2 — งานอื่นในแถวเฟส 2 ของ docs/02 §7 (Open API สาธารณะ, marketplace, e-Tax SP, SAP B1, partner) ยังไม่วางแผน (จะเป็นไฟล์แยกเมื่อ PO สั่ง)

**เกณฑ์ผ่าน (`docs/02` §7 แถวเฟส 2 ส่วน Driver app):** **(ก)** คนขับปิด stop ได้ใน **≤ 4 ขั้น** ใน usability test (K9, E2.2 — คนขับจริง ≥ 5 คน รวมคนไม่ถนัดสมาร์ทโฟน) **(ข)** event sync สำเร็จ **≥ 99.5%** · เป้าหมาย: "คนขับประจำของลูกค้า Growth+ ปิดงานผ่านแอป" · ข้อกำหนดที่ต้องผ่านก่อนปล่อย (E2.2 + J): Android 8.0 (API 26)+, RAM 2 GB, APK ≤ 40 MB, เปิดแอปถึงงานวันนี้ < 2 วิ (cache), sync batch 100 event < 5 วิ, GPS ≤ 5%/ชม. ระหว่างมีงาน — map ไป task ใน §7

---

## 1. วิธีอ่าน

- **รหัสงาน** `P2D-ST3-T02` = เฟส 2 · สาย **D**river app · stage 3 · งานที่ 2 · stage ใช้ P2D-ST0–P2D-ST8 · ตัวอักษร D กันชนกับงานเฟส 2 สายอื่นที่จะวางภายหลัง · เลขงานไม่ใช่ลำดับทำ — ลำดับดู "ต้องเสร็จก่อน" และ §6 · อ้างงานเฟสก่อนด้วยรหัสเดิม (`ST4-T07`, `P1-ST2-T03`)
- **งาน** = 1 PR = API + ข้อมูล + UI + test (ตาม `CLAUDE.md`) · "UI" ของงานฝั่งแอป = จอใน `apps/driver` · งานที่แตะหลังบ้านด้วย (เช่น ใบสั่งซ่อม) รวม UI เว็บใน PR เดียว · ยกเว้น P2D-ST0 ซึ่งเป็นงานเอกสาร/ติดต่อคนนอก · **ข้อยกเว้น API-only:** งานใน P2D-ST2 ที่ไม่มีจอ (T01–T04, T06, T07) เป็น PR ฝั่ง API + ข้อมูล + test ได้ เพราะจอที่ใช้ API นั้นอยู่ใน P2D-ST3–ST6 ของ lane A (รับรู้ว่าต่างจาก "1 task = API + data + UI" — **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** แยกเพื่อให้ lane A/B เดินขนาน; ทุก endpoint ต้องมี test integration ครบในงานของตัวเอง)
- **ขนาด** S ≈ ≤ 1 วัน · M ≈ 2–3 วัน · L ≈ 1 สัปดาห์ ของ 1 lane — สูตร S=1, M=2.5, L=5 เหมือน `plan/01` §4 / `plan/13` §8 · **ยังไม่มีข้อมูลความเร็วของงาน mobile** (เฟส 0–1 เป็นเว็บล้วน) — ทบทวนหลังจบ P2D-ST1
- **อ้างอิง**: `02§6` = docs/02 หัวข้อ 6 · `04 E2 M4` = จอใน docs/04 E2.1 · `04 E2.2 รูปภาพ` = แถวข้อกำหนดเทคนิค · `01§5.5` = docs/01 · `DRV-160` = กฎใน spec/04 · `ต้นแบบ pod` = จอ `pod` ใน `TMS Driver App.dc.html` (รหัสจอในต้นแบบ: `login perm home newjob dvir job load wait pod fail done end issue adv exp me queue notif` + สถานะ `s_empty s_gps s_cam s_fail s_sess`) · `v4 wo` = หน้าในต้นแบบ TMS v4 · `DR-xx` = รายการ reconcile §3 · `D-xx` = `plan/05` · `X-xx` = ตัวขวางภายนอก §4.2 (ต่อเลขจาก `plan/13`)
- **ขวางโดย** = สิ่งที่อยู่นอกทีม dev · "—" = เริ่มได้เมื่องานใน "ต้องเสร็จก่อน" เสร็จ · ถ้ามีค่าเริ่มต้นที่ย้อนได้ ใช้ค่านั้นสร้างไปก่อน (§4.1) แล้วขวางแค่ตอนปล่อยจริง
- **ตัดได้?** "ใช่" = เลื่อนไป release ถัดไป/เฟส 3 ได้โดยเกณฑ์ผ่าน (ก)(ข) ยังวัด/ผ่านได้
- **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** = ค่าเริ่มต้นที่ lead เลือก **เฉพาะช่องว่างที่ docs/spec ไม่ระบุ** — ไม่ครอบคลุมจุดที่ต่างจาก `docs/` (ต้องถาม PO — memory "Pre-approval ≠ docs deviations") และไม่ใช่กฎภาษี · จุดที่ต่างจาก docs ติดป้าย **[OPEN — PO]**
- **ชื่อจอ:** ใช้รหัสของต้นแบบ/spec (M1–M18) เป็นชื่อจอในโค้ด/PR และระบุจอ docs ที่จอนั้นรับใช้ — ตาราง §2.3

### 1.1 Definition of Ready / Done (เพิ่มจาก `plan/10` §1.2 และ §3.1 สำหรับแอปคนขับ)

**Ready** — ครบทุกข้อของ `plan/10` §1.2 และ:
- [ ] ช่อง "ขวางโดย" ว่าง หรือมีค่าเริ่มต้นใน §4.1 ที่ PR นี้ใช้ (เขียนลง PR description)
- [ ] จอที่ทำ → เปิด `TMS Driver App.dc.html` (โหมด gallery + โหมดใช้งาน) ดูค่าจริงของจอนั้น · จอ/ปุ่ม/ช่องที่ต้นแบบไม่มี → ประกอบจากโครงสร้างต้นแบบตาม D-83 และบันทึกแถว `[DECISION — lead … ย้อนได้]` ใน `spec/12` §3 · ต้นแบบขัด docs → แถว DR ใน §3 ต้องมีแล้ว
- [ ] ระบุว่าการกระทำนี้ทำงาน**ออฟไลน์**อย่างไร (E2.2 "Offline-first ทุก action" — ทุกปุ่มที่เขียนข้อมูลใน M3–M8) หรือระบุว่าต้องออนไลน์เพราะอะไร (มีแค่ M1 login ครั้งแรก — DRV-060)
- [ ] ตารางใหม่ฝั่ง server: `tenant_id` + RLS + fixture isolation (+ `SELECT tms_enable_tenant_rls('<table>')`) — **ตารางที่ไม่มี `tenant_id` ห้าม** ยกเว้นลงทะเบียนในรายการยกเว้นของ harness พร้อมเหตุผล

**Done** — ครบ `plan/10` §3.1 และ:
- [ ] **ภาพเทียบ "ต้นแบบ | ของจริง" ขนาด 390×844** (กรอบของต้นแบบ) ทุกจอที่แตะ — ของจริงถ่ายจาก Android emulator หรือเครื่องจริงด้วย `pnpm --filter @tms/driver shots` (P2D-ST1-T05) · จอที่มีสถานะออนไลน์/ออฟไลน์ แนบทั้งสองสถานะ
- [ ] **test ออฟไลน์**: flow test ของแอป (jest) ที่ตัด transport แล้วกดปุ่ม → เห็นผลทันที + outbox มีรายการ → ต่อ transport → ส่งครบ · ฝั่ง server: ส่ง `clientEventId` เดิมซ้ำ ≥ 3 ครั้ง → ผลครั้งเดียว (DRV-061, K12)
- [ ] **test แยกข้อมูลของ scope `driver`**: คนขับ A เห็นเที่ยวของคนขับ B ไม่ได้ (404) · tenant อื่น 404 · response ของ `/v1/driver/*` **ไม่มี** ราคาขาย/ราคาซื้อ/ที่อยู่ลูกค้าอื่น (01§5.5 "ตัดที่ serializer ไม่ใช่ที่ UI") — ตรวจด้วย test ระดับ field
- [ ] `/v1/driver/*` เรียก domain service เดียวกับ `/v1/trips` `/v1/stops` ฯลฯ — **ไม่มี logic ที่ทำได้เฉพาะทางนี้** (01§5.5, หลัก API-first) · OpenAPI export + diff gate + docs:build ผ่าน
- [ ] เงิน (เงินเบิก, ค่าใช้จ่าย, ราคา/ลิตร) ฝั่ง server เป็น `numeric(14,2)` คำนวณใน `packages/domain` · ฝั่งแอปส่ง/เก็บเป็น **string ทศนิยม** (ห้าม `number` float) · **ห้ามแยก VAT ใบเสร็จคนขับเอง** (ภาษีซื้อของใบเสร็จคนขับ = Q-B21 นักบัญชี — เก็บยอดตามใบเท่านั้น)
- [ ] ข้อความไทยครบใน catalog ของแอป — lint ห้ามข้อความไทย hard-code (แบบเดียวกับ `apps/web`) · ปุ่มหลักไม่มีศัพท์อังกฤษ (E2.2)
- [ ] ขนาด: ปุ่มหลักสูง **56** เต็มความกว้าง, touch target **≥ 48**, body **≥ 16** (docs E2.2 — ต้นแบบใช้ปุ่มหลัก 52 จึงต่างจาก docs; ยึด docs; spec DRV-002/003 ที่ 52/44 ไม่ใช้ — DR-05)
- [ ] งานที่แตะการเก็บข้อมูลคนขับ (ตำแหน่ง/รูป/เครื่อง): ระบุระยะเก็บ + ลบเมื่อหมดอายุ (J: GPS log 90 วัน) + audit การเพิกถอน/การ override

---

## 2. ขอบเขต

### 2.1 อยู่ในเฟส 2 (ไฟล์นี้)

| เรื่อง | ที่มา | stage |
|---|---|---|
| แอป Android (cross-platform ตัวเดียว — D-47) ใน monorepo `apps/driver` + CI ในเครื่อง | 02§6 เทคโนโลยี, 04 E2.2 Cross-platform | P2D-ST1 |
| Login เบอร์โทร + OTP SMS ไม่มีรหัสผ่าน, เลือกบริษัท, จำเครื่อง 30 วัน, เพิกถอนเครื่อง | 04 E2 M1, A1 "Login คนขับ", E2.3 A Auth, 01§3.9 `driver_device`, 01§5.5 | P2D-ST2-T01, P2D-ST3-T02 |
| scope `driver` + `/v1/driver/*` (today, events batch, pod, issues, expenses, me, devices) | 04 E2.2 "API ชุดเดียวกับ web", G Open API (E2.3), 01§5.5 | P2D-ST2 |
| Offline-first: local DB เข้ารหัส + outbox + idempotent + ไฟล์ตาม event | 04 E1 Outbox, E2.2 Offline-first, DRV-060–075 | P2D-ST3-T01 |
| M2 งานวันนี้ · M3 รายละเอียดงาน (stepper, นำทาง, โทร, ปุ่มตามขั้น, geofence เตือนไม่บล็อก) | 04 E2 M2/M3, E2 Geofence | P2D-ST3-T03 |
| M4 POD ตาม checklist ลูกค้า + รูปฝัง timestamp/พิกัด + ลายเซ็น + actual qty + ส่งไม่สำเร็จ / `undelivered_retain` · M5 สำเร็จ + banner offline | 04 E2 M4/M5, E2 POD checklist / Actual qty / Undelivered-retain | P2D-ST4 |
| M6 แจ้งปัญหา → `work_order` REPORTED / `incident` / event `DELAY` + แจ้ง dispatcher | 04 E2 M6, E2.3 B2, 01§5.5 `/driver/issues` | P2D-ST5-T01–T03 |
| M8 เบิกเงิน/น้ำมัน → `fuel_log` + `vehicle_cost` + cash advance (F7) | 04 E2 M8, B2 ส่วน 6, F7 Cash advance, E2.3 F7 | P2D-ST5-T04/T05/T06 |
| M9 ของฉัน (สรุปเดือน, ใบขับขี่ + เตือน, ภาษา, อุปกรณ์, ออกจากระบบ) | 04 E2 M9 | P2D-ST6-T01 |
| Push FCM (งานใหม่ / เปลี่ยนแผน / ข้อความ / ผลอนุมัติ) — ไม่มี push = poll | 04 E2.2 Push, E2.3 I | P2D-ST2-T06, P2D-ST6-T02 |
| GPS adaptive + background location ตาม OS (เฉพาะช่วงมีงาน) + GPS log 90 วัน | 04 E2.2 GPS adaptive / Background location, J, K8 | P2D-ST6-T04 |
| Add-on "Driver app" 80 บาท/คนขับ active/เดือน (นับ + แสดง + export — เก็บเงินนอกระบบตาม D-84) | 02§3.3, 02§7, K1 | P2D-ST2-T07 |
| M7 DVIR (P2 — "ปล่อยตามหลังใน release ถัดไปได้") | 02§7 แถวเฟส 2, 04 E2 M7, B2 ส่วน 9 | P2D-ST7 (ตัดได้) |
| ทดสอบบนเครื่องรุ่นเก่า + usability test คนขับจริง ≥ 5 คนก่อนปล่อย + ปล่อย Play Store | 04 E2.2 Usability test / รองรับเครื่องรุ่นเก่า, K9, J Mobile | P2D-ST8 |

### 2.2 ไม่อยู่ในไฟล์นี้ (ระบุชัด)

| เรื่อง | ไปเมื่อ | ที่มา |
|---|---|---|
| **iOS** (+ APNs) | เฟส 3 ("Driver app iOS ครบ") — โค้ดเขียนแบบ cross-platform แต่ไม่ทดสอบ/ไม่ปล่อย iOS | 02§6 "Android ก่อน iOS", 02§7 แถวเฟส 3, 04 E2.2 "ปล่อย Android ก่อน ≥ 1 เฟส" |
| ภาษาเมียนมา/กัมพูชา | เฟส 3 | 02§6 แถว 3, 04 E2 M9 (P2) |
| GPS connector (กล่อง DLT) | เฟส 3 | 02§3.3, 02§7 |
| M10 ลิงก์รถร่วม | มีแล้วตั้งแต่เฟส 0 — ไม่แตะ ยกเว้นที่ใช้ร่วม (event/POD service) | 02§6 แถว 0, D-03 |
| ของที่มีเฉพาะใน spec ตาม D-48: AI อ่านใบเสร็จ (ต้นแบบ `exp` "AI จะเติม…"), AI ตรวจ POD (DRV-165), custom fields ในแอป (DRV-008, ต้นแบบ `load` "เลขซีล" `seal_no`) | หลังทบทวนนำร่อง (D-48) — ซ่อนในแอป (DR-09, DR-10) | D-48 |
| COD เก็บเงินปลายทาง (ต้นแบบ `pod` "เก็บเงินปลายทาง", `end` คืนเงินทอนรวม COD, DRV-162) | **[OPEN — PO]** DR-08 — ค่าเริ่ม: ไม่ทำ | docs ไม่มี COD ใน DO/E2 |
| ใบสั่งซ่อมเต็มรูป (รายการงาน/อะไหล่/ค่าแรง/วงเงินอนุมัติ/อู่), PM, ปฏิทินซ่อม, เคลมประกันเต็มรูป, import บัตรฟลีท, กม./ลิตร + แจ้งผิดปกติ | ผู้สมัครเพิ่ม (B2 P1 — docs/02 §7 ไม่วางแถวเฟส) — ไฟล์นี้ทำแค่ส่วนที่แอปต้องเขียนลง (§2.4) | 04 B2 ส่วน 4–8 |
| ค่าเที่ยวคนขับ `EMPLOYEE_PER_TRIP` (สูตร → ใบจ่ายรายงวด) | **[OPEN — PO]** DR-17 — ค่าเริ่ม: M9 ซ่อนส่วนใบจ่ายจนกว่าจะมีโมดูล | 04 F7 (P1) ไม่อยู่ในแถวเฟสใดของ docs/02 §7 |
| หน้าติดตามรถบนแผนที่ (EXE-A) | P2D-ST6-T05 **ทำแล้ว 5 ธ.ค. 2569 (2D + 3D — PO สั่ง, DR-28 = ไม่ตัด)** · X-16 = MapLibre + OpenFreeMap [DECISION — lead] | 04 E หน้าติดตามรถ (P1), D-49 "มาพร้อมแอปคนขับ" |
| การรับชำระค่า add-on ในระบบ | ไม่ทำ — D-84 (โอนนอกระบบ + วันใช้งานได้ถึง) | D-84 |
| รายการ K ใน docs/04 | ไม่ทำเลย — โดยเฉพาะ K8 (แอปกินแบต/GPS ค้าง), K9 (ปล่อยโดยไม่ทดสอบคนขับจริง), K12 (driver API ไม่มี idempotency) | 04 K |

### 2.3 ตารางจอ: ต้นแบบ M1–M18 ↔ docs/04 E2 M1–M9 ↔ spec/04

> ต้นแบบและ spec ใช้เลข M1–M18 (แตกจอย่อย) · docs ใช้ M1–M10 (รวมเป็นจอหลัก) · **เลข M10 ไม่ตรงกัน**: docs M10 = ลิงก์รถร่วม (เว็บ) · ต้นแบบ/spec M10 = สิทธิ์และ PDPA — ไฟล์นี้ใช้รหัสต้นแบบเป็นชื่อจอ (DR-01)

| ต้นแบบ (รหัสจอ) | ชื่อในต้นแบบ | รับใช้ docs | spec | task |
|---|---|---|---|---|
| M1 `login` | เข้าสู่ระบบ (เบอร์ +66 → OTP → เลือกบริษัท, "จำเครื่องนี้ 30 วัน") | M1 | §8 | P2D-ST3-T02 |
| M10 `perm` | สิทธิ์และ PDPA | J PDPA (privacy notice), E2.2 Background location | §21 | P2D-ST3-T02 |
| M2 `home` | งานวันนี้ (แท็บ "งาน") | M2 | §9 | P2D-ST3-T03 |
| M11 `newjob` | งานใหม่เข้า (รับ/ปฏิเสธ) | — (docs ไม่มี — DR-03) | §10 | P2D-ST6-T03 |
| M7 `dvir` | ตรวจรถก่อนออก | M7 (P2) | §11 | P2D-ST7-T02 |
| M3 `job` | รายละเอียดงาน | M3 | §9 | P2D-ST3-T03 |
| M12 `load` | ขึ้นของต้นทาง | M3 "ขึ้นของเสร็จ (จุดรับ)" | §12 | P2D-ST4-T02 |
| M14 `wait` | เวลารอลงของ | E2 Detention (P1) — DR-15 | §15 | P2D-ST4-T05 |
| M4 `pod` | ยืนยันการส่ง (POD) | M4 | §13 | P2D-ST4-T03 |
| M13 `fail` | ส่งไม่สำเร็จ / บางส่วน | M4 "ส่งไม่สำเร็จ" | §14 | P2D-ST4-T04 |
| M5 `done` | สรุปการส่ง | M5 | §13 | P2D-ST4-T03 |
| M16 `end` | จบเที่ยว | M5 "จบจุดสุดท้าย → สรุปเที่ยว" — DR-16 | §18 | P2D-ST4-T05 |
| M6 `issue` | แจ้งปัญหา (แท็บ) | M6 | §16 | P2D-ST5-T03 |
| M8 `adv` | เบิกเงิน / น้ำมัน (แท็บ) | M8 | §17 | P2D-ST5-T05 (หลังบ้าน T04 + T06) |
| M15 `exp` | บันทึกค่าใช้จ่าย | M8 "บันทึกค่าใช้จ่าย" | §17 | P2D-ST5-T05 |
| M9 `me` | ของฉัน (แท็บ) | M9 | §21 | P2D-ST6-T01 |
| M17 `queue` | คิวส่งข้อมูล | M2/M5 "รอส่ง N รายการ", E1 Outbox | §19 | P2D-ST3-T04 |
| M18 `notif` | ข้อความจากฝ่ายจัดรถ (กระดิ่งบนแถบหัว) | E2.2 Push "ข้อความจาก dispatcher" | §20 | P2D-ST6-T02 |
| S1–S5 | ไม่มีงานวันนี้ · GPS ปิด · ไม่ให้สิทธิ์กล้อง · ส่งข้อมูลไม่สำเร็จ · เซสชันหมดอายุ | E2.2 (offline, background location) | §22 | P2D-ST3-T03 (S1, S2), P2D-ST4-T01 (S3), P2D-ST3-T04 (S4), P2D-ST3-T02 (S5) |
| โหมด `sub` | เว็บรถร่วม (LINE) | M10 (docs) | §5 | **มีแล้ว** (เฟส 0) — ไม่อยู่ในไฟล์นี้ |

แท็บล่าง 4 ปุ่มของต้นแบบ = **งาน · แจ้งปัญหา · เบิกเงิน · ของฉัน** — ตรงกับ docs/04 E2 M2 (spec §6 ข้อ 3 เขียน งาน/ค่าใช้จ่าย/ข้อความ/ฉัน → ไม่ใช้ — DR-02)

### 2.4 ของหลังบ้านที่แอปต้องเขียนลง แต่ยังไม่มีในระบบ (FACT จากโค้ด 30 พ.ย. 2569)

| มีแล้ว (ใช้ต่อ) | ยังไม่มี (ต้องสร้างในไฟล์นี้) |
|---|---|
| `driver` (มี `phone_norm` ไม่ซ้ำในคนขับที่ยังไม่ปิด — ใช้ login M1 ได้, "ไม่ใช่ผู้ใช้/seat") · `stop_event` append-only + idempotent `(tenant_id, client_event_id)` + ธง `clock_skew`/`sequence_conflict`/late + `stop_event_resolution` (ST4-T01/T02) · `delivery_order_pod` + POD checklist ต่อลูกค้า (ST4) · `reason_code` · `stored_document` + `/attachments` · ลิงก์ POD/ข้อเสนองานรถร่วม (`/public/pod/{token}`, `/public/offers/{token}`) · `vehicle_odometer_reading` (source `MANUAL/CORRECTION` — เผื่อ `TRIP/FUEL_LOG/WORK_ORDER/PRETRIP`) · `vehicle_cost` (category `FUEL/REPAIR/INCIDENT/…`) · `OtpChannel` + `SmsOtpChannel`/`SmsSender` stub (P1-ST2-T03) · messaging LINE/SMS provider (ST3-T21) · notification catalogue in-app/อีเมล · entitlements: `Feature`, `PlanVersion`, `AddOn` (monthly/one_time ต่อหน่วย), `SubscriptionAddOn`, `active_vehicle_usage` (P1-ST1-T06) · tenant settings registry | `driver_device` · token แบบ `grant_type=otp` + scope `driver` (ตอนนี้ JWT มีแต่ของผู้ใช้; API key มี scope ของตัวเอง) · role/scope Driver (ROLE_CODES ไม่มี driver) · `stop_event` ช่อง `driver_id`, `driver_device_id`, `app_version`, `geofence_distance_m` + ชนิด `DELAY`/`NOTE` (enum ตอนนี้ ARRIVE/DEPART/LOADED/COMPLETE/FAIL — docs/01 §3.9 มี DELAY/NOTE) · `/v1/driver/*` ทั้งกลุ่ม · push channel (FCM) · `work_order`, `incident`, `fuel_log`, cash advance (F7) — ทั้ง API และหน้าเว็บ (ต้นแบบ v4 มีเมนู `wo`, `acc`, `fuel`, `adv`, `dvr` แต่เว็บยังไม่มี) · `dvir_report`/`dvir_item` · add-on แบบนับตามคนขับ active (AddOn ตอนนี้คิดตามจำนวนที่ซื้อ ไม่ใช่ตามการใช้จริง) · GPS log ของแอป |

---

## 3. Reconcile — จุดขัดกันระหว่าง docs ↔ spec/04 DRV ↔ ต้นแบบ Driver App

> FACT = ข้อความในแหล่ง · ข้อเสนอ = ทางที่ lead เสนอ · ลำดับชี้ขาด: `plan/05` > docs > spec > ต้นแบบ (กฎ) / ต้นแบบ (หน้าตา) · ข้อที่ต่างจาก `docs/` และยังไม่มีคำตัดสิน = **[OPEN — PO]** — ทีมสร้างตามข้อเสนอแบบย้อนได้ (หลังค่าตั้ง/ซ่อน) แต่ห้ามเปิดใช้จริงกับลูกค้าก่อน PO ตอบ · ทุกข้อที่เกี่ยวกับต้นแบบลง `spec/12` §3 แล้วในงานนี้ (ส่วนที่เหลือลงใน P2D-ST0-T01)

| # | เรื่อง | FACT: แหล่งที่ขัดกัน | ข้อเสนอ | สถานะ |
|---|---|---|---|---|
| DR-01 | **เลขจอและจำนวนจอ** | docs/04 E2.1: 10 จอ M1–M10 (M10 = ลิงก์รถร่วม) · docs/02 §3.3/§6: "9 จอ M1–M9" · spec/04 §6–§22 + ต้นแบบ `FR`: 18 จอ M1–M18 + S1–S5 (M10 = สิทธิ์และ PDPA) | ทำจอตามต้นแบบ (D-83 + กติกาทำตามต้นแบบ) เฉพาะที่รับใช้หน้าที่ของ docs M1–M9 (ตาราง §2.3) — จอที่ docs ไม่มีหน้าที่รองรับ (M11) แยกเป็น DR-03 · ในโค้ดใช้รหัสต้นแบบ | ตาม docs + D-83 — ไม่ต้องถาม PO |
| DR-02 | **แท็บล่าง** | ต้นแบบ `TABS` + docs/04 E2 M2: งาน · แจ้งปัญหา · เบิกเงิน · ของฉัน ↔ spec/04 §6 ข้อ 3: งาน · ค่าใช้จ่าย · ข้อความ · ฉัน | ตามต้นแบบ (= docs) · ข้อความเข้าทางกระดิ่งบนแถบหัว (ต้นแบบ `ab.hasBell`) | ตามต้นแบบ/docs |
| DR-03 | **M11 คนขับรับ/ปฏิเสธงาน** | ต้นแบบ `newjob` + spec §10 (`requireAcceptance` ค่าเริ่ม true, หมดเวลา 30 นาที → `DRIVER_REJECTED`) ↔ docs/04 E2 ไม่มีขั้นรับงานของคนขับบริษัท (M2 มีแค่ปุ่ม "เริ่มงาน") · docs/01 `assignment_status` = "สำหรับรถร่วม" · state machine trip (docs/01 §4) ไม่มีสถานะคนขับตอบรับ · docs/04 A3 Driver: "Trip: ยืนยันของตัวเอง" | ทำจอตามต้นแบบใน P2D-ST6-T03 (ตัดได้) หลังค่าตั้ง `driverApp.requireAcceptance` **ค่าเริ่ม false** = ไม่แสดง M11 ไม่เปลี่ยน state machine · ถ้า PO เปิด: การรับ = event ยืนยัน (ไม่ใช่สถานะ trip ใหม่) + ปฏิเสธ = แจ้ง dispatcher + ข้อยกเว้น | **[OPEN — PO]** ต้องการขั้นรับงานของคนขับบริษัทไหม / ถ้าใช่ ใช้ `assignment_status` กับคนขับบริษัทด้วยได้ไหม |
| DR-04 | **M7 DVIR บล็อกการออกรถไหม** | ต้นแบบ `dvir` ผลวิกฤต: "ห้ามออกรถ … ต้องให้ฝ่ายจัดรถตรวจก่อน" + spec DRV-113/DRV-132 (ล็อกปุ่มออกรถ + กฎห้ามจ่ายงาน) ↔ docs/04 E2 M7: ข้อไม่ผ่านร้ายแรง → เปิด WO + เตือน dispatcher แต่ **"ไม่บล็อก เริ่มงาน (override + เหตุผล)"** · DVIR = P2 | ตาม docs: คงโครง callout แดง + ปุ่มโทรฝ่ายจัดรถของต้นแบบ แต่**เปลี่ยนข้อความ "ห้ามออกรถ"** (ขัดกับการที่ยังออกรถได้) เป็นข้อความเตือน + บอกว่าออกรถได้เมื่อใส่เหตุผล — ปุ่มออกรถกดได้ผ่าน dialog เหตุผล (override + audit) · ถ้อยคำใหม่ = **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** ใน P2D-ST7-T02 · M7 อยู่ P2D-ST7 (ตัดได้) | ตาม docs — ข้อยกเว้น "state machine/สิทธิ์" |
| DR-05 | **ขนาดปุ่ม/เป้าสัมผัส** | docs/04 E2.2 + J: ปุ่มหลัก 56, target ≥ 48, body 16 · ต้นแบบ: แถบหัว `height:56px`, ปุ่มหลัก 52 (ตรวจใน P2D-ST1-T02), ปุ่มรอง `min-height:48px` ↔ spec DRV-002 ≥ 52, DRV-003 ≥ 44 | ตาม docs (ปุ่มหลัก 56 — ต่างจากต้นแบบ 4 px) | ตาม docs |
| DR-06 | **ประทับเวลา/พิกัดบนรูป** | docs/04 E2.2 รูปภาพ: ฝัง EXIF **+ ประทับ timestamp + พิกัดลงบนรูป (watermark มุมล่าง)** ↔ spec DRV-166 [PROPOSED]: เก็บใน metadata "ไม่ใส่ลายน้ำทับภาพ" | ตาม docs (EXIF + ลายน้ำมุมล่าง) · ขนาด ≤ 1 MB/ใบ, ด้านยาว ≤ 1600, JPEG q≈80 ตาม docs (spec ~0.7/≤ 500 KB ไม่ใช้) | ตาม docs |
| DR-07 | **ภาษา** | ต้นแบบ `me`: segmented TH \| EN \| 中文 · spec DRV-007: 3 ภาษา ↔ docs/04 E2 M9: ไทย / อังกฤษ (+ เมียนมา/กัมพูชา P2) · D-11: ไทยบังคับ อังกฤษ/จีนไม่บังคับ | คงตัวเลือกตามต้นแบบ · catalog ไทยครบ (บังคับ) · en/zh ใช้กลไก fallback เดียวกับ `apps/web` (ไม่บังคับครบ) · เมียนมา/กัมพูชา = เฟส 3 | ตาม D-11 |
| DR-08 | **COD เก็บเงินปลายทาง** | ต้นแบบ `pod` แถว "เก็บเงินปลายทาง" + ปุ่ม "ถ่ายสลิป", `end` "คืนเงินทอนให้การเงินแล้ว" (รวม COD) · spec DRV-162 (`COD_MISMATCH`, เงินในมือคนขับ) ↔ docs: DO/POD/E2 ไม่มี COD · docs/04 H มีแค่รายงาน "Cash / COD reconciliation" (P1) | **ไม่ทำในไฟล์นี้** — ซ่อนแถว COD ในต้นแบบ (ข้อยกเว้น "ขอบเขตเฟส") · M16 คืนเงินทอนเหลือเฉพาะเงินเบิก (F7) | **[OPEN — PO]** ลูกค้าเป้าหมายต้องเก็บ COD ไหม (ถ้าใช่ = เพิ่มฟิลด์ใน DO + กฎใหม่ ต้องเข้า docs ก่อน) |
| DR-09 | **AI อ่านใบเสร็จ** | ต้นแบบ `exp`: "ถ่ายรูปใบเสร็จแล้ว AI จะเติมวันที่ ปั๊ม ลิตร ราคา และยอดให้เป็นร่าง" + spec DRV-200/201 ↔ D-48: AI ไปหลังเฟส 1 (ทบทวนหลังนำร่อง) | ซ่อนข้อความ/สถานะ AI ทั้งหมด — คนขับกรอกเอง | ตาม D-48 |
| DR-10 | **เลขซีล (custom field) ใน M12** | ต้นแบบ `load` ช่อง "เลขซีล" (`seal_no` จาก custom fields) + spec DRV-008 ↔ D-48 custom fields = หลังเฟส 1 | ซ่อนช่องเลขซีล · ส่วนอื่นของ M12 ตามต้นแบบ | ตาม D-48 |
| DR-11 | **อายุ token / rate limit OTP** | docs/01 §5.5: access 15 นาที, refresh 30 วัน, ขอ OTP 3 ครั้ง/เบอร์/10 นาที, OTP 6 หลัก 5 นาที ↔ spec DRV-102: access 1 ชม.; DRV-100: ≤ 5 ครั้ง/ชม., ผิด 5 ครั้งล็อก 15 นาที | ตาม docs/01 · ผิด 5 ครั้งล็อก 15 นาที ใช้จาก spec (docs เงียบ — ตรงกับ OTP สมัคร P1-ST2-T03) | ตาม docs |
| DR-12 | **path ของ sync** | docs/04 E2.2 + docs/01 §5.5: `POST /driver/events` ภายใต้ `/v1` ↔ spec §7: `/driver/v1/sync` | `/v1/driver/events` (หลัก API-first — UI/ลูกค้า/แอปใช้ `/v1` ชุดเดียว) | ตาม docs |
| DR-13 | **นาฬิกาเครื่องเพี้ยน** | spec DRV-066: \|offset\| > 5 นาที → server **แก้** `occurredAt − offset` + ธง `clock_adjusted` ↔ docs/01 §3.9 + D-81 (D68-32/34) + โค้ด ST4-T02: ธง `clock_skew` **ไม่แก้เวลา** ไม่ขับสถานะจนผู้จัดรถกด "ใช้" | ตาม docs/01 + โค้ดเดิม · แอปส่ง `deviceClockOffsetMs` (ข้อมูลประกอบให้ผู้จัดรถเห็น ไม่ใช้แก้เวลา) | ตาม docs |
| DR-14 | **ขนาด batch** | docs/01 §5.5: ≤ 100 รายการ/คำขอ, ตอบ 207 ต่อรายการ ↔ spec DRV-063: ≤ 50 | ≤ 100 ตาม docs (แอปส่งทีละ ≤ 50 ได้ — ไม่ขัด) | ตาม docs |
| DR-15 | **M14 เวลารอ: ชนิด event "เริ่มลง/ลงเสร็จ"** | ต้นแบบ `wait`: 3 แถว ถึงจุด (geofence) · เริ่มลงของ · ลงของเสร็จ (กดปุ่มในแอป) + spec §15 `stop.work_start/work_finish`, แก้เวลาได้ + เหตุผล ↔ docs/01 §3.9 enum `DEPART/ARRIVE/LOADED/COMPLETE/FAIL/DELAY/NOTE` ไม่มี work_start/work_finish · docs/04 E2 Detention: `departedAt − arrivedAt − freeTime` | ทำจอตามต้นแบบ · บันทึก "เริ่มลง/ลงเสร็จ" เป็น `NOTE` + `payload.marker = WORK_START/WORK_FINISH` (ไม่เพิ่ม enum) · ค่ารอยังคิดตามสูตร docs (ไม่ใช้เวลาเริ่มลง) · การแก้เวลาในแอป **ไม่ทำ** (แก้ได้ในเว็บตามเดิม) | **[OPEN — PO]** เพิ่มชนิด event + สูตรค่ารอแบบ spec (`workStart − max(arrived, เริ่มนัด)`) หรือคงสูตร docs |
| DR-16 | **M16 จบเที่ยว** | ต้นแบบ `end` ("กรอกเลขไมล์ปิดให้มากกว่าเลขไมล์เริ่ม") + spec §18 DRV-210/ตรวจรับ: เลขไมล์ปิด (บังคับ, `endOdometerKm ≥ startOdometerKm`), คืนเงินทอน, trip `completed → closed` ↔ docs/01 §4: trip `IN_PROGRESS → COMPLETED` อัตโนมัติเมื่อทุก stop จบ — ไม่มีขั้นปิดโดยคนขับ · docs/04 E2 M5: "จบจุดสุดท้าย → สรุปเที่ยว" | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** M16 = จอสรุปตามต้นแบบ ไม่เปลี่ยนสถานะ trip (state machine เดิม) · เลขไมล์ปิด → `vehicle_odometer_reading` source `TRIP` · **กฎ = ตาม spec §18: `≥ เลขไมล์เริ่มของเที่ยว` และ `≥ reading ล่าสุดของรถ`** (ข้อความหน้าจอตามต้นแบบ "มากกว่าเลขไมล์เริ่ม" — เท่ากันได้ตาม spec) · ส่งผ่าน item `odometerReadings[]` ใน `POST /v1/driver/events` (P2D-ST2-T03) — **เกิน docs/01 §5.5 → DR-25** · "คืนเงินทอน" = บันทึกคืนเงินเบิก F7 (ไม่มี COD — DR-08) | ช่องว่าง docs — DECISION |
| DR-17 | **M9 ใบจ่ายค่าเที่ยว** | ต้นแบบ `me` ส่วน "ใบจ่ายค่าเที่ยว" + docs/04 E2 M9 "ใบจ่ายเงินที่อนุมัติแล้ว (PDF, 50 ทวิ)" + 01§5.5 `GET /driver/payouts/{id}/pdf` ↔ ระบบยังไม่มีค่าเที่ยวคนขับ `EMPLOYEE_PER_TRIP` (F7 P1 ไม่อยู่ในแถวเฟสใดของ docs/02 §7) · settlement มีแต่ของรถร่วม (จ่ายให้ carrier ไม่ใช่คนขับ) | ซ่อนส่วนใบจ่ายใน M9 จนกว่าจะมีโมดูลค่าเที่ยว · สรุปเดือน (เที่ยว/จุดสำเร็จ/ไม่สำเร็จ/กม.) ทำได้เลย · ค่าเที่ยวในสรุป = "—" | **[OPEN — PO]** ทำโมดูลค่าเที่ยวคนขับ (F7) ในเฟส 2 ไหม |
| DR-18 | **นิยาม "คนขับ active" และ tier ของ add-on** | docs/02 §3.3: "80 บาท/คนขับ active/เดือน" — ไม่นิยาม active, ไม่ระบุ tier ต่ำสุด · docs/02 §7 เป้าเฟส 2 "คนขับประจำของลูกค้า **Growth+**" · K1: คิดตามรถ/คนขับ active จริง | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** active = คนขับที่ **sync จากแอปสำเร็จ ≥ 1 ครั้งในเดือนปฏิทิน (Asia/Bangkok)** · เก็บเป็นค่าตั้ง `usage.activeDriverRule` (`app_sync` / `app_login`) แบบ R-05 · add-on ซื้อได้ทุกแพ็กเกจ (`plan_codes` ว่าง — §3.3 ไม่จำกัด) · trial ได้ใช้แอปโดยนับแต่ไม่คิดเงิน | **[OPEN — PO]** ยืนยันนิยาม + จำกัด Growth+ ไหม |
| DR-19 | **คนขับรถร่วมใช้แอปได้ไหม** | docs/02 §6 แถวเฟส 2: "รถร่วมใช้ลิงก์ M10 ฟรีต่อไป" · docs/02 §3.3 "app คือความสะดวกเพิ่มสำหรับคนขับประจำ" ↔ spec §6: แอปสำหรับ "คนขับรถบริษัทและคนขับรถร่วม" | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** login ได้เฉพาะ `EMPLOYEE_SALARIED` / `EMPLOYEE_PER_TRIP` เป็นค่าเริ่ม · `CARRIER_DRIVER` → ข้อความ "ใช้ลิงก์จากฝ่ายจัดรถ" · ค่าตั้ง `driverApp.allowCarrierDrivers` (ค่าเริ่ม false) | ตาม docs (คนขับประจำ) |
| DR-20 | **หน้าตั้งค่า "แอปคนขับ" + จัดการเครื่องในเว็บ** | spec §6 ข้อ 4 (ค่าตั้งต่อ tenant: offlineEnabled, geofenceDefaultM, …) + docs/04 E1 "Offline เป็น setting ระดับ tenant" + E2.3 "เพิกถอนเครื่องได้จาก admin" ↔ ต้นแบบ TMS v4 ไม่มีหน้า "ตั้งค่า → แอปคนขับ" และไม่มีรายการเครื่องใน drawer คนขับ | ประกอบจากโครงสร้างต้นแบบ v4 (หน้าตั้งค่าเดิม + drawer คนขับเดิม) ตาม D-83 — P2D-ST2-T05 | ตาม D-83 |
| DR-21 | **"ขอเบิกเพิ่ม" และส่วน M9 ที่ต้นแบบไม่มี** | docs/04 E2 M8 "ขอเบิกเพิ่ม (ถ้า tenant เปิด)", M9 "อุปกรณ์ที่จำไว้" ↔ ต้นแบบ `adv`/`me` ไม่มีปุ่ม/ส่วนนี้ | ประกอบจากโครงสร้างต้นแบบ (list row + ปุ่มรองเดิม) ตาม D-83 · ขอเบิกเพิ่มหลังค่าตั้ง `driverApp.allowAdvanceRequest` (ค่าเริ่ม false) | ตาม D-83 |
| DR-22 | **ระยะทำงานออฟไลน์** | docs/04 J: "offline ใช้งานได้ทั้งวัน", ไฟล์ค้าง ≤ 500 MB แล้วเตือน ↔ spec §6 `offlineMaxHours = 72` + DRV-074 แบนเนอร์ | ไม่ขัด — ใช้ค่าตั้ง `driverApp.offlineMaxHours = 72` (แบนเนอร์เตือนเท่านั้น ไม่หยุดบันทึก) + เตือนไฟล์ค้าง 500 MB ตาม docs | ไม่ขัด |
| DR-23 | **ใบสั่งซ่อม / อุบัติเหตุ / น้ำมัน / เงินเบิก ที่แอปเขียนลง** | docs/04 E2.3 + docs/01 §3.9: M6 สร้าง `work_order` REPORTED / `incident`, M8 สร้าง `fuel_log` → `vehicle_cost` + cash advance ↔ ตารางและหน้าเว็บยังไม่มี (B2 ส่วน 4/6/8 และ F7 = P1 ที่ docs/02 §7 ไม่วางแถวเฟส) | ทำ**เฉพาะส่วนที่แอปต้องใช้** ตาม schema docs/01 + หน้าเว็บจากต้นแบบ v4 (`wo`, `acc`, `fuel`, `adv`) แบบรายการ + drawer + อนุมัติ/ตีกลับ (P2D-ST5) · ฟีเจอร์เต็มของโมดูล = ผู้สมัครเพิ่ม §9 | ตาม docs (E2.3 กำหนดไว้แล้ว) |
| DR-24 | **ขอบเขต body ของ `POST /driver/events`** | docs/01 §5.5: batch เดียวรับ `events[]`, `dvirReports[]`, `expenses[]`, `issues[]` | ทำตาม docs แต่**ทยอยเพิ่มชนิด** ตาม stage (events + odometerReadings ใน P2D-ST2-T03 → issues ใน P2D-ST5-T03 → expenses ใน P2D-ST5-T05 → dvirReports ใน P2D-ST7-T01) · endpoint แยก `/driver/issues`, `/driver/expenses`, `/driver/dvir` ตาม docs ยังมีครบ | ตาม docs (ลำดับการทำ = DECISION ย้อนได้) |
| DR-25 | **เลขไมล์ปิดเที่ยว (M16) ฝั่ง server** | ต้นแบบ `end` + spec §18 ต้องส่งเลขไมล์ปิด ↔ docs/01 §5.5 ไม่มี endpoint/ชนิดรายการสำหรับเลขไมล์ปิด (มีแค่ใน dvir/fuel) | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** เพิ่ม item `odometerReadings[]` `{clientEventId, vehicleId, tripId, readingKm, occurredAt, photoDocumentId?}` ใน `POST /v1/driver/events` → `vehicle_odometer_reading` source `TRIP` (idempotent ด้วย `clientEventId`) — P2D-ST2-T03 · กฎตาม DR-16 | **[OPEN — PO]** ยืนยันการเพิ่มเกิน docs/01 §5.5 |
| DR-26 | **ตาราง/คอลัมน์เฉพาะแอปนอก docs/01 §3.9** | docs/01 §3.9: "ไม่มีตารางเฉพาะแอปนอกจาก 3 เรื่อง" (`driver_device`, `stop_event`, `dvir_*`) ↔ backlog นี้ต้องการเพิ่ม: `driver_sync_stat` (ตัววัดเกณฑ์ (ข)), `active_driver_usage` (นับ add-on DR-18), `driver_location` (GPS log 90 วัน — J), ตารางข้อความคนขับ + **เก็บ 180 วัน** (DRV-232 [PROPOSED]), `driver_change_request` (คำขอแก้ใบขับขี่), คอลัมน์ `stop_event.device_clock_offset_ms` | สร้างตามงานที่ระบุ (ทุกตาราง `tenant_id` + RLS + isolation) แบบย้อนได้ · ระยะเก็บข้อความ: ค่าตั้ง 180 วัน แต่ **job ลบปิดไว้** จน PO ตอบ | **[OPEN — PO]** ยืนยันการเพิ่มตาราง/คอลัมน์ + ระยะเก็บข้อความ 180 วัน (แก้ docs/01 §3.9 ตามคำตอบ) |
| DR-27 | **ปุ่มประกาศความเป็นส่วนตัวใน M10 `perm`: "รับทราบ" หรือ "ยินยอม"** | spec DRV-240: ฐานกฎหมาย = สัญญา/ประโยชน์โดยชอบ → "รับทราบ" ไม่ใช่ "ยินยอม" แต่ตัว spec เองติด [OPEN] DRV-Q1 (การใช้กับ GPS คนขับ = OPINION ต้องให้ที่ปรึกษายืนยัน) · docs/04 J: "ข้อมูลคนขับใช้ฐานสัญญา + legitimate interest (ไม่ใช่ consent)" · ต้นแบบ `perm` มีส่วน "ความเป็นส่วนตัว (PDPA)" | งาน P2D-ST3-T02 **ไม่ตัดสิน** — ข้อความปุ่ม/ประกาศอยู่ใน catalog + แม่แบบของ tenant เปลี่ยนได้ไม่แก้โค้ด · ระหว่างรอใช้ข้อความ "ร่าง — รอทนาย" | **[OPEN — PO/ทนาย]** ผูก X-17 |
| DR-28 | **หน้าติดตามรถ (แผนที่) ตัดได้ไหม** | `plan/05` D-49 ค่าแนะนำ: "มาพร้อมแอปคนขับ (เฟสขาย 2)" · docs/04 E หน้าติดตามรถ = P1 ↔ backlog นี้วาง P2D-ST6-T05 เป็น "ตัดได้" และขวางโดย X-16 | ทำได้เมื่อได้ผู้ให้บริการแผนที่ (X-16) · ถ้า PO ยืนยัน D-49 ว่าต้องมาพร้อมแอป → เปลี่ยนเป็น "ไม่" และ X-16 ขวางการปล่อย | **[ตัดสินแล้ว — PO 5 ธ.ค. 2569] ไม่ตัด** — ทำทันทีพร้อม 3 มิติ ("ทำให้จบ") · D-49/D-51 เปลี่ยนตาม (plan/05) |

---

## 4. คำตัดสินที่ค้าง และตัวขวางภายนอก

### 4.1 ค่าเริ่มต้นที่สร้างไปก่อนได้

> เก็บเป็น**ค่าตั้ง** (tenant settings registry หรือ `PlatformSetting`) แก้ได้จาก UI + audit · ไม่ hard-code · PO ตอบแล้วเปลี่ยนค่า ไม่ต้องแก้โค้ด

| เรื่อง | task ที่พึ่ง | ค่าเริ่มต้นที่ทีมสร้างตาม | ขวางจริงไหม |
|---|---|---|---|
| **D-47 เทคโนโลยีแอป** | ทุก task ใน P2D-ST1, ST3–ST8 | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้ — รอ PO ยืนยัน]** **React Native + Expo (TypeScript)** ใน workspace ใหม่ `apps/driver` · เหตุผล: (1) monorepo TypeScript เดียว — ใช้ `packages/contracts` (openapi.json), `packages/sdk` (type ของ API), `packages/domain` (กฎ/สถานะ/การคำนวณเงิน) ร่วมกับ API/เว็บ ไม่ต้องเขียนกฎซ้ำอีกภาษา (2) lint/typecheck/test อยู่ใน `turbo` + `pnpm ci:local` ชุดเดียว (3) ทีม (lead + agent lane) เขียน TS/React อยู่แล้วทั้งเฟส 0–1 · เกณฑ์ E2.2: กล้อง (`expo-camera`) / EXIF (เขียน EXIF ใน JS ก่อนอัปโหลด) / SQLite offline เข้ารหัส (`expo-sqlite` + SQLCipher) / background location (`expo-location` + `expo-task-manager`, Android foreground service) / ขนาด APK (Hermes + แยก ABI — วัดใน P2D-ST1-T06 ให้ ≤ 40 MB) / ทีม ✓ · ความเสี่ยงที่รู้: ลายน้ำบนรูป (DR-06) อาจต้องใช้ไลบรารีวาดภาพที่เพิ่มขนาด APK; Expo + pnpm workspace ต้องตั้งค่าให้ถูก — ตรวจใน P2D-ST1-T01 · **ไม่พบข้อความใน docs/spec ที่บังคับ Flutter** (docs/02 §6, docs/04 E2.2: "Flutter หรือ React Native — ยังไม่เลือก"; spec/11 NFR-OPEN-2 ไม่บังคับ) | **ขวาง P2D-ST1-T01 แบบย้อนได้** — ถ้า PO เลือก Flutter ภายหลัง งานฝั่ง server (P2D-ST2, ST5-T01/T02/T04, ST7-T01) ไม่เปลี่ยน แต่งานแอปต้องเริ่มใหม่ → **ขอให้ PO ยืนยันก่อนจบ P2D-ST1** |
| ผู้ให้บริการ build/แจกแอป | P2D-ST1-T06, P2D-ST8-T03 | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** build ในเครื่อง (`expo prebuild` + Gradle) — **ไม่ใช้ EAS Build/Update บน cloud ของ Expo** (ไม่เพิ่มผู้ประมวลผลข้อมูล/บัญชีภายนอก; ใช้ภายหลังได้ถ้า PO อนุมัติ) · แจกทดสอบ = APK ตรง (sideload) ก่อนได้บัญชี Play (X-14) | ไม่ขวาง dev |
| ช่องทาง push | P2D-ST2-T06 | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** server ส่ง **FCM HTTP v1 ตรง** ด้วย device token (`getDevicePushTokenAsync`) — ไม่ผ่าน Expo push service (ไม่เพิ่มตัวกลาง) · interface `PushSender` + adapter mock ใน dev/test | ไม่ขวาง dev · go-live ขวางโดย X-13 |
| OTP คนขับ | P2D-ST2-T01 | ใช้ `OtpChannel` เดิม (P1-ST2-T03) ช่อง `sms` + `DevSmsSender` (เก็บข้อความลง log/ตารางทดสอบ ใช้ได้เฉพาะ local/test — แบบ `MockMessagingProvider`) **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** · คนขับไม่มีอีเมล → ไม่มีทาง fallback อีเมลเหมือนการสมัคร | ไม่ขวาง dev · **go-live ขวางโดย X-04** (ต่อขอบเขตเดิม) |
| ค่าตั้งแอปต่อ tenant | P2D-ST2-T05 และงานแอป | **ชื่อตาม docs/01 §3.9 (tenant_settings):** `offline_enabled = true` (E1) · `dvir_required = false` จนกว่า P2D-ST7 เสร็จ (แทนชื่อ `preTripRequired` ของ spec) · `dispatcher_phone` (ปุ่มโทรใน M6) · `driver_device_trust_days = 30` · `dvir_template` (P2D-ST7) — **ค่าตั้งที่ docs ไม่มี = [DECISION — lead 30 พ.ย. 2569, ย้อนได้]** (ใช้ prefix `driverApp.`): `geofenceDefaultM = 300` (spec §6) · `allowArriveOutsideGeofence = true` + เหตุผลบังคับ (docs E2 geofence) · `offlineMaxHours = 72` (DR-22) · `requireAcceptance = false` (DR-03) · `allowCarrierDrivers = false` (DR-19) · `allowAdvanceRequest = false` (DR-21) · `allowGalleryPhotos = false` (DRV-166) · `minAppVersion` = รุ่นแรกที่ปล่อย · `messageRetentionDays = 180` (DR-26) · **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** ต้องกรอก `dispatcher_phone` ก่อนเปิด add-on Driver app (กันปุ่มโทรว่าง) · **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** สถานที่ไม่มีพิกัด → กด "ถึงจุด" ได้ไม่ต้องเหตุผล + ธง `no_geofence` (spec §9 ข้อ 8 — docs เงียบ) | ไม่ขวาง |
| คนขับ active / add-on | P2D-ST2-T07 | DR-18 | ไม่ขวาง dev · ต้องตอบก่อนคิดเงินจริงเดือนแรก |
| E2E ของแอป | P2D-ST1-T05 และทุกงานแอป | **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** ดู §5 P2D-ST1-T05: (1) ใน `ci:local`: integration test ฝั่ง API ของ flow คนขับทั้งเส้น (vitest, ฐานจริง) + flow test ของแอป (jest-expo + React Native Testing Library + transport ปลอมที่ type จาก OpenAPI + SQLite ในหน่วยความจำ) — **ไม่ต้องมี emulator** (2) opt-in: Maestro บน Android emulator/เครื่องจริงชี้ API ในเครื่อง (`pnpm --filter @tms/driver e2e:device`) + สคริปต์ภาพเทียบ 390×844 — บังคับรันก่อน merge งาน UI แอปและก่อนปล่อย แต่ไม่อยู่ใน `ci:local` · **ไม่ใช้ Expo web + Playwright** เพราะกล้อง/SQLite เข้ารหัส/ตำแหน่งเบื้องหลังไม่ทำงานบนเว็บ = ทดสอบคนละ renderer กับที่ปล่อยจริง | ไม่ขวาง |

### 4.2 ตัวขวางภายนอก (นอกทีม dev) — ต่อเลขจาก `plan/13` §4.2 (X-01–X-12)

| # | ต้องได้อะไร | จากใคร | ขวาง task | ขวางระดับ |
|---|---|---|---|---|
| X-01 (เดิม) | production + staging + object storage (`plan/01` ผู้สมัคร #43) | PO | P2D-ST2-T04 (ไฟล์ขึ้น object storage จริง), P2D-ST8-T05/T06 | **ขวางการปล่อยจริงทั้งหมด** (dev ไม่ขวาง — FileStore ในเครื่อง) |
| X-04 (เดิม — **ขยายขอบเขต**) | ผู้ให้บริการ SMS — เดิมใช้กับ OTP สมัคร (มีทางอีเมลแทน) · **แอปคนขับไม่มีทางแทน** (ไม่มีอีเมล) + ต้องรองรับ SMS Retriever/One-time code (ข้อความตามรูปแบบของ Android) | PO / TL | P2D-ST2-T01 (ส่วน go-live), P2D-ST8-T05 | ไม่ขวาง dev (`DevSmsSender`) · **ขวางปล่อยแอป** |
| X-07 (เดิม — **ติดตาม ACC-22**) | นักบัญชี: ใบเสร็จค่าน้ำมัน/ทางด่วนของคนขับใช้เป็นภาษีซื้อได้ไหม และต้องเก็บอะไร (Q-B21 — **มีแล้ว ACC-22** ใน `plan/06`; ไม่ต้องเพิ่มข้อ แค่ติดตามคำตอบ) · (ระบบจะทำเงินเดือน/หักเงินคนขับเองไหม = Q-A12 เป็นคำตัดสินผู้บริหาร ไม่ใช่คำถามนักบัญชี — `plan/07` §ท้าย; เกี่ยวกับ DR-17) | PO ส่ง | P2D-ST5-T04 (ส่วนรายงาน/ส่งออกให้บัญชี) | ไม่ขวาง dev (เก็บยอดตามใบ ไม่แยก VAT) |
| **X-13** | **Firebase project + service account สำหรับ FCM HTTP v1** (Android) · APNs key = เฟส 3 | TL / Innovera | P2D-ST2-T06 (go-live), P2D-ST6-T02 | ไม่ขวาง dev (adapter mock) · ขวางปล่อย push จริง (แอปยัง poll ได้ — E2.2) |
| **X-14** | **บัญชี Google Play Console แบบองค์กร** (ต้องมี D-U-N-S ของ Innovera) + ชื่อแอป/ชื่อแพ็กเกจ (`th.co.<โดเมน>.driver` — ขึ้นกับ X-09) + keystore อัปโหลด/Play App Signing + ผู้ดูแลบัญชี | Innovera / PO | P2D-ST1-T06 (ส่วนอัปโหลด), P2D-ST8-T03 | ขวางปล่อยผ่าน store (แจก APK ตรงให้นำร่องได้) |
| **X-15** | **usability test คนขับจริง ≥ 5 คน** (รวมคนไม่ถนัดสมาร์ทโฟน) + **เครื่อง Android รุ่นเก่าราคา ≤ 5,000 บาท ≥ 2 เครื่อง** (Android 8–9, RAM 2 GB, จอ 5") สำหรับวัดประสิทธิภาพ/แบต | PO / ลูกค้านำร่อง | P2D-ST8-T01, P2D-ST8-T02 | **ขวางการปล่อย** (K9, E2.2 — docs บังคับก่อนทุก release ใหญ่) |
| **X-16** | **ผู้ให้บริการแผนที่/geocode** สำหรับหน้าติดตามรถ (EXE-Q1 — ยังไม่เลือกตั้งแต่ ST0-T01) · ยืนยันว่าเปิดนำทางด้วย Google Maps URL (deep link ไม่ใช้ API key) ใช้เชิงพาณิชย์ได้ · **[DECISION — lead 5 ธ.ค. 2569, ย้อนได้] X-16 ผู้ให้บริการแผนที่ = MapLibre + OpenFreeMap (เปลี่ยนได้ด้วย env)** — `VITE_MAP_STYLE_URL` + `MAP_TILE_HOSTS` (CSP) · geocode/routing ยังไม่เลือก (ETA ใช้ทางสำรองเส้นตรง EXE-003) | PO / TL | P2D-ST6-T05 · P2D-ST3-T03 (ส่วน deep link — ค่าเริ่มต้นใช้ได้) | แผนที่: ไม่ขวางแล้ว (ค่าเริ่ม OpenFreeMap — ไม่มี SLA; ก่อนขายจริงพิจารณาผู้ให้บริการมี SLA) · geocode/routing: ยังค้าง |
| **X-17** | **ทนาย:** ประกาศความเป็นส่วนตัวของคนขับในแอป (M10 `perm` — แม่แบบให้ tenant แก้ชื่อบริษัท/DPO) · ฐานกฎหมายการเก็บตำแหน่งคนขับ + ระยะเก็บ GPS 90 วัน (DRV-Q1, Q-C7) · ข้อความ Data safety + คำชี้แจง foreground service ชนิด location (Android 14+) ของ Google Play — **plan/07 LEG-19** (แอปไม่ขอ background location แล้ว — P2D-ST6-T04 DECISION 5 ธ.ค. 2569) | PO ส่งทนาย | P2D-ST3-T02 (ข้อความจริง), P2D-ST6-T04, P2D-ST8-T03 | ไม่ขวาง dev (ข้อความร่างติดป้าย "ร่าง — รอทนาย") · **ขวางปล่อย** |
| **X-18** | **tenant นำร่องที่มีคนขับประจำ ≥ 5 คน** ใช้แอปจริง ≥ 2 สัปดาห์ (วัดเกณฑ์ (ข) sync ≥ 99.5%) — ใช้ร่วมกับ D-14 ได้ | PO / sales | P2D-ST8-T05 | ขวางการวัดเกณฑ์ ไม่ขวาง dev |
| (เฟส 3) | บัญชี Apple Developer + APNs | — | — | ไม่อยู่ในไฟล์นี้ |

---

## 5. งานราย stage (P2D-ST0–P2D-ST8)

## P2D-ST0 — เตรียมการ (เอกสาร + คนนอก)

**เป้าหมาย:** ทุกจุดขัดกันใน §3 อยู่ใน `spec/12` §3 พร้อมสถานะ · X-13–X-18 ถูกส่งและมีผู้ติดตาม · PO ยืนยัน D-47 และตอบ OPEN ที่ขวาง

**สิ่งที่ต้องมีก่อนเริ่ม:** ไฟล์นี้ merge แล้ว

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST0-T01 | ลง `spec/12` §3 ครบทุกข้อ DR-01–DR-23 (งานนี้ลงไว้แล้วส่วนที่เกี่ยวกับต้นแบบ — เติมที่เหลือ) + หมายเหตุใน `spec/04` §6–§22 ว่าข้อไหนไม่ใช้เพราะ docs ชนะ (DRV-002/003, DRV-066, DRV-102, DRV-113/132, DRV-162, DRV-166, DRV-200/201, path `/driver/v1/sync`) + ตารางจอ §2.3 ลง `spec/04` §6 | §3 · §2.3 | S | — | — | ทุกแถว DR มีแถวใน spec/12 §3 ชี้กลับไฟล์นี้; spec/04 มีหมายเหตุ "docs ชนะ" ทุกข้อที่ระบุ | ไม่ — DoR ของงาน UI แอป |
| P2D-ST0-T02 | ส่งคำขอภายนอก X-13–X-18 + เพิ่มข้อใน X-04 (SMS สำหรับแอป), ติดตาม X-07 ACC-22 (มีแล้วใน `plan/06`), เพิ่ม X-17 ใน `plan/07` · ตารางติดตามใน PROGRESS "คำถามค้าง" | §4.2 | S | — | PO ส่ง | ทุก X มีผู้รับผิดชอบ + วันที่ส่ง + สถานะใน PROGRESS | ไม่ |
| P2D-ST0-T03 | ประชุม PO: ยืนยัน D-47 (React Native + Expo) · ตอบ DR-03, DR-08, DR-15, DR-17, DR-18, DR-24–DR-28 → บันทึกใน `plan/05` + ไฟล์นี้ | §4.1 · §3 | S | T01 | PO | คำตอบลง `plan/05` พร้อมวันที่; ข้อที่ยังไม่ตอบคงค่าเริ่มต้น §4.1 | ไม่ (D-47 ต้องยืนยันก่อนจบ P2D-ST1) |
| P2D-ST0-T04 | ADR `plan/02` **T-23** "Driver app stack" (T-22 เป็นเลขล่าสุด ณ 30 พ.ย. 2569): รุ่น Expo SDK/React Native ที่ pin (รุ่น stable ≥ 2 สัปดาห์ ณ วันเริ่ม), ไลบรารีกล้อง/EXIF/ลายน้ำ/SQLCipher/ตำแหน่ง/push, pnpm workspace config, minSdk 26, งบขนาด APK ≤ 40 MB, การเก็บ key/secret ในเครื่อง (Keystore) + แผน usability test (สคริปต์งาน 4 ขั้น, เกณฑ์, แบบบันทึก) ตาม K9 | 04 E2.2 · K9 · DRV-069 | S | — | — | ADR merge + แผน usability อยู่ใน `plan/` | ไม่ |

**เสร็จ stage เมื่อ:** spec/12 §3 ครบ DR · X ทุกข้อถูกส่ง · PO ยืนยัน D-47 (หรือบันทึกว่าใช้ค่าเริ่มต้น)

---

## P2D-ST1 — โครงแอป, design tokens และ CI

**เป้าหมาย:** มี `apps/driver` ที่ build ได้ อยู่ใน `pnpm ci:local` (ไม่ต้องมี emulator) หน้าตาพื้นฐานตรงต้นแบบ และมีเครื่องมือถ่ายภาพเทียบ

**สิ่งที่ต้องมีก่อนเริ่ม:** T01 เริ่มได้ทันที (ค่าเริ่มต้น D-47) · ที่เหลือต่อจาก T01

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST1-T01 | สร้าง workspace `apps/driver` (`@tms/driver`): Expo + React Native + TypeScript strict, Android minSdk 26, Hermes · script `lint` (ESLint ชุดเดียวกับ repo), `typecheck` (`tsc --noEmit`), `test` (jest-expo), `build` (= `expo export --platform android` ตรวจ bundle — ไม่ต้องมี Android SDK) ให้ `turbo` รันใน `pnpm ci:local` · ใช้ `@tms/domain` + type จาก `packages/contracts`/`sdk` · ตั้งค่า pnpm ให้ Metro resolve workspace ได้ · README วิธีรันบน emulator · ไม่แตะ `apps/web`/`apps/api` | 02§6 · 04 E2.2 · D-47 | M | — | D-47 (ย้อนได้) | `pnpm ci:local` เขียวทั้ง repo โดยรวม `@tms/driver` (lint/typecheck/test/build) · เครื่องที่ไม่มี Android SDK รัน ci:local ผ่าน · `pnpm --filter @tms/driver android` เปิดแอปเปล่าบน emulator API 26 ได้ | ไม่ |
| P2D-ST1-T02 | Design tokens จากต้นแบบ (ดึงค่าจริงจาก `TMS Driver App.dc.html`: สี `KC` ok/warn/err/info/off, ตัวอักษร IBM Plex Sans Thai Looped ฝังในแอป (ใช้ออฟไลน์), ขนาดตัวอักษร 12–28, radius 999/12/10/16, เส้น `#E4E6E0`, พื้น `#EBEDE8`/`#FFFFFF`, ไอคอน lucide ชุดเดียวกับต้นแบบ) + component พื้นฐาน: แถบหัว 56 (back/ชื่อ/sync icon/กระดิ่ง), แถบปุ่มล่าง (ปุ่มหลัก 56 + ปุ่มรอง, สถานะ disabled พร้อมเหตุผลตาม `P()` ของต้นแบบ), แท็บล่าง 4 ปุ่ม, list row, callout (1 อันต่อจอ), badge สถานะ (`BM`), bottom sheet, toast, segmented, ช่องกรอก · จอ gallery (dev เท่านั้น) เรียงจอแบบโหมด gallery ของต้นแบบ | ต้นแบบ · 04 E2.2 ขนาด · DR-05 | M | T01 | — | ภาพเทียบ 390×844 ของ component ทุกตัวกับต้นแบบ · test snapshot ของ token · ไม่มีสี/ขนาดที่ไม่มาจากต้นแบบ (lint token) | ไม่ |
| P2D-ST1-T03 | i18n ของแอป: catalog ไทยจากข้อความในต้นแบบ (ตรวจคำก่อนใช้ — `design/README.md`) + โครง en/zh แบบ fallback (DR-07, D-11) + lint ห้ามข้อความไทย hard-code + test ความครบของ catalog ไทย · ข้อความ error จาก `problem.*` ใช้ key เดียวกับเว็บ | D-11 · DR-07 · DRV-007/245 | S | T01 | — | lint จับข้อความไทยในโค้ดได้ · catalog ไทยครบ 100% · เปลี่ยนภาษาไม่ต้อง restart | ไม่ |
| P2D-ST1-T04 | ชั้น API ของแอป: client จาก type ของ OpenAPI (`/v1` ชุดเดียว) · header `X-App-Version` + `Idempotency-Key` · จัดการ `426 upgrade_required` (จอบังคับอัปเดต), `401` (refresh → S5), problem+json → ข้อความไทย · เก็บ token ใน secure storage ของเครื่อง · ไม่มี endpoint ลับ | 01§5.5 เวอร์ชันแอป · DRV-102 | S | T01 | — (ใช้ mock ได้ก่อน P2D-ST2-T01) | unit test ทุกกรณี HTTP ข้างต้น · ไม่มี URL นอก `/v1` | ไม่ |
| P2D-ST1-T05 | เครื่องมือทดสอบตาม §4.1: (1) flow test harness (jest-expo + RNTL + transport ปลอม type จาก OpenAPI + SQLite ในหน่วยความจำ + นาฬิกา/เครือข่ายควบคุมได้) (2) `pnpm --filter @tms/driver shots` — ถ่ายภาพจอจาก emulator/เครื่องจริงที่ 390×844 (dp) วางคู่กับภาพจากต้นแบบโหมด gallery ลง `design/compare/` (3) `e2e:device` — Maestro flow ตัวอย่าง login → งานวันนี้ ชี้ API ในเครื่อง (opt-in ไม่อยู่ใน ci:local) | §4.1 E2E · DoD §1.1 | M | T01, T02 | — | flow test ตัวอย่างรันใน ci:local < 60 วิ · shots สร้างภาพเทียบได้ 1 จอ · Maestro ตัวอย่างผ่านบน emulator | ไม่ |
| P2D-ST1-T06 | build รุ่นทดสอบในเครื่อง: `expo prebuild` + Gradle release (แยก ABI arm64-v8a/armeabi-v7a), keystore อัปโหลด (เก็บนอก repo), version code อัตโนมัติ, สคริปต์ตรวจขนาด APK ≤ 40 MB (fail ถ้าเกิน), แจก APK ตรงให้ทดสอบ · ขั้นอัปโหลด Play internal testing เมื่อได้ X-14 | 04 E2.2 ขนาด APK · J Mobile · §4.1 build | M | T01 | X-14 (ส่วนอัปโหลด) · X-09 (ชื่อแพ็กเกจ — ใช้ชื่อชั่วคราวได้) | APK release ติดตั้งบน Android 8 ได้ · ขนาดต่อ ABI ≤ 40 MB (บันทึกใน PR) · ไม่มี secret ใน repo (scan-secrets ผ่าน) | ไม่ |

**เสร็จ stage เมื่อ:** ci:local เขียวรวมแอป · gallery component ตรงต้นแบบ · APK release ติดตั้งบนเครื่อง Android 8 ได้ · PO ยืนยัน D-47

---

## P2D-ST2 — API ฝั่งคนขับ (scope `driver`) และหลังบ้านที่แอปพึ่ง

**เป้าหมาย:** คนขับ login ด้วย OTP ได้ token scope `driver` ที่เห็นเฉพาะงานของตน และส่ง event/POD/ไฟล์แบบ idempotent ผ่าน `/v1/driver/*` ที่เรียก domain service เดิม

**สิ่งที่ต้องมีก่อนเริ่ม:** T01 เริ่มได้ทันที · **migration ถัดไป = 0218** (main ล่าสุด 0217) — จองเลขใน PROGRESS ก่อนเริ่มทุกงานที่มี migration (§6.3)

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST2-T01 | **Login คนขับ:** ตาราง `driver_device` ตาม docs/01 §3.9 (`tenant_id` + RLS; unique tenant×driver×device_id; `refresh_token_hash`, `trusted_until`, `push_token`, `app_version`, `revoked_at/by`) · `POST /v1/oauth/otp` (เบอร์ +66 → E.164; rate limit 3/เบอร์/10 นาที; OTP 6 หลัก 5 นาที เก็บ HMAC; ผิด 5 ครั้งล็อก 15 นาที — DR-11) ผ่าน `OtpChannel` ช่อง sms + `DevSmsSender` · `POST /v1/oauth/token` `grant_type=otp` → เบอร์อยู่หลาย tenant ตอบ `300 {tenants}` (ค้นข้าม tenant ด้วย `phone_norm` ผ่านทางเดียวกับ lookup ของการสมัคร — ไม่เผยชื่อบริษัทเมื่อเบอร์ไม่อยู่ในระบบ DRV-101) → access JWT 15 นาที (`scopes:["driver"]`, `sub=driver_id`, `dev=driver_device_id`) + refresh 30 วันหมุนทุกครั้ง (reuse = เพิกถอนทั้ง family) · กันคนขับ `INACTIVE`/`CARRIER_DRIVER` (DR-19) · **กัน tenant ที่ใช้งานไม่ได้** ทั้งตอนขอ OTP, ออก token และ refresh: สถานะ `suspended`/`cancelled` หรือเลยวัน "ใช้งานได้ถึง" (D-84 — ใช้ `ServiceUntilService`/`effectiveServiceUntil` ตัวเดียวกับ login เว็บ ไม่เขียนกฎซ้ำ) → ปฏิเสธด้วย problem เดียวกับเว็บ (ไม่บอกเหตุผลการเงินแก่คนขับ — ข้อความ "ติดต่อฝ่ายจัดรถของบริษัท") · access token ที่ออกไปแล้วหมดเองใน 15 นาที · `tokenVersion` ของคนขับ — ปิดคนขับ/เพิกถอนเครื่อง = refresh ล้ม · audit `driver.login`, `driver.otp_failed` | 04 E2 M1, A1, E2.3 A · 01§3.9, §5.5 · DRV-100–104 · DR-11, DR-19 | L | — | X-04 (go-live) | test: OTP ถูก/ผิด/ล็อก/rate limit · หลาย tenant → 300 แล้วเลือก · refresh หมุน + reuse detection · เพิกถอนแล้ว refresh 401 · harness isolation ของ `driver_device` · เบอร์ไม่อยู่ในระบบตอบข้อความเดียวกันทุกกรณี · **tenant `suspended` / เลยวันใช้งานได้ถึง → OTP, token และ refresh ถูกปฏิเสธ (test ทั้ง 3 ทาง + เลื่อนนาฬิกาข้ามวัน)** · OpenAPI อัปเดต | ไม่ |
| P2D-ST2-T02 | **Scope guard + งานวันนี้:** principal ชนิด driver (แยกจาก user/API key) + decorator สิทธิ์ `driver` ที่บังคับ "เฉพาะ trip ที่ `driver_id`/`secondary_driver_id` = ตน และวันที่ ±1" · `GET /v1/driver/today?date=` (expand stops, site พิกัด+รัศมี geofence+ผู้ติดต่อ, DO lines, vehicle; `podRequirements` ต่อ stop; `dispatcherPhone`; `serverTime`; ETag/`If-None-Match` → 304) · serializer ตัดราคาขาย/ซื้อ/ที่อยู่ลูกค้าอื่น · `PATCH /v1/driver/today/vehicle` (เปลี่ยนทะเบียน + เหตุผล + audit ผ่าน service จัดรถเดิม — กฎเอกสารรถ/ใบขับขี่ D-07 ยังบังคับ) | 04 E2 M2, A3 Driver · 01§5.5 · K12 | M | T01 | — | test field-level: response ไม่มี field ราคา · คนขับอื่น 404 · tenant อื่น 404 · 304 เมื่อไม่เปลี่ยน · `@TenantResource` + fixture ใน `isolation.test.ts` | ไม่ |
| P2D-ST2-T03 | **Sync batch + POD:** `POST /v1/driver/events` (≤ 100 รายการ, `207` ต่อรายการ applied/duplicate/conflict/rejected, ไม่ใช่ transaction เดียว) · **ขอบเขต body ต่างจาก docs/01 §5.5 (DR-24):** docs ให้ batch เดียวรับ `events[]`, `dvirReports[]`, `expenses[]`, `issues[]` — งานนี้ทำ `events[]` + `odometerReadings[]` (M16 — DR-25) · `issues[]` เพิ่มใน P2D-ST5-T03, `expenses[]` ใน P2D-ST5-T05, `dvirReports[]` ใน P2D-ST7-T01 (ชนิดเดียวกันใน body เดียว ตาม docs — แค่ทยอยทำ) + `POST /v1/driver/stops/{id}/events` + `POST /v1/driver/stops/{id}/pod` (validate `podRequirements` → `422 pod_incomplete` ยกเว้น `attachmentsPending > 0`) — **เรียก stop-events/pod service เดิม** (source `APP` กำหนดจากชนิดผู้เรียก) · migration: `stop_event` + `driver_id`, `driver_device_id`, `app_version`, `geofence_distance_m`, `device_clock_offset_ms`; enum + `DELAY`, `NOTE` (docs/01 §3.9) · geofence: เกินรัศมี → `reason_code_id` บังคับ (เตือนไม่บล็อก) · ตัวนับผลต่อ batch สำหรับเกณฑ์ (ข) (ตาราง `driver_sync_stat` ต่อ tenant×วัน — **ตารางนอก docs/01 §3.9 → DR-26 [OPEN — PO]**) · `device_clock_offset_ms` = คอลัมน์นอก docs (DR-26) · webhook `stop.*`/`pod.captured` ยิงจาก projection เดิม | 04 E1, E2.2 Offline-first, E2 Geofence · 01§3.9, §5.5 · DRV-061/063/067/070–075 · DR-12/13/14 | L | T02 | — | test: ซ้ำ 3 ครั้ง = 1 แถว · id เดิมคนละจุด → 409 `stop_event_duplicate` (เดิม) · มาสลับลำดับ → `sequence_conflict` · มาหลังยกเลิก DO → เก็บ + ธง late (DRV-072) · นาฬิกาเพี้ยน → `clock_skew` ไม่แก้เวลา (DR-13) · batch 100 รายการ < 5 วิ บนฐาน dev (บันทึกเวลา) · web/link ยังผ่าน test เดิมทั้งหมด | ไม่ |
| P2D-ST2-T04 | **ไฟล์จากแอป:** อัปโหลดแบบ idempotent ด้วย `clientDocumentId` (รับซ้ำ = ผลเดิม; ต่อได้เมื่อหลุด) ผ่าน `/v1/documents` เดิมที่ scope `driver` ใช้ได้ · kind `POD_PHOTO / SIGNATURE / RECEIPT / ISSUE_PHOTO / DVIR_PHOTO / ODOMETER_PHOTO` · ตรวจ MIME จริง + ≤ 1 MB (POD) / 2 MB (ใบเสร็จ) · เก็บ EXIF ใน `document.metadata` · ไฟล์มาครบ → ลด `stop_event.attachments_pending` → คำนวณ `pod_status` ใหม่ · ไฟล์ค้าง > 24 ชม. → ธงให้ผู้จัดรถ (DRV-165 ส่วนไม่ใช่ AI) | 04 E2.2 รูปภาพ · 01§5.5 `POST /documents` · DRV-063/064 | M | T02 | X-01 (object storage go-live) | test: อัปโหลดซ้ำ = 1 ไฟล์ · เกินขนาด/ผิด MIME 422 · event ก่อนไฟล์ → POD PARTIAL → ไฟล์ครบ → COMPLETE · คนขับอัปโหลดให้ stop ของคนอื่นไม่ได้ (404) | ไม่ |
| P2D-ST2-T05 | **หลังบ้าน (เว็บ) ของแอป:** drawer คนขับ — ส่วน "แอปคนขับ" (เครื่องที่จำไว้, เวอร์ชันแอป, ใช้ล่าสุด, ปุ่มเพิกถอน + เหตุผล ≥ 10 ตัว + audit — `DELETE /v1/drivers/{id}/devices/{deviceId}`) + ปุ่ม "ส่งลิงก์ติดตั้งแอป" (LINE/SMS ผ่าน messaging เดิม) · หน้า "ตั้งค่า → แอปคนขับ" (ค่าตั้ง §4.1 + ข้อความประกาศความเป็นส่วนตัวที่ tenant แก้ชื่อบริษัท/DPO ได้ — DRV-241) · ประกอบจากโครงสร้างต้นแบบ v4 (DR-20, D-83) | 04 E1 Offline setting, E2.3 A · DRV-241 · DR-20 | M | T01 | — | ภาพเทียบ 1440 กับหน้าต้นแบบที่ใช้เป็นโครง · เพิกถอนแล้วแอปออกจากระบบเมื่อออนไลน์ครั้งถัดไปโดยส่งคิวค้างก่อน (DRV-104) · ค่าผิด type 422 · **แก้ค่าตั้งแอปทุกครั้งลง audit (ค่าเดิม/ใหม่/ผู้แก้) · test isolation: tenant A อ่าน/แก้ค่าตั้งและรายการเครื่องของ tenant B ไม่ได้ (404)** | ไม่ |
| P2D-ST2-T06 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge]** **Push channel:** interface `PushSender` + adapter FCM HTTP v1 (service account จาก env, ไม่เก็บใน DB) + mock ใน dev/test · `PUT /v1/driver/me/devices/current/push-token` · ส่งผ่าน outbox/job (retry, token ตาย → ล้าง `push_token`) · เหตุการณ์: งานใหม่ (เสียงต่าง DRV-120), เปลี่ยนแผน (เวลา/จุด/ลำดับ/ยกเลิก — DRV-230), ข้อความจากผู้จัดรถ, ผลอนุมัติค่าใช้จ่าย · payload มีแค่ id + ชนิด (ไม่ใส่ข้อมูลส่วนบุคคล) — แตะแล้วแอปดึง `/today` | 04 E2.2 Push, E2.3 I · §4.1 push | M | T01 | X-13 (go-live) | test: ส่งเมื่อ dispatcher แก้เวลา stop · token ตายถูกล้าง · ไม่มี push token = ไม่ส่ง ไม่ error · payload ไม่มีชื่อ/เบอร์/ที่อยู่ | ไม่ |
| P2D-ST2-T07 | **Add-on Driver app + นับคนขับ active:** feature `drv_app` + add-on `driver_app` 80.00 บาท/คนขับ active/เดือน (ชนิดนับตามการใช้จริง — ขยาย `AddOn` ให้รองรับ `metered` โดยไม่เปลี่ยนของเดิม) · ตาราง `active_driver_usage` (unique tenant×เดือน×คนขับ, insert ครั้งแรกที่เข้าเงื่อนไข DR-18 — ตารางนอก docs/01 §3.9 → DR-26, แบบเดียวกับ `active_vehicle_usage`) · แสดงใน usage/ประมาณการ/CSV ของ P1-ST3-T01 และ Console · ไม่มี add-on → `POST /oauth/token` ตอบ 403 `feature_not_in_plan` (ลิงก์ M10 ไม่กระทบ — K2) · trial นับแต่ไม่คิด · เงินคิดใน `packages/domain` `numeric(14,2)` | 02§3.3, §7 · K1, K2 · D-84 · DR-18 | M | T01 | DR-18 [OPEN — PO] (ไม่ขวางการสร้าง) | unit test ตารางกรณี (0/1/n คนขับ, ข้ามเดือน, trial) · คนขับเดียวกันหลายเครื่อง = 1 · ปิด add-on กลางเดือน → login ใหม่ไม่ได้ แต่คิวค้างส่งได้ · isolation ของตารางใหม่ | ไม่ |

**เสร็จ stage เมื่อ**
- test เขียวรวม harness แยก tenant ของตารางใหม่ (`driver_device`, `active_driver_usage`, `driver_sync_stat`) + test field-level ของ scope `driver`
- integration test flow คนขับทั้งเส้นฝั่ง API (OTP → today → events ออฟไลน์ย้อนหลัง → POD → ไฟล์ → web เห็นผล) อยู่ใน ci:local
- OpenAPI + diff gate + docs:build ผ่าน

**เดโมท้าย stage** (ด้วย curl/Postman — ยังไม่มีจอ)
1. ขอ OTP ด้วยเบอร์คนขับเดโม → อ่านรหัสจาก `DevSmsSender` → ได้ token → `GET /v1/driver/today` เห็นเฉพาะเที่ยวของตน ไม่มีราคา
2. ส่ง batch ที่มี ARRIVE ซ้ำ 3 ครั้ง + COMPLETE ก่อน ARRIVE → 207 แสดง duplicate/conflict · หน้าเว็บเที่ยวแสดงธงให้ผู้จัดรถตัดสิน
3. admin เพิกถอนเครื่องในเว็บ → refresh ของแอปล้ม

---

## P2D-ST3 — แอป: ออฟไลน์, เข้าสู่ระบบ, งานวันนี้

**เป้าหมาย:** คนขับเปิดแอป login เห็นงานวันนี้ กดออกเดินทาง/ถึงจุด/ขึ้นของเสร็จได้ทั้งออนไลน์และออฟไลน์ และเห็นคิวที่รอส่ง

**สิ่งที่ต้องมีก่อนเริ่ม:** P2D-ST1-T01–T04 · T02/T03 ใช้ API จริงจาก P2D-ST2-T01–T03 (ทำคู่ขนานด้วย transport ปลอมได้)

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST3-T01 | **Local DB + outbox engine** (โค้ด TS ล้วน test ได้ใน node): SQLite เข้ารหัส (key ใน Keystore) แยกต่อ tenant (DRV-103) · cache `/today` ทั้งวัน + ETag · outbox `pending → sending → synced / failed`, ไฟล์ `queued → uploading → uploaded` (ส่งหลัง event ที่อ้าง) · เรียงตาม `occurredAt` · batch ≤ 50 · backoff 5 วิ → 30 วิ → 2 นาที → 5 นาที ไม่จำกัดครั้งจนได้ 4xx ถาวร (ไม่ใช่ 408/429) · ตรวจเครือข่าย · `clientEventId` UUIDv4 + `occurredAt` + GPS/accuracy ทุก event · วัด offset นาฬิกาจาก `serverTime` · ลบเที่ยวที่ปิดและ sync ครบหลัง 7 วัน (DRV-069) · เตือนไฟล์ค้าง ≥ 500 MB (J) | 04 E1 Outbox, E2.2 Offline-first, J Mobile · DRV-060/063/065/069 | L | P2D-ST1-T04 | — | unit test: ตัดเน็ตกลางการส่ง → ไม่ซ้ำ ไม่หาย · 4xx ถาวร → failed + เหตุผล · ฆ่าแอประหว่างส่ง → เปิดใหม่ส่งต่อ · ไฟล์ไม่ส่งก่อน event · 1,000 event ในคิวยังเปิดแอป < 2 วิ (วัดบน emulator) | ไม่ |
| P2D-ST3-T02 | **M1 `login` + M10 `perm` + S5 `s_sess`:** เบอร์ +66 คงที่ + 9 หลัก → "ขอรหัส OTP" → OTP 6 หลัก (auto-fill ด้วย SMS Retriever) นับถอยหลังขอใหม่ 60 วิ + ช่อง "จำเครื่องนี้ 30 วัน" → เลือกบริษัท (ถ้า > 1) · ไม่มีเน็ตครั้งแรก → ข้อความตามต้นแบบ · M10: ประกาศความเป็นส่วนตัว (ข้อความจาก tenant — "ร่าง — รอทนาย" จนกว่า X-17) → ปุ่มยืนยันตามต้นแบบ (ถ้อยคำ "รับทราบ" หรือ "ยินยอม" = **DR-27 [OPEN — PO/ทนาย]** รอ X-17 — งานนี้ไม่ตัดสิน; ข้อความปุ่มอยู่ใน catalog เปลี่ยนได้โดยไม่แก้โค้ด) เก็บ `noticeVersion` + ขอสิทธิ์ตำแหน่ง/กล้อง/แจ้งเตือนทีละตัวพร้อมผลถ้าไม่ให้ · S5: dialog "ข้อมูลที่ยังไม่ส่งจะไม่หาย" → login เบอร์เดิมแล้วส่งคิวต่อ (DRV-254) | 04 E2 M1, J PDPA · DRV-100–104, 240–246, 254 · ต้นแบบ `login`, `perm`, `s_sess` | M | T01, P2D-ST2-T01, P2D-ST1-T02/T03 | X-17 (ข้อความประกาศจริง) | ภาพเทียบ 390×844 ทุกขั้น · flow test: 2 บริษัท → เลือก · OTP ผิด 5 ครั้ง → ข้อความล็อก · session หมดพร้อมคิว 5 รายการ → login ใหม่ส่งครบ · ไม่ผ่าน M10 ไม่เห็น M2 | ไม่ |
| P2D-ST3-T03 | **M2 `home` + M3 `job` + S1 `s_empty` + S2 `s_gps`:** M2 ตามต้นแบบ (ทะเบียนรถวันนี้ + เปลี่ยน + เหตุผล, สถานะตรวจรถ (ซ่อนจน P2D-ST7), การ์ดงาน, ไอคอน sync → M17, ดึงลงรีเฟรช) · M3 stepper จุด, **นำทาง** (Google Maps URL ด้วยพิกัด / ที่อยู่ข้อความถ้าไม่มีพิกัด), **โทร** (dialer; ซ่อนเบอร์ถ้า tenant ตั้ง — DRV-114), รายการสินค้า + จำนวนแผน, ปุ่มหลักตามขั้น **ออกเดินทาง → ถึงจุด → ขึ้นของเสร็จ (จุดรับ → M12) / ส่งของ (จุดส่ง → M4)** · นอก geofence → dialog เหตุผลจาก reason master + ระยะ "ห่างจุด 1.2 กม." (เตือนไม่บล็อก) · งานถูกยกเลิก/แก้ → แสดงตามต้นแบบ (DRV-070) · S2 แถบส้มทุกจอเมื่อปิด GPS ขณะมีงาน · ทุกปุ่มทำงานออฟไลน์ | 04 E2 M2/M3, E2 Geofence · DRV-110/112/114, 250/251 · ต้นแบบ `home`, `job`, `s_empty`, `s_gps` · DR-02 | L | T01, P2D-ST2-T02/T03 | X-16 (ยืนยัน deep link — ค่าเริ่มต้นใช้ได้) | ภาพเทียบทุกสถานะ (ออนไลน์/ออฟไลน์/ว่าง/GPS ปิด) · flow test ออฟไลน์: ออกเดินทาง → ถึงจุด → ต่อเน็ต → server มี 2 event ลำดับถูก · นอกรัศมีต้องเลือกเหตุผล · ไม่มีพิกัดสถานที่ → กดได้ + ธง `no_geofence` ([DECISION] §4.1) | ไม่ |
| P2D-ST3-T04 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · ค้าง: "แจ้งปัญหาให้ support" — spec/12 §3]** **M17 `queue` + S4 `s_fail`:** หัวจอสถานะเครือข่าย + "ส่งล่าสุด hh:mm" · รายการ (ไอคอนชนิด · ชื่อ · เวลาที่บันทึก (`occurredAt`) · สถานะ/เปอร์เซ็นต์) · "ส่งตอนนี้" · "ลองใหม่" · ส่วน "ส่งแล้ว 24 ชม." พับ · ไม่มีปุ่มลบ (DRV-220) · S4 ไอคอนแดง + "แจ้งปัญหาให้ support" (แนบ log ไม่มีข้อมูลส่วนบุคคลเกินจำเป็น) · ออกจากระบบไม่ได้ถ้ามีคิวค้าง (DRV-246) | 04 E1 Outbox · DRV-220/221/246/253 · ต้นแบบ `queue`, `s_fail` | S | T01 | — | ภาพเทียบ · flow test: 3 รูปค้าง → เน็ตกลับ → ส่งเองโดยไม่เปิด M17 · กดออกจากระบบขณะมีคิว → dialog ไม่ให้ออก | ไม่ |
| P2D-ST3-T05 | **[เสร็จ 7 ธ.ค. 2569 — รอ review/merge]** **เข้าแอปด้วย QR ที่บริษัทออกให้ (D-85):** API ออก/ใช้ QR + รหัส 8 หลัก (migration 0242) · เว็บ drawer คนขับ "สร้าง QR เข้าแอป" · แอป M1 "สแกน QR" · session 90 วันแบบเลื่อน · แอป 0.0.4 | D-85 · spec/04 §8 | M | T02 | — | สแกน/กรอกรหัสแล้วเข้าแอปได้ครั้งเดียวภายใน 10 นาที · ออกใหม่ใบเดิมใช้ไม่ได้ · เลื่อน 90 วัน · OTP เหมือนเดิม | ไม่ |
| P2D-ST3-T06 | **[เสร็จ 7 ธ.ค. 2569 — รอ review/merge]** **หลักฐานรับทราบประกาศความเป็นส่วนตัว + ทางออกของใบตรวจรถที่ระบบไม่รับ:** `POST /v1/driver/privacy-acknowledgements` (migration 0243 append-only) · แอปส่งเบื้องหลัง + ส่งค่าที่ 0.0.3–0.0.4 เก็บไว้ · เว็บ drawer คนขับแสดงสถานะ · M17 "ไม่ส่งรายการนี้" (`POST /v1/driver/discarded-items`) · แอป 0.0.5 | spec/04 §19/§21 · DRV-220/240/241/246 | S | T05 | — | integration + แยกข้อมูล · flow test คิวค้าง `critical_na` → ออกจากระบบได้ | ไม่ |

**เสร็จ stage เมื่อ:** โหมดเครื่องบินทั้งเช้า → ต่อเน็ต → server ได้ event ครบตามลำดับ ไม่ซ้ำ (เดโมบน emulator + Maestro) · ภาพเทียบ M1/M10/M2/M3/M17/S1/S2/S4/S5 ผ่าน QA

---

## P2D-ST4 — POD ในแอป

**เป้าหมาย:** คนขับปิด stop ได้ใน ≤ 4 ขั้น ตาม checklist ของลูกค้า พร้อมรูปที่ฝังเวลา/พิกัด ทั้งออฟไลน์

**สิ่งที่ต้องมีก่อนเริ่ม:** P2D-ST3-T01/T03 · P2D-ST2-T03/T04

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST4-T01 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge: กล้องในแอป + ย่อ/≤ 1 MB/ลายน้ำ/EXIF (`apps/driver/src/media`) + อัปโหลด `POST /v1/documents` → PUT ผ่าน outbox + S3 · ค้าง: pixel ลายน้ำ/เวลา/ขนาด APK ตรวจบนเครื่อง]** **กล้องและรูป:** กล้องในแอป (ไม่เลือกจากคลังภาพ เว้นแต่ `allowGalleryPhotos` — DRV-166) · บีบอัดด้านยาว ≤ 1600 px JPEG q≈80 ≤ 1 MB · **เขียน EXIF** (DateTimeOriginal, GPS, อุปกรณ์) **+ ลายน้ำเวลา/พิกัดมุมล่าง** (DR-06) · ≤ 10 ใบ/stop (J) · ลายเซ็นบนจอ → PNG · เครื่องเหลือ < 200 MB → ลด 1024 px + เตือน · S3 `s_cam` ไม่ให้สิทธิ์กล้อง | 04 E2.2 รูปภาพ, J Mobile · DRV-064/166/252 · DR-06 · ต้นแบบ `s_cam` | M | P2D-ST1-T02, P2D-ST2-T04 | — | test: รูปออกมา ≤ 1 MB มี EXIF ครบ + ลายน้ำ (ตรวจ pixel มุมล่าง) · ภาพเทียบ S3 · เวลาประมวลผล/รูปบนเครื่องรุ่นเก่า < 2 วิ (บันทึกใน PR) | ไม่ |
| P2D-ST4-T02 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge: M12 + server รับ `payload.lines`/`photoDocumentIds` ของ LOADED (docs/01 §3.9) · เหตุผลต่างแผน = `note` (spec/12 §3)]** **M12 `load` ขึ้นของต้นทาง:** จำนวนจริงต่อรายการ (+/− และพิมพ์), สแกนบาร์โค้ด/QR นับอัตโนมัติ (ซ้ำ = เตือนไม่นับ), รูปสินค้า/ตู้ตามค่าตั้ง, น้ำหนักชั่ง + รูปใบชั่ง (ถ้าตั้ง) · จำนวนต่างแผน → เหตุผลบังคับ + แจ้งผู้จัดรถ · ช่องเลขซีลซ่อน (DR-10) · เขียน event `LOADED` + `payload.lines` · `loadedQty` เป็นค่าตั้งต้นของ POD | 04 E2 M3 "ขึ้นของเสร็จ", 01§3.9 LOADED · DRV-150/151/153 · ต้นแบบ `load` | M | P2D-ST3-T03, T01 | — | ภาพเทียบ · flow test: แผน 120 ใส่ 118 → ต้องเลือกเหตุผล · **สแกนรหัสเดิมซ้ำ → เตือน "สแกนแล้ว" และจำนวนไม่เพิ่ม (DRV-151)** · ออฟไลน์ได้ · น้ำหนักเกินความจุ → เตือนตาม D-07 ของเฟส 0 (ไม่เพิ่มกฎใหม่) | ไม่ |
| P2D-ST4-T03 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge: M4 ตาม `podRequirements` + M5 · flow test ครบ (Maestro นับขั้นค้าง — ต้องมีเครื่อง)]** **M4 `pod` + M5 `done`:** ขั้นตาม `podRequirements` ของลูกค้าของ DO (PHOTO / SIGNATURE / NOTE / BARCODE / BOOLEAN / SINGLE_CHOICE / PIN / RATING ตาม E2 + Disabled/Enabled/Required, ชุดสำเร็จ vs ไม่สำเร็จ) · actual qty ต่อรายการ (ค่าเริ่ม = ขึ้นจริง/แผน) + เหตุผลหมวด "ปฏิเสธรับ" ชุดเดียวต่อ DO (D68-90) · ชื่อผู้รับ + ความสัมพันธ์ · น้ำหนักชั่ง · ปุ่ม "ยืนยันส่งของ" disabled พร้อมบอกขั้นที่ขาด · หลาย DO ในจุดเดียว → POD แยกต่อ DO ใช้ลายเซ็นร่วมได้ (DRV-160) · แถว COD ซ่อน (DR-08) · M5 สรุป + "ไปจุดถัดไป"/"จบเที่ยว" + banner offline "บันทึกในเครื่องแล้ว จะส่งเมื่อมีสัญญาณ (รอส่ง N รายการ)" · ยืนยันแล้วแก้จากแอปไม่ได้ (DRV-164) · **นับขั้น ≤ 4 ต่อ stop** สำหรับ checklist ค่าเริ่ม (รูป + ลายเซ็น + ชื่อ) | 04 E2 M4/M5, E2 POD checklist / Actual qty, K9 · 01§5.5 pod · DRV-160/161/163/164 · ต้นแบบ `pod`, `done` · DR-08 | L | T01, P2D-ST3-T03 | — | ภาพเทียบ M4 (หลายโปรไฟล์) + M5 (ออนไลน์/ออฟไลน์) · flow test: โปรไฟล์ลูกค้า A (รูป ≥ 2, ลายเซ็นบังคับ) ส่งไม่ครบ → ปุ่มเทา · ออฟไลน์ → M5 "รอส่ง" → ต่อเน็ต → เว็บเห็น POD + รูปครบ · Maestro: ถึงจุด → POD → ยืนยัน ≤ 4 ขั้น | ไม่ |
| P2D-ST4-T04 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge: M13 + `/today.stopReasons` · UNDELIVERED_RETAIN ใช้ service เดิม]** **M13 `fail` ส่งไม่สำเร็จ/บางส่วน:** เหตุผลจาก reason master หมวด "ส่งไม่สำเร็จ" (snapshot ข้อความ) · จำนวนส่งได้/คืน (คืน = ขึ้น − ส่ง อัตโนมัติ) · รูปบังคับตามธงของเหตุผล · outcome `FAILED` หรือ **`UNDELIVERED_RETAIN`** (ของยังอยู่บนรถ → auto-reschedule ตาม D68-50: DO ใหม่ DRAFT นอกเที่ยว เพดาน `dispatch.maxAutoReschedules`) · ช่อง "นัดส่งใหม่" ที่ผู้รับขอ (ข้อเสนอ ไม่จัดรถ) · ใช้กับจุดรับได้ (DRV-173) | 04 E2 M4 "ส่งไม่สำเร็จ", E2 Undelivered-retain · DRV-170–173 · ต้นแบบ `fail` | M | T03 | — | ภาพเทียบ · flow test: ส่ง 80/100 → คืน 20 + stop partial · เหตุผลที่ตั้ง autoReschedule → เว็บมี DO DRAFT ใหม่ (ใช้ service เดิม — ไม่มี logic ใหม่) | ไม่ |
| P2D-ST4-T05 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge: M14 (NOTE + marker) + M16 (`odometerReadings[]`, `/today` `trip.odometer`)]** **M14 `wait` + M16 `end`:** M14 ตามต้นแบบ — ถึงจุด (จาก event ARRIVE), เริ่มลงของ / ลงของเสร็จ = event `NOTE` + `payload.marker` (DR-15 ค่าเริ่ม) · ไม่มีการแก้เวลาในแอป · M16 สรุปเที่ยว (จุดสำเร็จ/บางส่วน/ไม่สำเร็จ, ของค้างบนรถ) + เลขไมล์ปิด → `vehicle_odometer_reading` source `TRIP` (กฎ DR-16: ≥ เลขไมล์เริ่ม และ ≥ reading ล่าสุด; ส่งเป็น `odometerReadings[]` ของ batch — server อยู่ใน P2D-ST2-T03, DR-25) + รูปหน้าปัดถ้าตั้ง + "คืนเงินทอน" เฉพาะเงินเบิก (ซ่อนจนกว่า P2D-ST5-T04 เสร็จ) · ไม่เปลี่ยนสถานะ trip (DR-16) · มีคิวค้าง → เตือนไม่ให้ลบแอป | 04 E2 M5, E2 Detention · DRV-180–182/210/212/213 · ต้นแบบ `wait`, `end` · DR-15, DR-16 | M | T03 | DR-15 [OPEN — PO] (ไม่ขวางการสร้าง) | ภาพเทียบ · flow test: เลขไมล์ปิดต่ำกว่าเริ่ม → ส่งไม่ได้ · ค่ารอบนเว็บยังคิดตามสูตรเดิม (test เดิมผ่าน) | ใช่ (M14) — M16 ไม่ |

**เสร็จ stage เมื่อ:** เดโม 1 เที่ยว 3 จุด (รับ 1 ส่ง 2: สำเร็จ 1 ไม่สำเร็จ-ของค้างรถ 1) ทั้งหมดในโหมดเครื่องบิน แล้วต่อเน็ต → เว็บเห็นสถานะ/POD/รูป/DO ใหม่ครบ · Maestro นับขั้นต่อ stop ≤ 4

---

## P2D-ST5 — แจ้งปัญหา และเบิกเงิน/น้ำมัน (รวมหลังบ้านที่แอปเขียนลง)

**เป้าหมาย:** สิ่งที่คนขับแจ้ง/บันทึกในแอปไปถึงคนที่ต้องจัดการในเว็บ (ใบสั่งซ่อม, อุบัติเหตุ, ค่าใช้จ่ายรออนุมัติ, เงินเบิกคงเหลือ) โดยไม่คีย์ซ้ำ (K4)

**สิ่งที่ต้องมีก่อนเริ่ม:** T01, T02, T04 เริ่มได้ทันที (ไม่พึ่งแอป) · T06 ต่อจาก T04 · T03, T05 ต่อจาก P2D-ST3/ST4-T01

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST5-T01 | **ใบสั่งซ่อม (ส่วนที่แอปต้องใช้):** ตาราง `work_order` ตาม docs/01 (`origin` DRIVER_REPORT/MANUAL/…, สถานะตาม state machine docs/01 — ทำ REPORTED → APPROVED / REJECTED / CANCELLED + เหตุผล + audit; ขั้น IN_PROGRESS/DONE/CLOSED + `vehicle.status = MAINTENANCE` ทำตาม state machine แต่ไม่มีรายการงาน/อะไหล่/วงเงิน) · `/v1/work-orders` (list/get/create/transition) · หน้าเว็บ "ใบสั่งซ่อม" ตามต้นแบบ v4 `wo` (รายการ + drawer) เฉพาะช่องที่มีข้อมูล · แจ้ง dispatcher เมื่อมีใบจากแอป | 04 B2 ส่วน 4, E2.3 B2 · 01 `work_order` + state machine · DR-23 | L | — | — | ภาพเทียบ 1440 กับ v4 `wo` · test state machine ทุก transition + เหตุผล · isolation · `vehicle.status` เปลี่ยนตาม docs | ไม่ |
| P2D-ST5-T02 | **อุบัติเหตุ (ส่วนที่แอปต้องใช้):** ตาราง `incident` ตาม docs/01 (สถานะ แจ้ง → … ตาม docs; ช่องเงิน `numeric(14,2)` เก็บได้แต่ไม่คำนวณเคลม) · `/v1/incidents` · หน้าเว็บ "อุบัติเหตุและเคลม" ตามต้นแบบ v4 `acc` (รายการ + drawer, ที่มา "แอปคนขับ") · ผูก WO ได้ | 04 B2 ส่วน 8, E2.3 B2 · 01 `incident` · DR-23 | M | — | — | ภาพเทียบ 1440 · test สถานะ + isolation · ส่วนที่เราจ่ายเอง → `vehicle_cost` INCIDENT เมื่อกรอก (ตาม docs/01) | ไม่ |
| P2D-ST5-T03 | **M6 `issue` แจ้งปัญหา:** 5 ประเภทตามต้นแบบ/docs (รถเสีย · อุบัติเหตุ · ล่าช้า · ปัญหาที่ลูกค้า · อื่นๆ) + ข้อความ + รูป (บังคับเมื่อรถเสีย/อุบัติเหตุ ตามต้นแบบ) + พิกัดอัตโนมัติ + เที่ยว/จุดที่เกี่ยว + ปุ่มโทรฝ่ายจัดรถ · `POST /v1/driver/issues` → รถเสีย = `work_order` REPORTED (origin DRIVER_REPORT), อุบัติเหตุ = `incident` แจ้งเหตุ, ล่าช้า = `stop_event` DELAY, ทุกประเภทแจ้ง dispatcher · ส่งออฟไลน์ได้ (ปุ่มโทรใช้ได้โดยไม่ต้องเน็ต) | 04 E2 M6 · 01§5.5 `/driver/issues` · DRV-190–193 · ต้นแบบ `issue` | M | T01, T02, P2D-ST3-T03, P2D-ST4-T01 | — | ภาพเทียบ · flow test ออฟไลน์ · server: รถเสีย → WO REPORTED + แจ้งเตือน · อุบัติเหตุไม่มีรูป → ส่งไม่ได้ · idempotent ด้วย `clientEventId` **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · lane mops `p2/driver-app-ops-screens`]** | ไม่ |
| P2D-ST5-T04 | **เงินเบิกคนขับ (F7 cash advance — หลังบ้าน):** จ่ายเงินเบิกต่อเที่ยว/วัน → คนขับเคลียร์ด้วยใบเสร็จ (ค่าใช้จ่ายจาก T06/แอป) → อนุมัติ/ตีกลับ + เหตุผล + audit → คืนส่วนต่าง (รวม "คืนเงินทอน" จาก M16) · ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน คำนวณใน `packages/domain` · `/v1/cash-advances` · หน้าเว็บ "เงินเบิกคนขับ" ตาม v4 `adv` (รายการ + drawer + บันทึกจ่าย/คืน) · เงินทุกช่อง `numeric(14,2)` · การหักค่าเที่ยว = ไม่ทำ (DR-17) | 04 F7 Cash advance, E2.3 F7 · DR-23 | M | — | — | unit test ยอดคงเหลือตารางกรณี (ทศนิยม 2 ตำแหน่ง, ตีกลับ, คืนบางส่วน) · ภาพเทียบ 1440 กับ v4 `adv` · isolation · สิทธิ์ตาม A3 (บัญชี/ผู้อนุมัติ) · ทุกการอนุมัติ/ตีกลับมีเหตุผล + audit | ไม่ |
| P2D-ST5-T05 | **M8 `adv` + M15 `exp`:** M8 "เงินเบิกคงเหลือ" + รายการเงินเบิกที่ได้รับ + ค่าใช้จ่ายที่ส่ง (รอส่ง/รอตรวจ/อนุมัติ/ปฏิเสธ + เหตุผล) + "+ บันทึกค่าใช้จ่าย" · M15 ประเภท, จำนวนเงิน, ลิตร + ราคา/ลิตร + เต็มถัง + เลขไมล์ (เฉพาะน้ำมัน; ลิตร ≤ ความจุถัง × 1.05; ยอด ≈ ลิตร × ราคา ± 1.00), ปั๊ม/ร้าน, รูปใบเสร็จบังคับ, หมายเหตุ · ข้อความ/สถานะ AI ซ่อน (DR-09) · "ขอเบิกเพิ่ม" หลังค่าตั้ง (DR-21) · `GET/POST /v1/driver/expenses`, `POST /v1/driver/expenses/advance-requests` · ออฟไลน์ได้ · เงินในแอปเป็น string ทศนิยม | 04 E2 M8, B2 ส่วน 6 · 01§5.5 expenses · DRV-202/204 · ต้นแบบ `adv`, `exp` · DR-09, DR-21 | M | T04, T06, P2D-ST4-T01, P2D-ST3-T01 | — | ภาพเทียบ · flow test: น้ำมัน 450 ลิตร ถัง 200 → ส่งไม่ได้ · ไม่มีรูป → ส่งไม่ได้ · ออฟไลน์ → รอส่ง → อนุมัติในเว็บ → push → M8 เป็น "อนุมัติ" · ไม่มี float ใน payload (test) **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · lane mops `p2/driver-app-ops-screens`]** | ไม่ |
| P2D-ST5-T06 | **น้ำมัน/ค่าใช้จ่ายเดินรถ (หลังบ้าน):** `fuel_log` ตาม docs/01 (source DRIVER_APP/MANUAL, `cash_advance_id`, ลิตร/ราคาต่อลิตร/เลขไมล์) → `vehicle_cost` อัตโนมัติ (FUEL/TOLL/PARKING/FINE/OTHER) **เมื่ออนุมัติ** — ไม่คีย์ซ้ำ (K4) · เลขไมล์ → `vehicle_odometer_reading` source `FUEL_LOG` · `/v1/fuel-logs` (+ อนุมัติ/ตีกลับ + เหตุผล + audit) · หน้าเว็บ "น้ำมันและค่าใช้จ่าย" ตาม v4 `fuel` (รายการ + drawer + บันทึกด้วยมือ; ปุ่ม import บัตรฟลีทซ่อน — §9) · **ไม่แยก VAT/ไม่ทำภาษีซื้อ** (ACC-22 → X-07) | 04 B2 ส่วน 6, E2.3 B2 · 01 `fuel_log`, `vehicle_cost` · DR-23 | M | T04 | X-07 (ส่วนส่งออกให้บัญชี — ไม่ขวาง dev) | อนุมัติแล้วมี `vehicle_cost` 1 แถว (อนุมัติซ้ำไม่สร้างเพิ่ม) · ตีกลับไม่มี `vehicle_cost` · ผูกเงินเบิกแล้วยอดคงเหลือ T04 ลด · ภาพเทียบ 1440 กับ v4 `fuel` · isolation | ไม่ |

**เสร็จ stage เมื่อ:** แจ้งรถเสียจากแอป → เว็บมีใบสั่งซ่อม REPORTED + แจ้งเตือน · บันทึกน้ำมันจากแอป → บัญชีอนุมัติ → ยอดเงินเบิกคงเหลือในแอปลด + `vehicle_cost` 1 แถว · test isolation ของ `work_order`, `incident`, `fuel_log`, cash advance (T04 + T06)

---

## P2D-ST6 — ของฉัน, ข้อความ, push และตำแหน่ง

**สิ่งที่ต้องมีก่อนเริ่ม:** P2D-ST3-T02/T03 · P2D-ST2-T06

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST6-T01 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · ค้าง: อัปโหลดใบขับขี่ใหม่ (`driver_change_request` + อนุมัติในเว็บ), อุปกรณ์ที่จำไว้/เพิกถอนเอง, `PATCH /v1/driver/me` — spec/12 §3]** **M9 `me` ของฉัน:** ชื่อ, บริษัท (สลับได้ถ้า > 1 — ข้อมูลออฟไลน์แยก), รถประจำ, สรุปเดือนนี้ (เที่ยวจบ, จุดสำเร็จ/ไม่สำเร็จ, กม.) · ส่วนใบจ่ายค่าเที่ยวซ่อน (DR-17) · ใบขับขี่ (เลขปิดบางส่วน, ประเภท, วันหมดอายุ, เตือน ≤ 30 วันตาม docs (ต้นแบบ "หมดใน 25 วัน" สีส้ม)) + อัปโหลดรูปใบใหม่ → คำขอให้ admin ยืนยันในเว็บ (ไม่เขียน `driver.licence_*` ตรง) — **เก็บคำขอในตารางใหม่ `driver_change_request`** (`tenant_id` + RLS; driver_id, ช่องที่ขอ, `stored_document` ของรูป, สถานะ PENDING/APPROVED/REJECTED + เหตุผล + ผู้ตัดสิน) **[DECISION — lead 30 พ.ย. 2569, ย้อนได้]** — docs/01 §5.5 บอกแค่ "admin ยืนยัน" ไม่ระบุที่เก็บ → DR-26 · ภาษา (DR-07) · อุปกรณ์ที่จำไว้ + เพิกถอน (DR-21) · คิวส่งข้อมูล → M17 · นโยบายความเป็นส่วนตัว → M10 แบบอ่าน · เวอร์ชันแอป · ออกจากระบบ (ตัวอักษรแดง) · `GET/PATCH /v1/driver/me`, `GET/DELETE /v1/driver/me/devices` · เว็บ: คำขอแก้ใบขับขี่ใน drawer คนขับ (อนุมัติ/ตีกลับ + เหตุผล + audit) | 04 E2 M9 · 01§5.5 me · DRV-244/245/246 · ต้นแบบ `me` · DR-07/17/21 | M | P2D-ST3-T02 | DR-17 [OPEN — PO] (ส่วนใบจ่าย) | ภาพเทียบ · test: แก้ใบขับขี่ = คำขอ ไม่เปลี่ยนข้อมูลจนอนุมัติ · **isolation ของ `driver_change_request` (tenant อื่น 404; คนขับเห็นเฉพาะคำขอของตน)** · อนุมัติ/ตีกลับลง audit · สรุปเดือนตรงกับเว็บ · เพิกถอนเครื่องตัวเอง → ออกจากระบบ | ไม่ |
| P2D-ST6-T02 | **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · ค้าง: ปุ่ม "ส่งข้อความถึงคนขับ" ใน drawer เที่ยวของเว็บ (API พร้อม) + ตอบด่วน (PO) — spec/12 §3]** **M18 `notif` ข้อความจากฝ่ายจัดรถ:** รายการตามต้นแบบ (งานใหม่ / เปลี่ยนเวลานัด / ยกเลิก / ข้อความ / ผลอนุมัติค่าใช้จ่าย / เอกสารใกล้หมด) + จุดยังไม่อ่าน + แตะไปงาน + ตอบด่วน ("รับทราบ", "กำลังไป", "โทรกลับด้วย") · server: ข้อความอัตโนมัติเมื่อแผนเปลี่ยน (DRV-230) + push (P2D-ST2-T06) · เว็บ: ปุ่ม "ส่งข้อความถึงคนขับ" ใน drawer เที่ยว + สถานะอ่านแล้ว/ยังไม่ถึงเครื่อง (ประกอบจากโครงสร้าง v4 — D-83) · ตารางข้อความ + เก็บ 180 วัน (DRV-232 [PROPOSED]) = **นอก docs → DR-26 [OPEN — PO]** — ระหว่างรอ: ค่าตั้ง `driverApp.messageRetentionDays = 180`, job ลบปิดไว้จนกว่า PO ตอบ (ไม่ลบ = ทางระมัดระวัง) | 04 E2.2 Push · DRV-230–232 · ต้นแบบ `notif` | M | P2D-ST2-T06, P2D-ST3-T03 | X-13 (push จริง — ไม่ขวาง: poll) | ภาพเทียบ · test: dispatcher เลื่อนเวลา stop → ข้อความ + push + M3 ไฮไลต์ · isolation ของตารางข้อความ | ใช่ (ส่วนตอบด่วน/ส่งจากเว็บ) — ข้อความอัตโนมัติไม่ |
| P2D-ST6-T03 | **M11 `newjob` รับ/ปฏิเสธงาน** หลังค่าตั้ง `driverApp.requireAcceptance` (ค่าเริ่ม false — DR-03): สรุปเที่ยว + เวลาที่เหลือ + "รับงาน" + "ปฏิเสธ" → เหตุผล (บังคับ) · ออฟไลน์ได้ "จะแจ้งฝ่ายจัดรถเมื่อมีสัญญาณ" · หมดเวลา → ข้อยกเว้นให้ผู้จัดรถ · ไม่เปลี่ยน state machine จนกว่า PO ตอบ DR-03 | spec §10 · DRV-120–122 · ต้นแบบ `newjob` · DR-03 | M | P2D-ST2-T06, P2D-ST3-T03 | **DR-03 [OPEN — PO]** | ภาพเทียบ · ค่าตั้ง false → ไม่มีจอนี้และไม่มีผลข้างเคียง · ค่าตั้ง true → flow รับ/ปฏิเสธ + ข้อยกเว้นหมดเวลา **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · lane mops `p2/driver-app-ops-screens`]** | **ใช่** |
| P2D-ST6-T04 | **[ส่วน server เสร็จ 5 ธ.ค. 2569 — รอ review/merge: `POST /v1/driver/positions` ลง `vehicle_position` (ไม่สร้าง `driver_location` — ตาราง/ฟิลด์ตรง docs T-18 + spec/04 §1 §4 → DR-26 ส่วนนี้ไม่ต้องเพิ่มตาราง) · migration 0228]** **[ส่วนแอปเสร็จ 5 ธ.ค. 2569 — รอ review/merge: foreground service + การแจ้งเตือน (ไม่ขอตำแหน่งตลอดเวลา) · GPS adaptive · คิว `positions` ในเครื่อง → batch ≤ 100 · spec/12 §3 แถว "แอปคนขับ: ส่งตำแหน่งระหว่างมีเที่ยว" · ค้าง: วัดแบตบนเครื่องจริง]** **[ป้าย "คนขับปิดตำแหน่ง" (server + เว็บ + แอป) เสร็จ 5 ธ.ค. 2569 — รอ review/merge: `PUT /v1/driver/location-state` · migration 0236 · spec/12 §3 แถว "แจ้งเตือนกองรถ"]** **ตำแหน่ง:** GPS adaptive (ใกล้จุดถัดไป < 2 กม. ทุก 15–30 วิ, ห่าง ทุก 2–5 นาที/ตามระยะ, จอด ≥ 3 นาที ทุก 5 นาที) **เฉพาะช่วงมีเที่ยว `IN_PROGRESS`** (DRV-242) · Android foreground service + notification ระหว่างมีงาน · ไม่ให้สิทธิ์ → แอปใช้ได้ (พิกัดเฉพาะตอนกดปุ่ม — ไม่บล็อก) · ส่ง batch ทุก 2 นาที/50 จุด · ตาราง `driver_location` (`tenant_id` + RLS, `occurred_at` + `received_at`, ลบอัตโนมัติ > 90 วัน — J; **ตารางนอก docs/01 §3.9 → DR-26**) · สถานะสิทธิ์ของเครื่องส่งทุก sync ให้ผู้จัดรถเห็น "คนขับปิดตำแหน่ง" | 04 E2.2 GPS adaptive / Background location, J, K8 · DRV-062/242/243 | M | P2D-ST3-T03 | X-17 (ฐานกฎหมาย/ระยะเก็บ — go-live) | test: ไม่มีเที่ยว IN_PROGRESS → ไม่ส่งตำแหน่ง · job ลบ > 90 วัน · isolation · วัดแบต ≤ 5%/ชม. บนเครื่องรุ่นเก่า (บันทึกใน P2D-ST8-T01) | ไม่ |
| P2D-ST6-T05 | **[เสร็จ 5 ธ.ค. 2569 — รอ review/merge]** **หน้าติดตามรถ (เว็บ)** ตามต้นแบบ v4 `track` แบบ 2 มิติ **+ 3 มิติ (PO 5 ธ.ค. 2569 — D-51 เปลี่ยน)** ใช้ตำแหน่งจากแอป (ไม่มีพิกัด = สถานะล่าสุดจาก event) — ไม่รวม GPS connector · API `GET /v1/tracking/vehicles`, `GET /v1/trips/{id}/positions` · ต่างจากต้นแบบ: spec/12 §3 แถว "หน้าติดตามรถ 2D + 3D" | 04 E หน้าติดตามรถ (P1) · D-49 · spec/04 §1 | L | T04 | **X-16** (ผู้ให้บริการแผนที่) · **DR-28 [OPEN — PO]** (ตัดได้ไหม) | ภาพเทียบ 1440 · ไม่ใช้ tile ของต้นแบบ (EXE-001) · ไม่มีพิกัด = แสดงสถานะ | **ใช่ — ต่างจากค่าแนะนำ D-49 ("มาพร้อมแอปคนขับ") → DR-28 [OPEN — PO]** |

---

## P2D-ST7 — DVIR ตรวจรถก่อนออก (P2 — "ปล่อยตามหลังใน release ถัดไปได้")

**สิ่งที่ต้องมีก่อนเริ่ม:** P2D-ST5-T01 (WO อัตโนมัติ) · P2D-ST4-T01 (รูป)

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST7-T01 | `dvir_report` + `dvir_item` ตาม docs/01 §3.9 (idempotent `client_event_id`, เลขไมล์บังคับ ≥ ล่าสุด → `vehicle_odometer_reading` source `PRETRIP`) + template checklist 10 ข้อตาม docs ต่อประเภทรถ (มีค่าเริ่มของระบบ) · ข้อวิกฤตไม่ผ่าน → WO อัตโนมัติ + เตือน dispatcher **ไม่บล็อก** (override + เหตุผล — DR-04) · `GET /v1/driver/dvir/template`, `POST /v1/driver/dvir` · หน้าเว็บ "ผลตรวจรถก่อนออก" ตาม v4 `dvr` · ค่าตั้ง `dvir_required` (docs/01) | 04 E2 M7, B2 ส่วน 9 · 01§3.9, §5.5 · DR-04 | L | P2D-ST5-T01 | — | test: ข้อวิกฤตไม่ผ่าน → WO 1 ใบ + ยังออกรถได้ผ่าน override · เลขไมล์ถอยหลัง 422 · ภาพเทียบ 1440 · isolation | **ใช่** (docs: P2) |
| P2D-ST7-T02 | **M7 `dvir`** ตามต้นแบบ (เลขไมล์เริ่มต้น, "ปกติทั้งหมด", ปกติ/ผิดปกติต่อข้อ, ผิดปกติ → รูป + หมายเหตุบังคับ, สรุปผิดปกติ N ข้อ) · การ์ดบังคับใน M2 เมื่อ tenant เปิด · ผลวิกฤต: callout แดงตามต้นแบบ แต่ "ออกเดินทาง" ผ่าน dialog เหตุผล (DR-04) · ออฟไลน์ได้ | 04 E2 M7 · DRV-130/131/133 · ต้นแบบ `dvir` | M | T01, P2D-ST4-T01 | — | ภาพเทียบ · flow test ออฟไลน์ · ตรวจเช้าแล้วเที่ยวบ่ายไม่ต้องตรวจซ้ำ **[เสร็จ 6 ธ.ค. 2569 — รอ review/merge · lane mops `p2/driver-app-ops-screens`]** | **ใช่** |


### กลุ่ม fleet เพิ่ม (PLAN §11.1 — PO 5 ธ.ค. 2569 "ทำให้จบ")

| ID | งาน | อ้างอิง | ขนาด | ขึ้นกับ | ขวาง | เกณฑ์ตรวจรับ | docs P2? |
|---|---|---|---|---|---|---|---|
| P2-FLEET-T01 | **ผู้ขาย / อู่ซ่อม:** ตาราง `vendor` (tenant + RLS · ไม่มี hard delete — ปิดใช้ + เหตุผล + audit) · `/v1/vendors` (+ summary · history · deactivate/activate) · หน้าเว็บ ข้อมูลหลัก → "ผู้ขาย / อู่ซ่อม" ตาม v4 `vend` · ใบสั่งซ่อมเลือกอู่ภายนอกจากทะเบียน (`work_order.vendor_id` + ชื่อ snapshot · ข้อมูลชื่อพิมพ์เองเดิมคงอ่านได้) · migration **0232** | spec/02 §7 · docs/01 §3.8 · docs/04 B2 ข้อ 4 · MD-180 | M | P2D-ST5-T01 | — | ชื่อซ้ำ/เลขผู้เสียภาษี+สาขาซ้ำ 409 · ผู้ขายปิดใช้/ไม่ใช่อู่ → 422 · isolation · ภาพเทียบ 1440 กับ v4 `vend` · **AP/หัก ณ ที่จ่ายค่าซ่อม = ไม่ทำ (Q-A13/FLT-Q2 OPEN)** **[เสร็จ 5 ธ.ค. 2569 — รอ review/merge]** | P1 (docs/04 B2) |
| P2-FLEET-T02 | **ปฏิทินซ่อมบำรุง (PM):** `maintenance_plan` (ต่อประเภทรถ · ทุก N กม./N วัน ที่ถึงก่อน · เตือนล่วงหน้า) + `maintenance_schedule` (PENDING/DONE/SKIPPED) ตาม docs/01 §3.8 · กำหนดครบคำนวณตอนอ่านจากเลขไมล์จริง + กม./วัน เฉลี่ย 30 วัน · `GET /v1/maintenance-schedules/due` · `/v1/maintenance-plans` · เปิดใบสั่งซ่อม origin PM (`maintenancePlanId`) → ปิดใบ = รอบใหม่จาก กม./วันที่ทำ (FLT-061) · หน้าเว็บ รถ → "ปฏิทินซ่อมบำรุง" ตาม v4 `fcal` (ฟีเจอร์แพ็กเกจ `fleet`) | docs/04 B2 ข้อ 3 + B2.2 · docs/01 §3.8 · spec/06 FLT-D | M | P2-FLEET-T01 | — | เกณฑ์ตรวจรับ FLT-D (119,200 = ครบกำหนด · ปิดที่ 121,000 → 141,000) · รอบนี้มีใบเปิดอยู่ 409 · ยกเลิก/ไม่อนุมัติ → กลับ PENDING · รถร่วม/ปลดระวางไม่มี PM · isolation · ภาพเทียบ 1440 กับ v4 `fcal` · **ค้าง:** แจ้งเตือนรายวัน FLT-064, badge "ครบ PM" บน planning board, แท็บซ่อมบำรุงในโปรไฟล์รถ **[เสร็จ 5 ธ.ค. 2569 — รอ review/merge]** | P1 (docs/04 B2) |
| P2-FLEET-T03 | **ถังน้ำมันบริษัท:** `fuel_tank` + `fuel_tank_movement` (append-only · tenant + RLS · ไม่มีการลบ — ยกเลิก/ปรับยอดตามวัด + เหตุผล + audit) · `/v1/fuel-tanks` (+ `/receipts` `/dispenses` `/dips` `/movements`) · `/v1/fuel-tank-movements/{id}` (+ `/reconcile` `/void` `/history`) · จ่ายออก → `fuel_log` source `COMPANY_TANK` ต้นทุนเฉลี่ยถัง (ไม่คีย์ซ้ำ — FLT-166) · ฟีเจอร์แพ็กเกจ `fleetx` · หน้าเว็บ รถ → "ถังน้ำมันบริษัท" ตาม v4 `tank` + badge เมนู · migration **0233** | spec/06 §10 FLT-J (FLT-180–185) · spec/10 FuelTank/TankMovement · docs/01 §3.8 `fuel_log` | M | P2D-ST5-T06 | — | moving average (8,000 × 31.42 + 6,000 × 31.94 → 31.6429) · รับเกินความจุ + 2 % = 422 · จ่ายเกินคงเหลือ 422 · รถร่วม 422 · วัด book 5,000 วัด 4,950 จ่ายช่วงนี้ 3,000 เกณฑ์ 20 ลิตร/0.5 % → ผิดปกติ · ปรับยอดตามวัด = ยอดระบบ = วัดได้ · บันทึกย้อนก่อนการวัดล่าสุด 422 · ยกเลิกจ่ายออกที่รอตรวจ → บันทึกน้ำมันแจ้งผิดปกติ / ตรวจแล้ว 409 · isolation · ภาพเทียบ 1440 กับ v4 `tank` · **ค้าง (OPEN spec/12 §3):** ช่องมิเตอร์/คนขับในฟอร์มจ่าย, webhook ส่วนต่าง, `locationId`, รายงานบัญชีของค่าใช้จ่ายน้ำมันสูญหาย **[เสร็จ 5 ธ.ค. 2569]** · follow-up หลายถัง/ตั้งค่าถัง + ค่าใช้จ่ายน้ำมันสูญหาย (FLT-183 · migration **0238**) **[เสร็จ 5 ธ.ค. 2569 — รอ review/merge]** | ไม่มีใน docs/04 (spec P2) |
| P2-FLEET-DSCORE | **คะแนนการขับขี่:** `driving_score_monthly` (snapshot ต่อคนขับต่อเดือน · tenant + RLS · PROVISIONAL → FINAL วันที่ 3 ห้ามแก้ (trigger) · ไม่มีการลบ) · job `driving-score.daily` 02:00 คำนวณจาก `vehicle_position` แอปคนขับ (กม. · ขับเร็วเกิน · ขับต่อเนื่องเกิน · ชั่วโมงขับ/วัน — เบรกแรง/จอดติดเครื่อง = null) · สูตร FLT-242 + ค่าตั้ง `drivingScore.*` · `GET /v1/driving-scores` (+ `/{id}`) สิทธิ์ใหม่ `driving-scores:read` (owner/admin/manager) · ฟีเจอร์ `fleetx` · หน้าเว็บ รถ → คะแนนการขับขี่ ตาม v4 `dscore` + แท็บคะแนนใน drawer คนขับ · migration **0235** | spec/06 §13 FLT-M (FLT-240–245) · spec/08 (ไม่ลงโทษอัตโนมัติ) · ต้นแบบ v4 `dscore` | M | P2D-ST6-T04 | — | คำนวณจากจุดจริง (ขับต่อเนื่อง 4:20 พัก 15 นาที = 1 ครั้ง) · 200 กม. มีคะแนนไม่จัดอันดับ · FINAL ไม่ทับ · fleetx/สิทธิ์ 403 · isolation · **[เสร็จ 5 ธ.ค. 2569 — รอ review/merge]** | ไม่ (spec P2) |

---

## P2D-ST8 — ความพร้อมปล่อย (Android)

**เป้าหมาย:** ผ่านเกณฑ์ E2.2/J บนเครื่องรุ่นเก่า ผ่าน usability test คนขับจริง ปล่อยบน Play Store ให้ tenant นำร่อง และวัดเกณฑ์ (ก)(ข)

| ID | งาน | อ้างอิง | ขนาด | ต้องเสร็จก่อน | ขวางโดย | เกณฑ์ตรวจรับ | ตัดได้? |
|---|---|---|---|---|---|---|---|
| P2D-ST8-T01 | วัดและแก้ประสิทธิภาพบนเครื่องรุ่นเก่า (Android 8, RAM 2 GB, ≤ 5,000 บาท): เปิดแอปถึงงานวันนี้ < 2 วิ (cache), sync 100 event < 5 วิ, GPS ≤ 5%/ชม. ระหว่างมีงาน (วัดแยก: แอปอยู่หน้าจอ / อยู่เบื้องหลังค้างโหมดใกล้จุด = แม่นยำสูงทุก 15 วิ — Android เปลี่ยนค่าที่ขอจากเบื้องหลังไม่ได้ · ปัดแอปทิ้ง/ผู้ผลิตที่ฆ่าแอป — P2D-ST6-T04), APK ≤ 40 MB, ไม่มี animation หนัก · บันทึกผลเป็นตารางใน `plan/` | 04 E2.2 รองรับเครื่องรุ่นเก่า, J Mobile, K8 | M | P2D-ST4-T03, P2D-ST6-T04 | **X-15** (เครื่อง) | ผลวัดทุกข้อผ่าน บันทึกพร้อมรุ่นเครื่อง/OS | ไม่ |
| P2D-ST8-T02 | usability test คนขับจริง ≥ 5 คน (รวมคนไม่ถนัดสมาร์ทโฟน) ตามแผน P2D-ST0-T04 → รอบแก้ (ข้อความ/ลำดับปุ่ม — ยังตามต้นแบบ; จุดที่ต้องเปลี่ยนจากต้นแบบ → ถาม PO + spec/12) | 04 E2.2 Usability test, K9 · เกณฑ์ (ก) | M | P2D-ST4-T05, P2D-ST5-T05, P2D-ST6-T01 | **X-15** | ≥ 5 คนปิด stop ใน ≤ 4 ขั้นโดยไม่ต้องสอน · รายงานผล + รายการแก้ลง `plan/` | ไม่ |
| P2D-ST8-T03 | ปล่อย Play Store: listing ภาษาไทย, privacy policy URL, Data safety, คำชี้แจง background location (วิดีโอ + เหตุผลตามนโยบาย Google), content rating, internal → closed testing → production (staged rollout) · `minAppVersion` + ทางบังคับอัปเดต (426) | 04 E2.2 · J PDPA | M | P2D-ST1-T06 (internal/closed testing — ไม่มีเงื่อนไขอื่น) · **ขั้น production: T01 + T02** | **X-14, X-17, X-09** | แอปผ่านรีวิว Google · ติดตั้งจาก store บนเครื่องรุ่นเก่าได้ · **ห้ามเลื่อนขึ้น production track ก่อน T01 (ผลวัดบนเครื่องรุ่นเก่า) และ T02 (usability ≥ 5 คน) ผ่าน** — internal/closed testing ปล่อยได้ก่อน | ไม่ |
| P2D-ST8-T04 | **[เสร็จ 7 ธ.ค. 2569 — รอ review/merge: `driver-app` + `driver-app-admin` หมวด "แอปคนขับ" · ลิงก์ "อ่านคู่มือ" ที่ ตั้งค่า → แอปคนขับ]** บทความ help center (ไทย): สำหรับคนขับ (ติดตั้ง/เข้าสู่ระบบ/ปิดงาน/ออฟไลน์/คิวส่งข้อมูล) + สำหรับผู้ดูแล (เปิด add-on, ตั้งค่าแอป, ส่งลิงก์ติดตั้ง, เพิกถอนเครื่อง, อนุมัติค่าใช้จ่าย) ตามรูปแบบ P1-ST6-T01 + `docs:build` | 04 I Help center, K14 | S | P2D-ST4-T03, P2D-ST5-T05 | — | `docs:check` ผ่าน · ลิงก์คู่มือจากหน้า "ตั้งค่า → แอปคนขับ" | ไม่ |
| P2D-ST8-T05 | นำร่อง 1 tenant ≥ 5 คนขับ ≥ 2 สัปดาห์ + Console แสดงอัตรา sync สำเร็จต่อ tenant/วัน จาก `driver_sync_stat` (applied+duplicate ÷ ทั้งหมดที่ไม่ใช่ schema ผิด — นิยามบันทึกใน PR) | 02§7 เกณฑ์ (ข) | M | T02, T03 | **X-18, X-01, X-04** | อัตรา sync ≥ 99.5% ตลอดช่วงนำร่อง · ticket จากแอปบันทึกใน PROGRESS | ไม่ |
| P2D-ST8-T06 | checklist ปล่อยจริง: X ที่ขวางปล่อยปิดครบ, ค่าตั้ง §4.1 ตรวจแล้ว, OPEN ที่ PO ตอบแล้วถูกใช้, retention job ทำงาน, แผนถอยกลับ (ปิด add-on → คนขับใช้ลิงก์ M10/เว็บแทนได้ทันที) | — | S | T01–T05 | PO | PO ลงนามใน `plan/sign-offs/` | ไม่ |

---

## 6. ลำดับ, lane ขนาน และงานที่เริ่มได้ทันที

### 6.1 เริ่มได้ทันที (ไม่ต้องรอคนนอกหรือ PO — ใช้ค่าเริ่มต้น §4.1)

- **เอกสาร:** P2D-ST0-T01, T02, T04 (T03 ต้องมี PO)
- **แอป:** P2D-ST1-T01 (ค่าเริ่มต้น D-47 — ย้อนได้)
- **API:** P2D-ST2-T01 (migration 0218)
- **หลังบ้านที่ไม่พึ่งแอป:** P2D-ST5-T01 (ใบสั่งซ่อม), P2D-ST5-T02 (อุบัติเหตุ), P2D-ST5-T04 (เงินเบิก) → T06 (น้ำมัน), P2D-ST2-T07 (add-on — หลัง ST2-T01 เพราะ login ต้องตรวจ feature; ส่วนตาราง/นับเริ่มก่อนได้)

### 6.2 lane และลำดับ (3 lane + lead review/QA ตาม `plan/10` §3)

| lane | สาย | ลำดับ |
|---|---|---|
| **A — แอป** | `apps/driver` | P2D-ST1-T01 → T02 → T03 → T04 → T05 → T06 → P2D-ST3-T01 → T02 → T03 → T04 → P2D-ST4-T01 → T02 → T03 → T04 → T05 → P2D-ST5-T03 → T05 → P2D-ST6-T01 → T02 |
| **B — API คนขับ** | `apps/api` (`/v1/driver/*`, auth, push, usage) | P2D-ST2-T01 → T02 → T03 → T04 → T06 → T07 → T05 → P2D-ST6-T04 (ส่วน server + แอป) → P2D-ST6-T03 (ถ้า PO เปิด) |
| **C — หลังบ้าน fleet/เงินเบิก** | `apps/api` + `apps/web` | P2D-ST5-T01 → T02 → T04 → T06 → P2D-ST7-T01 → T02 (ถ้าไม่ตัด) → P2D-ST6-T05 (ถ้าได้ X-16) → P2D-ST8-T04 |
| lead | เอกสาร + review/QA + ปล่อย | P2D-ST0 ทั้งหมด → review ทุก PR → P2D-ST8-T01/T02/T03/T05/T06 เมื่อคนนอกพร้อม |

- **ลำดับวิกฤต (critical path) ของการปล่อย:** P2D-ST1-T01 → P2D-ST3-T01 → P2D-ST3-T03 → P2D-ST4-T03 → P2D-ST8-T01/T02 (X-15) → P2D-ST8-T03 ขั้น production (X-14/X-17) → P2D-ST8-T05 (X-18/X-01/X-04) · ฝั่ง API ต้องทัน: P2D-ST2-T01 → T02 → T03 ก่อน lane A ถึง P2D-ST3-T03
- lane A เริ่มจอได้ก่อน API เสร็จด้วย transport ปลอมที่ type จาก OpenAPI (P2D-ST1-T05) — แต่ **merge จอที่เขียนข้อมูลได้หลัง endpoint จริง merge แล้ว** (กัน contract เพี้ยน)

### 6.3 migration และพอร์ต

- main ล่าสุด **0217** → เลขถัดไป **0218** · ห้ามสองงานแก้ migration พร้อมกันโดยไม่ประสาน: lane B เป็นเจ้าของ `driver_device`, `stop_event` (คอลัมน์ใหม่), `active_driver_usage`, `driver_sync_stat`, `driver_location`, ตารางข้อความ · lane C เป็นเจ้าของ `work_order`, `incident`, cash advance, `fuel_log`, `dvir_*` · **จองเลขใน PROGRESS ก่อนเริ่ม** (แบบเฟส 0–1) — ข้อเสนอเริ่มต้น: B = 0218 (`driver_device` + OTP), C = 0219 (`work_order`) แล้วจองต่อทีละงาน
- lane ใช้ `scripts/lane-init.sh` (ห้ามฐานพอร์ต 5900/6000) · Metro bundler ของ lane A ใช้พอร์ตของ lane (ไม่ใช่ 8081 ค่าเริ่ม) — เพิ่มใน `lane-init.sh` ใน P2D-ST1-T01

---

## 7. เกณฑ์ผ่าน → task

| เกณฑ์ / ข้อกำหนด | ต้องมีอะไรถึงวัด/ผ่านได้ | task |
|---|---|---|
| **(ก) ปิด stop ≤ 4 ขั้นใน usability test** | flow ถึงจุด → POD → ยืนยัน สั้นพอ + คนขับจริง ≥ 5 คน | P2D-ST3-T03 · P2D-ST4-T01/T03 · **วัด: P2D-ST8-T02** (+ Maestro นับขั้นใน P2D-ST4-T03) · ต้องมี X-15 |
| **(ข) event sync สำเร็จ ≥ 99.5%** | outbox ที่ไม่ซ้ำ/ไม่หาย + server idempotent + ตัวนับ | P2D-ST3-T01 · P2D-ST2-T03 (ตัวนับ) · **วัด: P2D-ST8-T05** · ต้องมี X-18 |
| เป้า "คนขับประจำของลูกค้า Growth+ ปิดงานผ่านแอป" | add-on + แอปบน store + นำร่อง | P2D-ST2-T07 · P2D-ST8-T03/T05 · DR-18 |
| Android 8+ / RAM 2 GB / APK ≤ 40 MB / < 2 วิ / 100 event < 5 วิ / GPS ≤ 5%/ชม. | วัดบนเครื่องจริง | P2D-ST1-T06 (ขนาด) · P2D-ST2-T03 (server) · **P2D-ST8-T01** |
| Offline-first ทุก action (M3–M8) | outbox + flow test ออฟไลน์ทุกจอที่เขียนข้อมูล | P2D-ST3-T01 + DoD §1.1 ของทุกงานแอป |
| ไม่มี backend แยก (scope `driver`, `/v1` ชุดเดียว) | guard + test field-level + service เดิม | P2D-ST2-T02/T03 + DoD §1.1 |

---

## 8. สรุปขนาด

สูตร: S = 1, M = 2.5, L = 5 วันทำงานของ 1 lane — ยังไม่รวมเวลารอคนนอก (§4.2) และรอบแก้จาก usability test

| Stage | งาน | S | M | L | วันทำงาน | ตัดได้ (งาน) | ตัดได้ (วัน) |
|---|---|---|---|---|---|---|---|
| P2D-ST0 | 4 | 4 | 0 | 0 | 4 | 0 | 0 |
| P2D-ST1 | 6 | 2 | 4 | 0 | 12 | 0 | 0 |
| P2D-ST2 | 7 | 0 | 5 | 2 | 22.5 | 0 | 0 |
| P2D-ST3 | 4 | 1 | 1 | 2 | 13.5 | 0 | 0 |
| P2D-ST4 | 5 | 0 | 4 | 1 | 15 | 0.5 (M14 ใน T05) | ≈ 1 |
| P2D-ST5 | 6 | 0 | 5 | 1 | 17.5 | 0 | 0 |
| P2D-ST6 | 5 | 0 | 4 | 1 | 15 | 2 (T03, T05) + ส่วนของ T02 | 7.5 + ≈ 1 |
| P2D-ST7 | 2 | 0 | 1 | 1 | 7.5 | 2 (ทั้ง stage) | 7.5 |
| P2D-ST8 | 6 | 2 | 4 | 0 | 12 | 0 | 0 |
| **รวม** | **45** | **9** | **28** | **8** | **119** | **≈ 4.5** | **≈ 17** |

**ระยะเวลา = ตามลำดับวิกฤตของ lane A (แอป) ≈ 50.5 วันทำงาน ≈ 10 สัปดาห์** (P2D-ST1 12 + ST3 13.5 + ST4 15 + ST5-T03/T05 5 + ST6-T01/T02 5) — งานรวม 119 วัน ÷ 3 lane ≈ 40 วันเป็นแค่ขอบล่างถ้าแบ่งงานได้สมดุล ซึ่ง lane A ทำไม่ได้เพราะจอเรียงต่อกัน · ถ้าต้องเร็วขึ้น: ให้ lane B รับ P2D-ST5-T03/T05 และ P2D-ST6-T01/T02 หลังจบงาน API → lane A ≈ 40.5 วัน ≈ 8 สัปดาห์ · ตัด P2D-ST6-T03/T05 + P2D-ST7 ไม่ย่นลำดับวิกฤต (อยู่ lane B/C) · อยู่ในกรอบ "เดือน 8–12" ของ docs/02 §7 แต่**เวลาปฏิทินถูกกำหนดโดย X-15 (usability/เครื่อง), X-14 (Play), X-17 (ทนาย), X-04 (SMS) และ X-01 (production)** มากกว่าวันพัฒนา

---

## 9. ภาคผนวก — ผู้สมัครเพิ่ม (ไม่ดึงเข้า backlog นี้)

- **Fleet เต็มรูป (docs/04 B2 P1):** รายการงาน/อะไหล่/ค่าแรง/วงเงินอนุมัติของใบสั่งซ่อม, PM + ปฏิทินซ่อม, เคลมประกันเต็มรูป, import บัตรฟลีท CSV, กม./ลิตร + แจ้งผิดปกติ, ประวัติและต้นทุนต่อคัน (ต่อยอดจาก P2D-ST5-T01/T02/T04)
- **F7 ค่าเที่ยวคนขับ `EMPLOYEE_PER_TRIP`** + ใบจ่ายใน M9 + หักเงินเบิกจากค่าเที่ยว (DR-17) · Cashbox dashboard · Cash/COD reconciliation report (docs/04 H)
- COD (DR-08) · แก้เวลา M14 ในแอป + สูตรค่ารอแบบ spec (DR-15) · AI อ่านใบเสร็จ/ตรวจ POD + custom fields ในแอป (D-48) · คะแนนการขับขี่ (spec P2) · `POST_TRIP` DVIR
- iOS + APNs · ภาษาเมียนมา/กัมพูชา · GPS connector (เฟส 3)
- EAS Build/Update (OTA) — ถ้า PO อนุมัติผู้ให้บริการเพิ่ม (§4.1)

---

## 10. ความเสี่ยงของ backlog นี้

1. **D-47 ยังเป็นค่าเริ่มต้นของ lead** — ถ้า PO เลือก Flutter หลังเริ่ม P2D-ST1 งานแอปทั้งหมดเริ่มใหม่ (งาน server ไม่กระทบ) → ขอคำยืนยันก่อนจบ P2D-ST1
2. **ไม่มีประสบการณ์ mobile ในโปรเจกต์นี้** — ขนาดงานใช้สูตรเว็บ; ส่วนเสี่ยง: ลายน้ำ + EXIF + บีบอัดบนเครื่องรุ่นเก่า, background location ตามนโยบาย Google, SQLCipher, Expo กับ pnpm workspace · ทบทวนขนาดหลัง P2D-ST1
3. **SMS (X-04) ยังไม่มีผู้ให้บริการตั้งแต่เฟส 0** — แอปคนขับไม่มีทางแทน (ไม่มีอีเมล) ต่างจากการสมัครเฟส 1
4. **usability test (X-15) และนโยบาย Play (background location, Data safety — X-14/X-17)** เป็นเวลาปฏิทินของคนนอก และผล usability อาจขัดกับต้นแบบ → ต้องถาม PO ก่อนเปลี่ยนหน้าตา (กติกาทำตามต้นแบบ)
5. **ขอบเขตหลังบ้านที่ซ่อนอยู่ (DR-23)** — ใบสั่งซ่อม/อุบัติเหตุ/เงินเบิก/น้ำมันยังไม่มีในเว็บ ทำแบบ "เฉพาะที่แอปต้องใช้" ได้ แต่ลูกค้าจะขอโมดูลเต็มทันทีที่เห็นเมนู
6. **OPEN ของ PO (DR-03/08/15/17/18)** ไม่ขวางการสร้าง แต่ถ้าตอบต่างจากค่าเริ่มต้น (เช่น ต้อง COD หรือขั้นรับงาน) จะเพิ่มงานและอาจต้องแก้ docs ก่อน
7. **production (X-01) ยังไม่มี** — แอปต้องชี้ API ที่เข้าถึงได้จากอินเทอร์เน็ตตอนนำร่อง; ไม่มี production = นำร่องไม่ได้
8. **ข้อมูลส่วนบุคคลคนขับ (ตำแหน่ง, รูป, เครื่อง)** — ฐานกฎหมาย/ระยะเก็บยังรอทนาย (X-17, Q-C7); ทำแบบเก็บเท่าที่จำเป็น + ลบอัตโนมัติไว้ก่อน
