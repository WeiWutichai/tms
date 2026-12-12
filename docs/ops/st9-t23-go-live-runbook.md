# ST9-T23 — Checklist ขึ้นใช้งานจริง + Runbook (ร่าง)

> ร่าง 24 พ.ย. 2569 (lane me, `docs/uat-runbook-drafts`) · เอกสารทีม (แบบเดียวกับ `docs/perf/`, `docs/security/`) ไม่ใช่ docs v2 ของเจ้าของสินค้า
> ที่มา: `plan/01` ST9-T18/T19/T21/T22/T23 · `plan/09` §2–§5 · `plan/03` §6 · `plan/templates/release-checklist.md` · `plan/legal/` (ST9-T16) · `docs/security/st9-t13-review.md`, `st9-t15-retention.md` · `infra/monitoring/` (ST9-T19) · CLAUDE.md
> ป้าย: **FACT** = มีในโค้ด/เอกสารแล้ว · **[DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]** · **[DECISION — lead 25 พ.ย. 2569, ย้อนได้]** · **[รอ cloud decision]** = เฉพาะส่วนที่ขึ้นกับผู้ให้บริการ (บัญชี/region, VM, registry, object storage off-site, secret manager, DNS, อีเมล/SMS) — เติมเมื่อตัดสินแล้ว
> 12 ธ.ค. 2569 (lane `fix/review-infra` — review รอบโค้ด 06 infra/platform): backup ส่งออกนอกเครื่องแบบเข้ารหัส (บังคับใน production) · เลิก snapshot ไฟล์เต็มชุด (mirror + manifest) · base รายวัน · dead-man's switch + กฎ alert ของ backup/WAL/TLS + ช่องทาง alert ที่สอง · `TRUSTED_PROXIES` · migration: lock_timeout + lint + ขั้นตอนเมื่อล้ม (§2.2) · pool ฐานข้อมูลตั้งชัด — **ตัวเลข RPO/RTO ใน §4.4 เป็นของรูปแบบใหม่ ต้องซ้อมกู้คืนซ้ำ (G-5) ก่อนถือเป็นผลวัด**
> 25 พ.ย. 2569 (lane ops, `ops/st0-t03-st9-t18-selfhost`): ST0-T03/ST9-T18 ทำแบบ cloud-agnostic แล้ว — container + compose + deploy/rollback + backup/restore + ซ้อมกู้คืนในเครื่อง (`plan/sign-offs/st9-t18-restore-drill.md`) · ใช้ได้กับ cloud ใดก็ได้ที่ให้ VM Linux + Docker

## 1. Checklist ขึ้นใช้งานจริง (ประตูสุดท้าย — `plan/01` ST9-T23: ติ๊กครบ + เจ้าของเซ็นก่อนเปิด production ให้ pilot)

| # | รายการ | หลักฐาน / ที่มา | เจ้าของ | ✔ |
|---|---|---|---|---|
| G-1 | เกณฑ์ go-live `plan/03` §6 ครบ: ไม่มี defect "ขวางงาน" ค้าง · "ลำบาก" มีทางเลี่ยงเขียนไว้ · tenant isolation เขียว 100% | ผล `pnpm ci:local` / GitHub CI รอบ release | Tech lead | ☐ |
| G-2 | ชุดตรวจ ST5-T25 เซ็นแล้ว + ข้อ ⏸ [ถามนักบัญชี] ปิดกับนักบัญชีของ tenant นำร่อง | `plan/sign-offs/st5-t25-ar-ap-checklist.md` | PO + นักบัญชี | ☐ |
| G-3 | UAT (ข) Standalone เซ็นแล้ว (รอบ 1 กับ tenant นำร่อง) | `plan/sign-offs/st9-t22-uat-standalone.md` | PO + นักบัญชี | ☐ |
| G-4 | UAT (ก) KRS 2 งวดผ่าน (เฉพาะ tenant KRS) | `plan/sign-offs/st9-t21-uat-krs.md` | ผู้ใช้ KRS + PO | ☐ |
| G-5 | ซ้อมกู้คืนจาก backup สำเร็จ 1 ครั้ง (จับเวลา RPO ≤ 1 ชม. / RTO ≤ 4 ชม.) **โดยดึง backup จากนอกเครื่อง** (`offsite-pull.sh` → `restore-env.sh`) | §4.4 · ST9-T18 · ซ้อมในเครื่อง 25 พ.ย. (`plan/sign-offs/st9-t18-restore-drill.md`) เป็นของรูปแบบเดิม (base 6 ชม. + snapshot ไฟล์) — **รูปแบบใหม่ (12 ธ.ค.: base รายวัน + mirror + off-site เข้ารหัส) ยังไม่ได้ซ้อม** ต้องซ้อมบนเครื่อง production จริงและบันทึกผลใหม่ | DevOps | ☐ [รอ bucket นอกเครื่อง] |
| G-6 | Monitoring + alert ทำงานบน production: จำลองคิวค้าง → ทีมได้ alert ใน 5 นาที | §4.5 · ST9-T19 | DevOps | ☐ |
| G-15 | **การเฝ้าจากนอกเครื่องครบ 3 อย่าง** (review 12 ธ.ค. H1/H3): (1) backup นอกเครื่องส่งสำเร็จ — `dc exec backup sh -c 'CHECK_OFFSITE=1 sh /scripts/check-backup.sh'` ผ่าน (2) dead-man's switch ของ backup (`BACKUP_HEARTBEAT_URL`) ได้ ping และ**ทดสอบแล้วว่าเงียบ 45 นาทีแล้วทีมได้แจ้ง** (3) uptime check ภายนอกยิง `https://<โดเมน>/v1/readyz` ทุก 1 นาที แจ้งช่องทางที่ไม่ใช่ SMTP ของระบบ และทดสอบแล้ว (หยุด `proxy` 3 นาที → ได้แจ้ง) | §4.5 · `check-env.sh production` บังคับข้อ 1–2 (ข้อ 3 ตั้งที่บริการภายนอก ตรวจด้วยมือ) | DevOps | ☐ [รอบัญชีบริการภายนอก] |
| G-7 | Runbook 4 เรื่องของ `plan/09` §3: ระบบล่ม (§4.6) · connector ล้ม (§4.7) · เลขเอกสารผิด (§4.8) · ขอลบข้อมูล (§4.10) | ไฟล์นี้ | Tech lead | ☐ |
| G-8 | เลขเริ่มต้นทุกชุดเอกสารตั้งถูก (ทดสอบออก 1 ใบใน tenant ทดสอบที่คัดลอกค่า) | §3 ขั้น O-5 | PO + นักบัญชี | ☐ |
| G-9 | ผู้ใช้ทุกคนเข้าได้ · 2FA ครบทุก role ที่บังคับ (D-78) | ตั้งค่า → ผู้ใช้และสิทธิ์ คอลัมน์ "ยืนยันตัวตน 2 ชั้น" | admin ของ tenant | ☐ |
| G-10 | เอกสารสัญญา/PDPA: เงื่อนไขนำร่อง, privacy notice, DPA (`plan/legal/01-03`) ผ่านทนาย | #7, #59 | PO | ☐ |
| G-11 | ตาราง system-of-record ที่ตกลง + `syncFromDate` (tenant ที่มี connector) | §5 | PO + ลูกค้า | ☐ |
| G-12 | อบรมผู้ใช้ตามบทบาท (สคริปต์ UAT ใช้เป็นคู่มือ) + ช่องทาง support (ตอบใน 4 ชม.ทำการ — `plan/09` §2 ขั้น 6) | รายชื่อผู้เข้าอบรม | PO | ☐ |
| G-13 | แผนถอย (`plan/09` §5) แจ้งลูกค้าแล้ว: 2 สัปดาห์แรกคู่ขนานส่วนเอกสาร; export Excel ได้ตลอด | §4.9 | PO | ☐ |
| G-14 | ค่า env production ไม่มีค่าเดโม: `NODE_ENV=production`, ไม่รัน seed, `ERP_DEMO_ADAPTERS` ไม่ตั้ง, `DRIVER_OTP_LOG` ไม่ตั้ง (log รหัส OTP คนขับ — staging เท่านั้น, API ไม่ยอมเริ่มถ้าตั้งใน production), `EMAIL_TRANSPORT` จริง, `TRIP_COSTING_ENABLED` ไม่ปิด, ไม่ใช้กุญแจตัวอย่าง | `scripts/deploy/check-env.sh production` ผ่าน (deploy.sh เรียกให้ทุกครั้ง) · แม่แบบ `infra/deploy/env/*.example` | DevOps | ☐ (ค่า SMTP รอเลือกผู้ให้บริการอีเมล D-32) |

ลงนามเจ้าของ: PO ______ · Tech lead ______ · วันที่ ______

## 2. Deploy / Rollback / Migration

**FACT** ขั้นตอน release = `plan/templates/release-checklist.md` (คัดลอกต่อ release) · CI ต้องเขียวก่อน push (`pnpm ci:local`; GitHub CI รันด้วยมือ)

| ขั้น | ทำ | หมายเหตุ |
|---|---|---|
| D-0 | **บังคับ** สแกน CVE ของ image ที่จะ deploy: `SCAN_IMAGES=1 bash scripts/scan-images.sh` (หรือ GitHub CI job `scan-images`) ต้องเขียว — CRITICAL ที่มีรุ่นแก้ = ห้าม deploy | P1-ST6-T07 · ci:local สแกนอัตโนมัติเฉพาะเมื่อ infra/deploy / Dockerfile / pnpm-lock.yaml / .nvmrc เปลี่ยน — release ต้องสั่ง `SCAN_IMAGES=1` เสมอ · ข้อยกเว้นใน `infra/deploy/trivyignore` ต้องมีเหตุผล + วันทบทวน |
| D-1 | backup production ก่อน deploy ทุกครั้ง + ยืนยันว่าเสร็จ | `scripts/deploy.sh` ทำ base backup (`scripts/backup/base-backup.sh`) ก่อน migrate ให้เอง — ล้ม = หยุด deploy · **rollback ไม่ทำ base backup** (ไม่มี migration; WAL archive ครอบอยู่) — บังคับได้ด้วย `--with-backup` · `deploy.sh` กัน deploy ซ้อนของ profile เดียวกันด้วย `infra/deploy/state/<profile>.lock` |
| D-2 | migration: service `migrate` (image `tms/migrate:<tag>`) = `prisma migrate deploy` + `bootstrap-tenants` (เท่ากับ `db:migrate:prod`) — `deploy.sh` รันให้ | **ห้าม** `prisma migrate reset` / `migrate dev` / `db:reset` บนฐานที่มีข้อมูล (CLAUDE.md) · migration ต้อง expand-only และไม่ถือ lock ยาว — **`pnpm lint` ตรวจ migration ใหม่ให้** (`scripts/lint-migrations.mjs`; ยกเว้นต้องเขียน `-- migration-lint-allow: <กฎ> — <เหตุผล>` ในไฟล์) · รันด้วย `lock_timeout=5s` / `statement_timeout=15min` (`MIGRATE_LOCK_TIMEOUT` / `MIGRATE_STATEMENT_TIMEOUT`): รอ lock ไม่ได้ = ล้ม ไม่ทำให้ผู้ใช้ค้าง → **§2.2** · ทุกตารางใหม่มี `tms_enable_tenant_rls` |
| D-3 | deploy image API + worker + web (tag เดียวกัน) + proxy · ตรวจ `/v1/readyz` = 200 | `scripts/deploy.sh <profile> <tag>` · worker ต้องขึ้นด้วย (PDF/outbox/แจ้งเตือน/reconcile) |
| D-4 | smoke: `GET /v1/health` · login · กระดานวางแผน · สร้าง SO ใน tenant demo · ออก PDF 1 ใบ · webhook test | release checklist |
| D-5 | ดู error rate / latency 15 นาที | Prometheus / alert §4.5 |
| R-1 | **Rollback = ถอย image** ไปเวอร์ชันก่อน: `scripts/deploy.sh <profile> --rollback [tag]` (ไม่ใส่ tag = tag ก่อนหน้าจาก `infra/deploy/state/<profile>.history`; ไม่รัน migration) (migration expand-only ทำให้โค้ดเก่ายังใช้ schema ใหม่ได้) — **ไม่ย้อน migration ด้วยการลบ** | ถ้า migration เสีย/ล้ม: **§2.2** (ปลดแถวค้างด้วย `migrate resolve` แล้ว forward-fix) · กู้ backup เฉพาะเมื่อข้อมูลเสียหาย (§4.4) และต้องตัดสินโดย Tech lead + PO |
| R-2 | บันทึก incident note: เวลา เหตุ ผลกระทบ | `PROGRESS.md` §Defect / Incident |

### 2.2 migration ล้มตอน deploy (review 12 ธ.ค. 2569 M2)

**สิ่งที่เกิด (FACT):** `deploy.sh` หยุดที่ขั้น D-2 **ก่อนสลับ image** → API/worker รุ่นเดิมยังให้บริการ · ไฟล์ migration ที่ล้ม rollback ทั้งไฟล์ (ทุกไฟล์รันใน transaction เดียว — ไม่มี `CONCURRENTLY`) · Prisma ทิ้งแถวค้างใน `_prisma_migrations` (`finished_at` ว่าง) → `migrate deploy` ครั้งถัดไป**ปฏิเสธ (P3009)** จนกว่าจะปลด · `/v1/readyz` ของรุ่นที่รันอยู่ตอบ **200 `degraded` + `migrations: "failed"`** (รุ่นที่รันอยู่ใช้ schema เดิมได้ — ไม่ใช่ระบบล่ม; เดิมตอบ 503)

| ขั้น | ทำ |
|---|---|
| 1 | อ่านสาเหตุจาก output ของ `deploy.sh` · ดูสถานะ: `dc --profile migrate run --rm migrate node node_modules/prisma/build/index.js migrate status` (alias `dc` + `TMS_TAG=<tag ที่กำลัง deploy>` ตาม §2.1) |
| 2 | **สาเหตุ = รอ lock ไม่ได้** (`canceling statement due to lock timeout`) — มี transaction ยาว/งาน worker ถือตารางอยู่: ไม่ต้องแก้โค้ด → ขั้น 4 แล้ว deploy ใหม่ในช่วงที่งานเบา (ดูตัวถือ lock: `dc exec postgres psql -U tms -d tms -c "select pid, state, now()-xact_start as age, left(query,80) from pg_stat_activity where xact_start is not null order by 3 desc limit 10"`) · statement ที่ตั้งใจให้นาน (สร้าง index ตารางใหญ่): เพิ่ม `MIGRATE_STATEMENT_TIMEOUT` ใน `<profile>.db.env` ชั่วคราว |
| 3 | **สาเหตุ = SQL ผิด/ข้อมูลไม่เข้าเงื่อนไข**: ห้ามแก้ไฟล์ migration ที่ล้มบนฐานอื่นสำเร็จไปแล้ว (checksum) — ถ้ายังไม่เคยสำเร็จที่ไหนเลย (ล้มที่ staging ครั้งแรก) แก้ไฟล์ได้แล้ว build tag ใหม่; ถ้าสำเร็จที่อื่นแล้ว เขียน migration ใหม่แก้ (forward-fix) |
| 4 | ปลดแถวค้าง (migration rollback ไปแล้วทั้งไฟล์ จึงบอก Prisma ว่า "ย้อนแล้ว"): `dc --profile migrate run --rm migrate node node_modules/prisma/build/index.js migrate resolve --rolled-back <ชื่อโฟลเดอร์ migration เช่น 0250_xxx>` · **ห้ามใช้ `--applied`** เว้นแต่ตรวจด้วยตาแล้วว่า schema ของ migration นั้นอยู่ในฐานครบจริง |
| 5 | `scripts/deploy.sh <profile> <tag>` ใหม่ (ทำ base backup อีกชุดก่อน — ข้ามได้ด้วย `--skip-backup` ถ้าชุดของรอบที่ล้มเพิ่งเสร็จ) → `/v1/readyz` กลับเป็น `migrations: "ok"` |
| 6 | incident note (R-2): migration ไหน สาเหตุ เวลา ผลกระทบ (ปกติ = ไม่มี downtime) |

ระหว่างขั้น 1–4 ระบบใช้งานได้ตามปกติด้วยรุ่นเดิม — ไม่ต้อง rollback image และ**ห้ามลบแถวใน `_prisma_migrations` ด้วยมือ**

**เพดานเวลาของ migration (ตั้งใน `<profile>.db.env` หรือสั่งหน้า `deploy.sh` เฉพาะรอบ — ค่าใน shell ชนะค่าในไฟล์):** `MIGRATE_LOCK_TIMEOUT` (ค่าเริ่ม `5s`) = รอ lock ได้นานสุด · `MIGRATE_STATEMENT_TIMEOUT` (ค่าเริ่ม `15min`) = statement เดียวรันได้นานสุด · รูปแบบเวลาของ PostgreSQL ไม่มีเว้นวรรค (`30s`, `2h`) · `0` = ไม่จำกัด · ตัวอย่าง: `MIGRATE_LOCK_TIMEOUT=0 MIGRATE_STATEMENT_TIMEOUT=0 scripts/deploy.sh production <tag>` — ใช้เฉพาะ release ที่จำเป็น แล้วกลับค่าเริ่ม (ไม่มี lock_timeout = ALTER ที่ไปต่อคิว lock ทำให้ผู้ใช้ค้างได้)

**migration ที่มี `CREATE INDEX CONCURRENTLY`** (ทางที่ไม่ล็อกการเขียนของตารางที่มีข้อมูล — migration lint บังคับเงื่อนไข):
- ต้องเป็น**คำสั่งเดียวของไฟล์** (Prisma ส่งทั้งไฟล์เป็นก้อนเดียว = transaction → PostgreSQL ปฏิเสธ; ใส่ `SET lock_timeout` ในไฟล์เดียวกันไม่ได้ด้วยเหตุเดียวกัน — ทดสอบแล้วกับ prisma 6.19) → กฎ `concurrent-index-not-alone` (ยกเว้นไม่ได้)
- การสร้างแบบ concurrent ต้อง**รอทุก transaction ที่เปิดอยู่จบ** — ภายใต้ `lock_timeout=5s` ของ migrate มันล้มได้ง่าย และ**ทิ้ง index สถานะ INVALID ไว้** → release นั้นต้อง deploy ด้วย `MIGRATE_LOCK_TIMEOUT=0 MIGRATE_STATEMENT_TIMEOUT=0` และผู้เขียนต้องใส่ `-- migration-lint-allow: concurrent-index — <เหตุผล>` ในไฟล์ + จดใน release checklist (กฎ `concurrent-index`)
- **ถ้าล้มกลางทาง (index INVALID):** (1) หา index ค้าง: `dc exec postgres psql -U tms -d tms -c "select c.relname from pg_index i join pg_class c on c.oid = i.indexrelid where not i.indisvalid"` (2) ลบทิ้ง: `dc exec postgres psql -U tms -d tms -c 'DROP INDEX CONCURRENTLY IF EXISTS "<ชื่อ index>"'` — index INVALID ไม่ถูกใช้ค้นแต่ถูกอัปเดตทุกการเขียน และชื่อซ้ำทำให้รัน migration ใหม่ไม่ได้ (3) ปลดแถวค้างตามขั้น 4 ด้านบน (`migrate resolve --rolled-back <ชื่อ>`) (4) deploy ใหม่ด้วยเพดานเวลา 0 ในช่วงงานเบา

### 2.3 อัปเกรดครั้งเดียว: environment ที่ติดตั้งก่อน 12 ธ.ค. 2569 (staging บน VPS) ขึ้นรุ่นที่มีงาน `fix/review-infra`

ทำ**ก่อน** `deploy.sh` รอบแรกของรุ่นนี้ (รวม `--rollback` ที่สั่งจาก checkout รุ่นนี้ — `deploy.sh` ใช้ `check-env.sh`, compose และ `Caddyfile.edge` ของ **checkout ปัจจุบัน** เสมอ ไม่ใช่ของ tag ที่ถอยไป; image รุ่นเก่าไม่สนตัวแปรใหม่ จึงตั้งล่วงหน้าได้โดยไม่มีผล):

| # | ทำ | ทำไม / ถ้าไม่ทำ |
|---|---|---|
| U-1 | environment ที่อยู่หลัง proxy อีกชั้น (`TRUST_PROXY=2` ใน `<profile>.env`): เพิ่ม `TRUSTED_PROXIES=private_ranges` (หรือ IP/CIDR ของ proxy ชั้นนอก) ใน `<profile>.db.env` | `check-env.sh` ไม่ผ่าน (ทั้ง deploy และ rollback) — ตั้งใจ: ไม่ตั้ง = API เห็นผู้ใช้ทุกคนเป็น IP เดียว |
| U-2 | **ทิ้งการแก้ `infra/deploy/caddy/Caddyfile.edge` ที่ทำไว้บนเครื่อง** (`git checkout -- infra/deploy/caddy/Caddyfile.edge` / ทิ้ง stash ที่เก็บการแก้นั้น) และเลิกขั้น "stash แล้วใส่กลับ" ในสคริปต์ deploy ของทีม | ไฟล์ใน repo มี `trusted_proxies` จาก `TRUSTED_PROXIES` แล้ว — ใส่การแก้เดิมกลับจะชนกัน (conflict) หรือมี `servers {}` ซ้ำ → Caddy ไม่ขึ้น |
| U-3 | ตรวจ Caddyfile ก่อนขึ้น: `docker run --rm -e TMS_DOMAIN=:80 -e ACME_EMAIL=a@b.c -e TRUSTED_PROXIES=private_ranges -v "$PWD/infra/deploy/caddy/Caddyfile.edge:/etc/caddy/Caddyfile:ro" caddy:2.11-alpine caddy validate --config /etc/caddy/Caddyfile` | ไฟล์นี้ยังไม่เคยผ่าน `caddy validate` ตอนพัฒนา |
| U-4 | build/ส่ง image **4 ตัว** ของ tag: `api`, `migrate`, `web`, **`backup`** (`scripts/deploy/build-images.sh` ทำครบ; ถ้าขน image ด้วย `docker save/load` ต้องรวม `tms/backup:<tag>`) | `deploy.sh` หยุดถ้าไม่มี `tms/backup:<tag>` (rollback ไป tag เก่าที่ไม่มี image นี้ = ใช้ตัวที่รันอยู่ต่อ) |
| U-5 | รู้ไว้: `dc up` รอบแรก**สร้าง container `postgres` ใหม่** (entrypoint/command เปลี่ยน: `max_connections`, `shared_buffers`, โฟลเดอร์สถานะ) = ฐาน restart สั้น ๆ ขณะ API รุ่นเดิมยังรัน (คำขอช่วงนั้นได้ 5xx ไม่กี่วินาที; ข้อมูลอยู่ใน volume ไม่หาย) · `backup`, `api`, `worker`, `proxy` ถูกสร้างใหม่ด้วย · มี volume ใหม่ `backup-status` | เลือกช่วงที่ไม่มีคนใช้ |
| U-6 | รู้ไว้: `BACKUP_INTERVAL_HOURS` ค่าเริ่มเปลี่ยน **6 → 24** — ถ้า `<profile>.db.env` เขียน `BACKUP_INTERVAL_HOURS=6` ไว้ (ค่าจากแม่แบบเดิม) ให้แก้เป็น 24 หรือลบบรรทัด; คง 6 ไว้ต้องปรับเกณฑ์ alert `backup_base_age` ด้วย `MONITOR_RULES` | คงค่า 6 = base เต็ม 4 ชุด/วันต่อไป (ปัญหาเดิมของ H2 ส่วน base) |
| U-7 | หลังขึ้นแล้ว: รอ 1 รอบ (15 นาที) → `dc logs --since 20m backup` ต้องเห็น `files-sync` สร้าง manifest และ (ถ้ายังไม่ตั้ง off-site) คำเตือน off-site · snapshot ไฟล์รุ่นเก่า (`/backup/files/files-*.tar.gz`) ถูกลบในรอบ prune ถัดไป | — |
| U-8 | (ไม่บังคับ) ล้างสำเนาที่ค้างจากรุ่นเก่า: `TMS_TAG=<tag> scripts/backup/mirror-prune-purged.sh <profile>` (แสดงก่อน) แล้วใส่ `--delete` | §4.4 |
| U-9 | `chmod 600 infra/deploy/<profile>.env infra/deploy/<profile>.db.env` | `check-env.sh` บังคับ |

### 2.1 Environment และการติดตั้ง (ST0-T03 — cloud-agnostic)

**สิ่งที่ต้องมีบนเครื่องปลายทาง:** VM Linux (x86_64 หรือ arm64) ≥ 4 vCPU / 8 GB / ดิสก์ SSD ≥ 100 GB + Docker Engine + compose v2.17+ [DECISION — lead 25 พ.ย. 2569, ย้อนได้] (ขนาดจากผลวัด ST9-T17 + backup 30 วัน — หลัง 12 ธ.ค. 2569 พื้นที่ backup ในเครื่อง ≈ base รายวัน 30 ชุด + WAL 30 วัน + สำเนาไฟล์ **1 ชุด**; เดิม ≈ base 120 ชุด + สำเนาไฟล์ ~121 ชุด) · ผู้ให้บริการ/region ไทย [รอ cloud decision]

| ชิ้น | ไฟล์ | หมายเหตุ |
|---|---|---|
| image API + worker | `infra/deploy/api.Dockerfile` target `runtime` → `tms/api:<tag>` | worker = image เดียวกัน คำสั่ง `node dist/worker.js` · มี Chromium headless สำหรับ PDF · รันเป็นผู้ใช้ `node` |
| image migrate | target `migrate` → `tms/migrate:<tag>` | `prisma migrate deploy` + `bootstrap-tenants` เท่านั้น — ไม่มี seed / migrate dev / reset |
| image web | `infra/deploy/web.Dockerfile` → `tms/web:<tag>` | SPA เสิร์ฟด้วย Caddy + security header ของ ST9-T13 M-01 (CSP, X-Frame-Options, nosniff, Referrer-Policy) |
| image backup | `infra/deploy/backup.Dockerfile` → `tms/backup:<tag>` | postgres 16 (pg_basebackup) + rclone (ส่งออกนอกเครื่องแบบเข้ารหัส) + curl (ping dead-man's switch) · รันเป็น uid 70 · สคริปต์ mount จาก `scripts/backup/` ตอนรัน · rollback ไป tag ที่ยังไม่มี image นี้: `deploy.sh` ใช้ตัวที่รันอยู่ต่อ |
| ชุดบริการ | `infra/deploy/docker-compose.prod.yml` | postgres 16 (WAL archive) · backup · migrate · api · worker · web · proxy (Caddy: TLS อัตโนมัติ, `/v1/*` → api, อื่น ๆ → web, ปิด `/v1/metrics` จากภายนอก, log ตัด token — M-03) |
| ค่า env | `infra/deploy/env/db.env.example`, `app.env.example` → `infra/deploy/<profile>.db.env`, `<profile>.env` (ไม่ commit, สิทธิ์ 600) | `scripts/deploy/gen-secrets.sh <profile>` สุ่มกุญแจทั้งหมด + กุญแจ OAuth ในเครื่อง · `scripts/deploy/check-env.sh <profile>` ตรวจ G-14 |
| build | `scripts/deploy/build-images.sh [tag] [--push]` | tag = git sha · `-dirty` ห้ามใช้กับ production · push ต้องมี registry [รอ cloud decision] |
| deploy / rollback | `scripts/deploy.sh <profile> <tag>` · `scripts/deploy.sh <profile> --rollback [tag]` | D-1 → D-2 → D-3 + readyz · ประวัติ `infra/deploy/state/<profile>.history` (deploy/rollback/failed-*) · rollback ไม่ใส่ tag = อ่าน tag ที่ api รันอยู่จริง แล้วถอยไป tag ที่ deploy สำเร็จก่อนหน้า (deploy ล้มไม่นับ) |

**staging กับ production** = profile ของไฟล์ env ชุดเดียวกัน (compose project `tms-staging` / `tms-production`) [DECISION — lead 25 พ.ย. 2569, ย้อนได้]:
staging: `NODE_ENV=staging`, ตั้ง `ERP_DEMO_ADAPTERS=1` ได้, กุญแจ/ฐานแยกจาก production ทั้งหมด (ห้ามคัดลอก secret ข้าม) · production: `NODE_ENV=production`, ห้าม demo adapter · แนะนำคนละ VM (ถ้าเครื่องเดียวกันต้องเปลี่ยน `HTTP_PORT/HTTPS_PORT`)

**ติดตั้งครั้งแรก (ต่อ profile):**
0. **ตัดสิน locale ของฐานก่อนสร้าง (เปลี่ยนทีหลังต้อง dump/restore — review L5)** [OPEN — PO/Tech lead]: ค่าเริ่ม = collation ของ musl (เรียงตาม code point → รายชื่อไทยที่ขึ้นต้นด้วยสระหน้า เ แ โ ใ ไ เรียงไม่ตรงพจนานุกรม) · ทางเลือก `POSTGRES_INITDB_ARGS=--data-checksums --locale-provider=icu --icu-locale=th-TH` ใน `<profile>.db.env` (เรียงแบบพจนานุกรมไทย แต่ต้องระวังรุ่น ICU ของ image เปลี่ยน = ต้อง `REINDEX`/`ALTER DATABASE ... REFRESH COLLATION VERSION` และ dev/CI ควรใช้ค่าเดียวกัน) — ยังไม่ได้ทดสอบการเรียงจริง
1. `git clone` repo ที่ commit ของ release → `scripts/deploy/gen-secrets.sh production` → กรอก `TMS_DOMAIN`, `ACME_EMAIL`, `PUBLIC_*_BASE_URL`, SMTP, **`BACKUP_OFFSITE_S3_*` (bucket นอกเครื่อง — §4.4), `BACKUP_HEARTBEAT_URL` (§4.5)**, `PG_SHARED_BUFFERS=2GB` (เครื่อง 8 GB) → `scripts/deploy/check-env.sh production` (**production ไม่ผ่านถ้าไม่มี backup นอกเครื่อง + dead-man's switch**) · มี proxy/LB อีกชั้นหน้า Caddy: ตั้ง `TRUSTED_PROXIES` (`<profile>.db.env`) **คู่กับ** `TRUST_PROXY=2` (`<profile>.env`) — ดูหัวไฟล์ `infra/deploy/caddy/Caddyfile.edge`
2. **สำรองไฟล์ env + `infra/deploy/keys-production/` ไว้นอกเครื่องทันที** (FIELD_ENCRYPTION_KEYS / BLIND_INDEX_KEY หาย = ข้อมูลเข้ารหัสในทุก backup อ่านไม่ได้ · `BACKUP_OFFSITE_PASSPHRASE` + key ของ bucket หาย = backup นอกเครื่องถอดรหัส/ดึงไม่ได้) — ที่เก็บ: secret manager [รอ cloud decision]; ระหว่างนี้ password manager ของทีม [DECISION — lead 25 พ.ย. 2569, ย้อนได้]
3. `scripts/deploy/build-images.sh` (หรือ pull จาก registry) → `scripts/deploy.sh production <tag>`
4. สร้างผู้ใช้ Platform Console คนแรก (ST1-T24) — ส่งกุญแจผ่าน environment ไม่ใส่ค่าในบรรทัดคำสั่ง (ไม่หลุดเข้า shell history/`ps`): `(export $(grep -E '^FIELD_ENCRYPTION_KEYS=' infra/deploy/production.env); dc --profile migrate run --rm -e FIELD_ENCRYPTION_KEYS migrate sh -c 'SWC_NODE_PROJECT=tsconfig.json node -r @swc-node/register scripts/platform-user.ts <email> "<ชื่อ>" SUPER_ADMIN')` (`-e ชื่อ` ไม่มีค่า = ดึงจาก environment ของ shell · ใช้ alias `dc` ด้านล่าง — พิมพ์รหัสผ่านชั่วคราว + otpauth ครั้งเดียว) · **ห้ามรัน seed บน production**
5. DNS ของโดเมนชี้ IP ของ VM + เปิดพอร์ต 80/443 เท่านั้น (ฐานข้อมูลไม่เปิดออกนอก — ไม่มี port mapping) [รอ cloud decision: DNS/firewall ของผู้ให้บริการ]

**คำสั่งดูแลประจำ** (ตั้ง alias `dc='docker compose -p tms-production -f infra/deploy/docker-compose.prod.yml --env-file infra/deploy/production.db.env --env-file infra/deploy/production.env'` และ export `TMS_TAG=<tag ปัจจุบัน>` `TMS_APP_ENV_FILE=$PWD/infra/deploy/production.env`):
`dc ps` · `dc logs -f --since 15m api worker` · `dc restart worker` · `dc exec postgres psql -U tms -d tms` · `dc exec backup sh -c 'CHECK_OFFSITE=1 sh /scripts/check-backup.sh'` (base / WAL / สำเนาไฟล์ / off-site สด) · `dc exec backup sh /scripts/offsite.sh --check` (ต่อปลายทางนอกเครื่องได้) · กู้คืน: `RESTORE_WAIT_SEC` (ค่าเริ่ม 3600) = เพดานรอ replay WAL ของ `restore-env.sh`

**ฐานข้อมูล: pool และค่า PostgreSQL (review 12 ธ.ค. M3/L6 — เหตุผลของตัวเลขอยู่ใน `docker-compose.prod.yml`):** คำขอของ tenant 1 ตัวถือ connection 1 เส้นตลอดคำขอ → `API_DB_POOL_APP` (20) = จำนวนคำขอ tenant ที่ทำพร้อมกันได้ต่อ API 1 ตัว · `API_DB_POOL_PLATFORM` 10 · worker 10/10 · รวมสูงสุด 58 < `PG_MAX_CONNECTIONS` 120 (check-env ตรวจ) · `PG_SHARED_BUFFERS` ค่าเริ่ม 256MB (production 8 GB ตั้ง 2GB) · **ยังไม่ได้วัดกับโหลดจริงของ pilot** — ถ้าเห็น 503 `service_busy` ทั้งที่ CPU ว่าง ให้เพิ่ม `API_DB_POOL_APP` (และดู `PG_MAX_CONNECTIONS`) · `/v1/readyz` เก็บผลใน process 3 วิ (`READYZ_CACHE_MS`) — ยิงถี่ ๆ จากภายนอกไม่กิน pool

## 3. Onboard tenant (`plan/09` §2)

| ขั้น | ทำ | ที่ไหน (FACT) | ผู้ทำ |
|---|---|---|---|
| O-1 | สร้าง tenant + แพ็กเกจ | Platform Console `/console` (SUPER_ADMIN) → `POST /v1/platform/tenants`; หรือ signup self-serve | Innovera |
| O-2 | นิติบุคคล/สาขา (เลขผู้เสียภาษี 13 หลัก, สาขา 5 หลัก, ผู้ออกเริ่มต้น) | ตั้งค่า → นิติบุคคลและสาขา | Innovera + ลูกค้า |
| O-3 | เชิญผู้ใช้ + role (ตาราง A3) · บังคับ 2FA (D-78) | ตั้งค่า → ผู้ใช้และสิทธิ์ → เชิญผู้ใช้ | admin ลูกค้า |
| O-4 | ค่าภาษีประมาณการ (`tax.*`, ขั้นต่ำ WHT ตามคำตอบ ACC-9) · ค่าบริการเสริม (VAT/WHT ต่อรายการ) | ตั้งค่า → ภาษี · ข้อมูลหลัก → ค่าบริการเสริม | Innovera + นักบัญชี |
| O-5 | เลขที่เอกสาร: เริ่มต่อจากเล่มเดิมหรือชุดใหม่ (นักบัญชีเลือก) → ทดสอบออก 1 ใบใน tenant ทดสอบ | ตั้งค่า → เลขที่เอกสาร | นักบัญชี |
| O-6 | นำเข้าข้อมูลหลักจาก Excel: dry-run → แก้แถวผิด → commit (ลูกค้า จุดส่ง รถ คนขับ รถร่วม rate card) | หน้าข้อมูลหลักแต่ละหน้า (นำเข้า) | ลูกค้า (เราช่วย) |
| O-7 | (ถ้ามี) connector: credential, `syncFromDate` = วันแรกของงวด, mapping รหัสครบ, ทดสอบ | ตั้งค่า → การเชื่อมต่อ | Innovera |
| O-8 | ซ้อมคู่ขนาน 3–5 วัน (รับงาน → POD → วางบิลทดลองไม่ส่งลูกค้า) | สคริปต์ UAT | ลูกค้า |
| O-9 | ตัดระบบวันแรกของงวด · งานค้างระบบเดิมไม่ย้าย (ยกเว้นยอดลูกหนี้ยกมาถ้าต้องการ aging) | — | ทั้งสองฝ่าย |
| O-10 | ประคอง 4 สัปดาห์: ช่องทางตรง ตอบใน 4 ชม.ทำการ · ประชุมสั้นรายสัปดาห์ | — | Innovera |

## 4. Runbook

### 4.1 ช่องทางและบทบาท
On-call ฝั่ง Innovera รับ alert จาก §4.5 · ช่องทาง support ลูกค้า [DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]: LINE กลุ่มต่อ tenant + อีเมล support ระหว่างนำร่อง; ระดับ "ขวางงาน" ต้องปิดใน 1 วันทำการ (`plan/09` §4)

### 4.2 ระดับเหตุ
ขวางงาน (ทำงานหลักไม่ได้ / เอกสารเงินผิด) → แจ้ง PO ทันที · ลำบาก (มีทางเลี่ยง) → แก้ใน release ถัดไป · เล็กน้อย → backlog · ข้อมูลรั่ว → §4.10 + `plan/legal/04-breach-response-72h.md`

### 4.3 สุขภาพระบบ
`GET /v1/health` · `healthz` / `readyz` / `metrics` (Prometheus) · Console: `/v1/platform/monitoring/{status,alerts,availability}` (ST9-T19) · หน้า Health/Dashboard เชื่อมต่อ (ST9-T04)

### 4.4 Backup / restore (ST9-T18 · ปรับ 12 ธ.ค. 2569 ตาม review H1/H2)
เป้า (FACT `docs/04` NFR Backup / `plan/01` ST9-T18): snapshot ทุก 6 ชม. + WAL เก็บ 30 วัน · ไฟล์ (PDF/POD) versioned · RPO 1 ชม. / RTO 4 ชม. · ซ้อมกู้ลง environment ใหม่ + บันทึกผล
**[DECISION — lead 12 ธ.ค. 2569 ตาม review H2, ย้อนได้ด้วย env · รอ PO ยืนยันแก้ถ้อยคำ `docs/04`]** สิ่งที่ต่างจากถ้อยคำของเป้า: (ก) base backup **รายวัน** แทนทุก 6 ชม. (`BACKUP_INTERVAL_HOURS=24`; ตั้ง 6 กลับได้) — จุดกู้ทุกเวลาใน 30 วันยังได้จาก WAL ต่อเนื่อง จึงไม่กระทบ RPO แต่ replay WAL นานขึ้น (ดู "เป้าที่ทำได้จริง") (ข) ไฟล์**ไม่มี snapshot เต็มชุดรายรอบ**แล้ว — ไฟล์ของระบบเขียนครั้งเดียวไม่แก้ทับ (key = sha256 ของเนื้อไฟล์) "รุ่นก่อนหน้า" ของไฟล์จึงไม่มีอยู่จริง เหลือสำเนา 1 ชุด + manifest; การกันลบผิดย้อนหลังใช้ versioning ของ bucket นอกเครื่อง · เหตุผล: รูปแบบเดิม = สำเนาไฟล์เต็ม ~121 ชุด + base ~120 ชุด บนดิสก์เดียวกับฐาน → ดิสก์เต็ม = ฐานหยุด

**กลไก (FACT — `infra/deploy/docker-compose.prod.yml`, `scripts/backup/`):**
- WAL archive ต่อเนื่อง: `archive_command` = `infra/deploy/postgres/archive-wal.sh` → volume `pgbackup:/backup/wal/*.gz` · `archive_timeout=60` วิ [DECISION — lead 25 พ.ย. 2569, ย้อนได้]
- container `backup` (image `tms/backup` · `scripts/backup/backup-loop.sh`) **ทุก 15 นาที** (`FILES_SYNC_MINUTES`): `files-sync.sh` สำเนาไฟล์ใหม่ → `/backup/files-mirror` + บันทึก sha256 ลง `.MANIFEST` และ**ลบสำเนาของไฟล์ที่แอปตั้งใจลบ** (retention / ลบข้อมูลการสมัคร — แอปจดรายการไว้ที่ `FILES_ROOT/.purged/<วัน>.log`; ไฟล์ที่หายจากต้นทางโดยไม่มีรายการ**ไม่ถูกลบ**จากสำเนา) → `check-backup.sh` (base / WAL / สำเนาไฟล์สด) → `offsite.sh` ส่ง **WAL + ไฟล์**ออกนอกเครื่อง (มีเพดานเวลาต่อขั้น `BACKUP_OFFSITE_TICK_MAX_DURATION` 10 นาที) → สั่ง `offsite.sh --base` **เบื้องหลัง** (base ชุดใหญ่ใช้เวลานาน — ไม่ขวางรอบถัดไป; ทีละตัว; เพดาน `BACKUP_OFFSITE_BASE_MAX_DURATION` 6 ชม.) → ping `BACKUP_HEARTBEAT_URL` เมื่อทุกขั้นผ่านและ base ที่ปลายทางไม่เก่าเกินรอบ + 8 ชม. · **ทุก 24 ชม.** (`BACKUP_INTERVAL_HOURS`, นับจากชุดสำเร็จล่าสุด): `base-backup.sh` (pg_basebackup `-Ft -z -X stream` + SHA256SUMS + meta) → `prune.sh` (รอบ base ถัดไปขึ้นกับ base สำเร็จอย่างเดียว — prune ล้ม = ลองใหม่ทุกรอบ + marker `prune_failed` + ไม่ ping จนกว่าจะผ่าน ไม่ทำ base ซ้ำ; เก็บ 30 วัน: base ทุกชุดในช่วง + ชุดก่อนเส้นตัด 1 ชุด, WAL ตัดด้วย `pg_archivecleanup`, ลบ snapshot ไฟล์รุ่นเก่าที่ค้าง)
- **ออกนอกเครื่อง (off-site) — บังคับใน production** (`check-env.sh` ไม่ให้ deploy ถ้าไม่ตั้ง; staging ไม่ตั้งได้ แต่ log เตือนทุกรอบเต็ม): `offsite.sh` ใช้ rclone ส่ง `wal/` → `base/` → `files-mirror/` ไป object storage แบบ S3 (`BACKUP_OFFSITE_S3_*`; ปลายทางชนิดอื่นใช้ `BACKUP_OFFSITE_REMOTE`) **เข้ารหัสฝั่งเราก่อนส่ง** (rclone crypt ด้วย `BACKUP_OFFSITE_PASSPHRASE` — ปลายทางเห็นแต่ ciphertext และชื่อไฟล์ที่เข้ารหัส) · เป็น sync: ของที่ prune/ลบตามรายการของแอป ถูกลบที่ปลายทางด้วย (เพดานลบต่อรอบ: ไฟล์ใน `files-mirror` `BACKUP_OFFSITE_MAX_DELETE` = 5000, WAL `BACKUP_OFFSITE_WAL_MAX_DELETE` = 20000 — เกิน = ล้มให้คนดู; ไม่มี WAL/base ในเครื่องเลย = ไม่ sync) · กันเขียนทับผิด environment: `OFFSITE_ID` ที่ปลายทางต้องตรงกับ `/backup/.offsite-id` — volume backup ใหม่/ว่างที่ชี้ prefix เดิม**ถูกปฏิเสธ** · ล้ม = stderr + marker `offsite_ok` ไม่ขยับ (alert `backup_offsite_age`) + ไม่ ping dead-man's switch
- **ตั้ง bucket (ทำครั้งเดียว — ต้องมีบัญชีผู้ให้บริการ [รอ PO]):** bucket แยกบัญชี/ผู้ให้บริการ/region จาก VM ของระบบ · เปิด **versioning + lifecycle ลบรุ่นที่ไม่ใช่ปัจจุบันหลัง 30 วัน** (กันลบผิด/เครื่องถูกเจาะแล้วสั่งลบ — ถ้าผู้ให้บริการมี object lock ให้เปิดด้วย) · access key สิทธิ์เฉพาะ bucket นี้ (list/get/put/delete) · region ไทยหรือที่สัญญา/DPA อนุญาต (`plan/legal/`) → ใส่ `BACKUP_OFFSITE_S3_BUCKET` / `_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY` (+ `_ENDPOINT`, `_REGION`, `_PROVIDER`) ใน `<profile>.db.env` → `dc up -d backup` → `dc exec backup sh /scripts/offsite.sh --check` → รอ 1 รอบ แล้ว `dc exec backup sh -c 'CHECK_OFFSITE=1 sh /scripts/check-backup.sh'`
- ตรวจความสด: `backup-loop.sh` เรียก `check-backup.sh` ทุกรอบ (ไม่ผ่าน = ไม่ ping) · กฎ alert ภายใน `backup_base_age` / `backup_files_sync_age` / `backup_offsite_age` / `wal_archive_failing` (§4.5) อ่าน marker ที่ volume `backup-status` (api/worker เห็นแค่เวลา ไม่เห็นไฟล์ backup)
- ไฟล์ env + กุญแจ (§2.1 ข้อ 2) ไม่อยู่ใน backup นี้ — ต้องกู้จากที่เก็บ secret แยก (รวม `BACKUP_OFFSITE_PASSPHRASE` ซึ่งต้องใช้ถอดรหัส backup เอง)

**เป้าที่ทำได้จริงของรูปแบบนี้ (ข้อเสนอจากการออกแบบ — ยังไม่ได้วัดด้วยการซ้อม ดู G-5):**
| กรณี | ข้อมูลที่อาจหาย (RPO) | เวลากู้ (RTO) |
|---|---|---|
| ข้อมูลเสีย/ลบผิด แต่เครื่องและ volume `pgbackup` ยังอยู่ | ฐาน ≈ ≤ 1 นาที (WAL ในเครื่อง) · ไฟล์ ≤ 15 นาที | แตก base + replay WAL **ได้ถึง ~24 ชม.** (เดิม ~6 ชม.) — ขึ้นกับปริมาณงานเขียน; ผลซ้อมเดิม (ฐาน 1.27 GB, WAL ไม่กี่นาที) = 3 นาที 17 วิ ใช้อ้างกับรูปแบบใหม่ไม่ได้ |
| เครื่อง/ดิสก์หายทั้งเครื่อง (กู้จากนอกเครื่อง) | ฐานและไฟล์ **≤ รอบส่งออก (`FILES_SYNC_MINUTES` 15 นาที) + เวลาอัปโหลด** — ภายในเป้า 1 ชม. เมื่อ off-site ทำงานปกติ (ลดได้โดยลด `FILES_SYNC_MINUTES`) | เวลาดาวน์โหลด base + WAL + ไฟล์ทั้งชุดจาก bucket + ติดตั้งเครื่องใหม่ + replay — **ต้องวัดด้วยการซ้อมจริงกับขนาดข้อมูลจริง** (เป้า 4 ชม.) |
| ยังไม่ได้ตั้ง off-site (staging ปัจจุบัน) | เครื่อง/ดิสก์หาย = **หายทั้งหมด** | — |

**กู้คืน / ซ้อมกู้คืน** (ขั้นตอนของรูปแบบเดิมซ้อมแล้ว 25 พ.ย. 2569 — `plan/sign-offs/st9-t18-restore-drill.md`; ขั้น 2 แบบดึงจากนอกเครื่องและการกู้ไฟล์จาก mirror **ทดสอบสคริปต์กับปลายทางจำลองในเครื่องแล้ว แต่ยังไม่ได้ซ้อมทั้งเส้นบน Docker**):
1. เลือกเวลาเป้า: ล่าสุด (ไม่ใส่ `--target-time`) หรือก่อนเหตุ (`--target-time '2026-11-25 10:00:00+07' --base <ชุดที่เริ่มก่อนเวลานั้น>`) — ตัดสินโดย Tech lead + PO (R-1)
2. เครื่อง/environment ใหม่: วางไฟล์ env + กุญแจชุดเดิมของ profile (รหัสผ่าน role อยู่ในฐานที่กู้ และกุญแจเข้ารหัสต้องตรงกับข้อมูล) · build/pull image ของ tag ที่จะ deploy (`scripts/deploy/build-images.sh <tag>`) · **ดึง backup จากนอกเครื่อง (ถอดรหัสให้):** `docker run --rm --user root --env-file infra/deploy/<profile>.db.env -e BACKUP_OFFSITE_PREFIX=<prefix เดิม เช่น tms-production> -v /srv/restore:/restore -v "$PWD/scripts/backup:/scripts:ro" --entrypoint sh tms/backup:<tag> /scripts/offsite-pull.sh /restore` (ค่าเริ่ม = base ชุดล่าสุด**ที่ส่งครบ** (มี `SHA256SUMS` + `meta.env`) + WAL ทั้งหมด + ไฟล์; PITR ใช้ `--base <ts>`) — อ่านอย่างเดียว ไม่แตะปลายทาง
3. `TMS_TAG=<tag> TMS_PROJECT=tms-<profile> scripts/backup/restore-env.sh <profile> --from /srv/restore` → ตรวจ checksum ของ base, เตรียม PGDATA, **กู้ไฟล์จาก files-mirror แล้วตรวจ sha256 กับ `.MANIFEST`** (ไม่ตรง = เตือนดัง ๆ พร้อมรายการ แล้วกู้ต่อ), เริ่ม postgres → replay WAL → promote → **ลบไฟล์ที่ฐาน ณ จุดที่กู้บอกว่า `PURGED` แล้ว และโฟลเดอร์ที่ไม่มี tenant / การสมัครเจ้าของ** (ไฟล์ที่หมดระยะเก็บ/ลบตามคำขอไม่กลับมา) → `verify-restore.sh` (migration, จำนวนแถว, เลขเอกสารถัดไปต่อชุด) · ปฏิเสธถ้า pgdata ของ project นั้นมีข้อมูล
4. **ก่อนเปิด backup ของ environment ที่กู้:** ตั้ง `BACKUP_OFFSITE_PREFIX` ใหม่ใน `<profile>.db.env` (เช่น `tms-production-r2`) — prefix เดิมเก็บไว้เป็นหลักฐานจนตรวจเสร็จ (ถ้าไม่เปลี่ยน `offsite.sh` จะปฏิเสธเองเพราะ `OFFSITE_ID` ไม่ตรง และ alert `backup_offsite_age` จะดัง) → `scripts/deploy.sh <profile> <tag เดิม> --skip-backup` (migration ต้องไม่มีค้าง) → smoke D-4 + เทียบเลขเอกสารที่ออกล่าสุดกับหลักฐานต้นทาง (§4.8 — เอกสารที่ออกหลังจุดกู้ต้องตามกลับ ห้ามออกเลขซ้ำ)
5. บันทึกเวลาเริ่ม/จบ (RTO) + ข้อมูลที่หาย (RPO) ลง incident note / sign-off
**FACT:** เอกสารที่ออกเลขแล้วห้ามหาย (DELETE ถูกปฏิเสธในฐาน — `docs/security/st9-t15-retention.md`) · กู้แล้วต้องตรวจว่าเลขเอกสารไม่ซ้ำกับที่ออกหลังจุดกู้ (§4.8) · กู้ย้อนไปก่อนเวลาที่ไฟล์ถูกลบตามระยะเก็บ: แถวในฐานกลับมาเป็น `READY` แต่ไฟล์ไม่มีในสำเนาแล้ว (ดาวน์โหลดไม่ได้จน retention รอบถัดไปเปลี่ยนเป็น `PURGED` อีกครั้ง — เฉพาะไฟล์ส่งออกอายุ 7 วัน; ไฟล์ POD ยังพักการลบ)
**ล้างสำเนาเก่าของไฟล์ที่ลบไปก่อน 12 ธ.ค. 2569 (ทำครั้งเดียวต่อ environment ที่มี mirror เดิม — staging):** mirror รุ่นเก่าไม่เคยลบ จึงยังมีไฟล์ส่งออกที่หมดอายุแล้วค้างอยู่ (ตอนกู้ถูกกรองออกด้วยขั้น "ลบไฟล์ที่ PURGED" อยู่แล้ว) — รวมถึงโฟลเดอร์ไฟล์การสมัครที่ลบตามกำหนด 30 วันไปก่อนมีรายการลบ (ไม่มีทั้งรายการและแถวในฐาน) — ล้างได้ด้วย `TMS_TAG=<tag> scripts/backup/mirror-prune-purged.sh <profile>` (**แสดงอย่างเดียว**; ใส่ `--delete` เพื่อลบจริง): ลบไฟล์ที่ฐานบอก `PURGED` และโฟลเดอร์ชั้นบนสุดที่ไม่ใช่ id ของ tenant หรือ signup_session เฉพาะของที่ต้นทางไม่มีแล้ว · อ่านฐานไม่ครบหรือฐานไม่มี tenant = ไม่ลบอะไร
**ถ้าเลือก managed PostgreSQL ที่มี PITR** [รอ cloud decision]: ใช้ backup/PITR ของผู้ให้บริการแทน service `postgres` + base/WAL ของเรา (ตั้ง retention 30 วัน) แต่ยังต้องมี container `backup` สำหรับสำเนาไฟล์ + off-site ของไฟล์ และต้องซ้อมซ้ำ

### 4.5 Monitoring / alert (FACT ST9-T19 — `infra/monitoring/alert-rules.yml`)
| alert | หมายถึง | ทำอะไรก่อน |
|---|---|---|
| `TmsApiDown` / `TmsReadyzFailing` | API ไม่ตอบ / ฐานหรือ dependency ไม่พร้อม | §4.6 |
| `TmsHigh5xxRate` | 5xx สูง | ดู log ตาม `requestId` · release ล่าสุด → พิจารณา R-1 |
| `TmsWorkerDown` / `TmsJobLag` / `TmsEmailLag` | worker ไม่ทำงาน / งานค้าง | restart worker · ดูงานที่ล้มซ้ำ |
| `TmsOutboxLag` / `TmsOutboxBacklogAge` / `TmsWebhookFailureRate` | outbox/webhook ค้าง | §4.7 |
| `TmsConnectorUnhealthy` / `TmsConnectorLag` | connector ERP ล้ม | §4.7 |
| `TmsDiskUsage` | ดิสก์ใกล้เต็ม | `docker system df -v` · ตัวใหญ่ปกติ = volume `pgbackup` (ตรวจว่า prune ทำงาน — log ของ `backup`) และ image เก่า (`docker image prune` เฉพาะ tag ที่ไม่อยู่ใน history 3 รุ่นล่าสุด) · **ห้ามลบ WAL/base/ไฟล์เอกสารด้วยมือ** · ขยายดิสก์ [รอ cloud decision] |
| `TmsAvailabilityBelowTarget` | ต่ำกว่า 99.5% | รายงาน PO |
| `backup_base_age` (วิกฤต) | base backup สำเร็จล่าสุดเก่ากว่า 26 ชม. | `dc logs --since 26h backup` · ดิสก์ `pgbackup` เต็ม? · รันมือ `dc exec backup sh /scripts/base-backup.sh` |
| `backup_files_sync_age` | สำเนาไฟล์ไม่สำเร็จเกิน 1 ชม. | log ของ `backup` (files-sync) · ดิสก์ |
| `backup_offsite_base_age` (วิกฤต) | base ชุดล่าสุดที่ปลายทางนอกเครื่องเก่ากว่า 34 ชม. (base ส่งแยกเบื้องหลัง) | `dc logs --since 30h backup \| grep -i "base"` · อัปโหลดช้ากว่าเพดาน → เพิ่ม `BACKUP_OFFSITE_BASE_MAX_DURATION` |
| `backup_offsite_age` (วิกฤต) | ตั้ง off-site แล้วแต่ส่ง WAL + ไฟล์ไม่สำเร็จเกิน 1 ชม. | `dc exec backup sh /scripts/offsite.sh --check` (key/เครือข่าย/โควตา bucket) · ข้อความ "OFFSITE_ID ไม่ตรง" = ชี้ prefix ของ environment อื่น (§4.4 ขั้น 4) |
| `wal_archive_failing` (วิกฤต) | `archive_command` ล้มต่อเนื่อง — `pg_wal` จะโตจนดิสก์เต็มแล้วฐานหยุด | `dc logs --since 15m postgres \| grep archive` · ดิสก์/สิทธิ์ของ `/backup/wal` · **ห้ามลบไฟล์ใน `pg_wal` ด้วยมือ** — แก้ที่ปลายทาง archive แล้ว PostgreSQL ส่งต่อเอง |
| `tls_cert_expiring` (วิกฤต) | ใบรับรอง TLS เหลือ < 14 วัน (Caddy ต่ออายุเองที่ ~30 วัน = ต่อไม่สำเร็จ) | `dc logs proxy \| grep -i -E "acme\|certificate"` · พอร์ต 80/443 เปิด? DNS ยังชี้เครื่องนี้? |
| `evaluator_failed` (ทาง webhook เท่านั้น) | ตัวประเมิน alert อ่านฐานข้อมูลไม่ได้ | §4.6 — ระหว่างนี้ alert ทางอีเมลไม่ออก |
กฎ backup/WAL/TLS ท้ายตาราง = ชื่อกฎของตัวประเมินภายใน (review 12 ธ.ค. 2569 H3 — ปรับเกณฑ์ด้วย `MONITOR_RULES`; เปลี่ยน `BACKUP_INTERVAL_HOURS` ต้องปรับ `backup_base_age` ตาม) · ค่าเดียวกันออกใน `/v1/metrics` (`tms_backup_age_seconds`, `tms_wal_archive_failing`, `tms_tls_cert_expiry_seconds`)
ปลายทาง alert: อีเมลผ่าน `MONITOR_ALERT_EMAILS` (FACT ST9-T19 — ต้องมี SMTP จริง D-32) [รอ cloud decision: ผู้ให้บริการอีเมล] · **ช่องทางที่สอง `MONITOR_ALERT_WEBHOOK_URL`** (webhook ขาเข้าของแชตทีม — Slack / Discord / Google Chat / Teams workflow; https เท่านั้น): ได้ทุก alert ที่เปิด/ปิด และข้อความ "ตัวประเมินทำงานไม่ได้" เมื่ออ่านฐานไม่ได้ — ไม่ผ่านฐานและ SMTP · Prometheus (ถ้าใช้) เรียก `api:4410/v1/metrics` ในเครือข่าย compose ด้วย `METRICS_TOKEN` — proxy ตอบ 404 ให้ภายนอก

**สิ่งที่ระบบเฝ้าตัวเองไม่ได้ — ต้องตั้งที่บริการภายนอก (G-15 · ต้องมีบัญชี [รอ PO]):** ตัวประเมิน alert รันใน worker/API และอ่านฐาน — เครื่องดับ, Docker หยุด, ฐานล่มพร้อม API = ไม่มีใครส่ง alert
1. **Uptime check ภายนอก** (UptimeRobot / Better Stack / Pingdom / healthchecks ฯลฯ): `GET https://<โดเมน>/v1/readyz` ทุก 1 นาที จากนอกเครือข่ายของ VM · ถือว่าล่มเมื่อ**ไม่ใช่ 200** หรือ timeout 10 วิ ติดกัน 2–3 ครั้ง (200 `degraded` = ยังให้บริการ — worker หยุดหรือ migration รุ่นถัดไปล้ม ซึ่งมี alert ภายในอยู่แล้ว; อยากให้ภายนอกจับด้วยให้ตั้งเงื่อนไข body มี `"status":"ok"`) · เปิดตรวจวันหมดอายุใบรับรองของบริการนั้นด้วย (ซ้ำชั้นกับ `tls_cert_expiring`) · endpoint นี้เก็บผล 3 วิ ยิงทุก 1 นาทีไม่มีผลต่อระบบ
2. **ช่องทางแจ้งต้องไม่พึ่ง SMTP ของระบบ**: SMS/โทร/แอปของบริการนั้น หรือ webhook เข้าแชตทีม — ผู้รับอย่างน้อย 2 คน (on-call + Tech lead)
3. **Dead-man's switch ของ backup**: สร้าง check แบบ heartbeat (ช่วง 15 นาที, grace 30 นาที → แจ้งเมื่อเงียบ ~45 นาที) → ใส่ URL ที่ `BACKUP_HEARTBEAT_URL` (`<profile>.db.env`; มี URL แจ้งล้มแยกให้ใส่ `BACKUP_HEARTBEAT_FAIL_URL`) → `dc up -d backup` · ping ออกเฉพาะรอบที่ base/WAL/สำเนาไฟล์สด**และ**ส่งออกนอกเครื่องสำเร็จ จึงจับได้ทั้ง "backup ล้มเงียบ ๆ" และ "เครื่องดับ"
4. ทดสอบทั้ง 3 ข้อก่อน go-live แล้วติ๊ก G-15: หยุด `proxy` 3 นาที (ข้อ 1–2) · `dc stop backup` 1 ชม. (ข้อ 3) · ตั้ง `MONITOR_ALERT_WEBHOOK_URL` แล้วจำลองคิวค้างตาม G-6 (ช่องทางที่สอง)

### 4.6 ระบบล่ม
1. ยืนยันจาก `/v1/health` + alert (ภายใน / uptime check ภายนอก / ข้อความ `evaluator_failed` ทาง webhook) + `dc ps` / `dc logs --since 15m api worker postgres` (§2.1) · 2. แจ้ง tenant นำร่อง (ข้อความที่ PO อนุมัติ) · 3. ตรวจฐาน/ดิสก์/release ล่าสุด → R-1 ถ้าเกิดหลัง deploy · 4. ระหว่างล่ม: ลูกค้าใช้วิธีเดิม (แผนถอย) · ข้อมูลจากอุปกรณ์/ลิงก์ที่ส่งไม่สำเร็จ ส่งซ้ำได้ (`clientEventId` กันซ้ำ, เก็บ `occurredAt`) · 5. หลังกลับ: ตรวจคิว outbox/งานค้าง + incident note

### 4.7 Connector / ERP ล่ม (FACT ST7-T16/T19, ST8-T09/T11)
- TMS ทำงานต่อแบบ standalone เสมอ — เอกสารใหม่รอใน outbox/คิว ไม่ต้องหยุดวางบิล
- ตั้งค่า → การเชื่อมต่อ → หยุดชั่วคราว ถ้าปลายทางล่มนาน (กันคิวล้มซ้ำ) → เปิดใหม่เมื่อพร้อม
- คิวเชื่อมระบบบัญชี (`/erp`): แท็บ ล้มเหลว → ส่งซ้ำ / "ส่งซ้ำทั้งหมดที่รอ" · ล้มถาวร → ข้ามพร้อมเหตุผล / กรอกเลขเอง · AUTH → เปลี่ยน credential ("เปลี่ยน key") · ผลไม่ชัด (timeout) ระบบตรวจซ้ำก่อนส่งใหม่ (กันเอกสารซ้ำ)
- หลังกลับ: รอบ reconcile (หลัง push / รายคืน / ก่อนปิดงวด) → แท็บ "ไม่ตรง" ปิดให้ครบก่อนสิ้นเดือน · ระหว่างล่มนาน: "ส่งออกให้นักบัญชี" ให้บัญชีคีย์เอง (`plan/09` §5)

### 4.8 เลขเอกสารผิด
- ใบออกเลขแล้วแก้ไม่ได้ (CLAUDE.md) → ยกเลิกคงเลข + ออกฉบับใหม่แทน (D-20; ใบที่ส่งลูกค้า/รับชำระแล้วตามกติกาที่ PO/นักบัญชีตัดสินใน ACC-37) — ห้ามแก้เลขในฐานข้อมูลตรง
- ชุดเลขเริ่มผิด (ยังไม่ออกใบ) → แก้ที่ ตั้งค่า → เลขที่เอกสาร · ออกไปแล้ว → ปรึกษานักบัญชี บันทึกเหตุผลใน audit + incident note

### 4.9 แผนถอย (FACT `plan/09` §5)
2 สัปดาห์แรกคู่ขนานส่วนเอกสาร · ปิด connector ได้โดย TMS ยังทำงาน · export Excel ทุกตารางหลักได้ตลอดนำร่อง

### 4.10 คำขอ PDPA / เหตุข้อมูลรั่ว
- **FACT** (`plan/legal/README.md`): เครื่องมือ DSAR อัตโนมัติ = P1 — เฟส 0 ทำ**ด้วยมือตาม DPA ข้อ 7** (`plan/legal/01-dpa.md`) · Innovera = ผู้ประมวลผล, tenant = ผู้ควบคุม → คำขอจากเจ้าของข้อมูลส่งผ่าน tenant
- ขั้นตอน [DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]: (1) tenant ยืนยันตัวผู้ขอ (2) ค้นข้อมูลตาม RoPA (`plan/legal/02-ropa.md`) (3) เข้าถึง/สำเนา: ส่งออกจากหน้าข้อมูลหลัก (4) ลบ/ระงับ: ผู้ใช้ → `POST /v1/users/{id}/delete` (เหตุผล + audit); คนขับ/รถร่วม → ปิดใช้งาน; **ข้อมูลในเอกสารที่ออกเลขแล้วลบไม่ได้** (หน้าที่ตามกฎหมาย — research §5.1 ม.87/3 ≥ 5 ปี) แจ้งเหตุผลกลับ (5) ปิดภายในกรอบเวลาตาม DPA และบันทึกทะเบียนคำขอ
- เหตุรั่ว: `plan/legal/04-breach-response-72h.md` (แจ้ง สคส. ใน 72 ชม. — research §5.4)

### 4.11 รีเซ็ต 2FA (FACT #81)
- ฝั่งบริษัท: admin/owner → `POST /v1/users/{id}/reset-2fa` (สิทธิ์ `users:write` + step-up 2FA ของผู้ทำ + เหตุผล; ทำกับตัวเองไม่ได้; reset owner ต้องเป็น owner) — หน้าเว็บยังไม่มีปุ่ม: ใช้ API key/Open API [DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]
- ฝั่ง Innovera (เมื่อ admin ของ tenant ล็อกเอง): Console `/console` → tenant → สมาชิก → reset 2FA = `POST /v1/platform/tenants/{id}/users/{userId}/reset-2fa` (SUPER_ADMIN + step-up + เหตุผล ≥ 10) · **ต้องยืนยันตัวผู้ขอนอกระบบก่อน** (โทรกลับเบอร์ที่ลงทะเบียน/ผู้มีอำนาจของ tenant ยืนยันเป็นลายลักษณ์อักษร) [DECISION — lead 24 พ.ย. เพื่อ UAT, ย้อนได้]
- ผล: ล้าง TOTP + รหัสสำรอง, เพิกถอน session/อุปกรณ์ที่จำ, อีเมลแจ้งผู้ใช้, audit `user.2fa_reset` → login ครั้งถัดไปต้องตั้ง 2FA ใหม่

## 5. ตาราง system-of-record (ร่างต่อ tenant — กรอกตอน O-7)

| ข้อมูล | เจ้าของ (FACT ค่าตั้งต้น) | ตกลงกับลูกค้า |
|---|---|---|
| SO / งานขนส่ง | TMS (KRS: ต้นทาง SO = KRS, แก้หลังวางแผน → ใบค้าง) | |
| เลขใบแจ้งหนี้ / ใบวางบิล / ใบสำคัญจ่าย | TMS ออกเองเสมอ (D-55) | |
| เอกสารภาษี (ใบกำกับ ใบเสร็จ ใบลด/เพิ่มหนี้ 50 ทวิ) | ระบบบัญชี (D-55/D-56/D-58) | |
| สถานะรับชำระ | TMS (บันทึกเอง) หรือดึงจาก ERP (ST7-T21) | |
| ข้อมูลหลักลูกค้า/รหัส ERP | TMS + mapping (`external_mapping`) | |
| `syncFromDate` | วันแรกของงวดที่ตัดระบบ | |
