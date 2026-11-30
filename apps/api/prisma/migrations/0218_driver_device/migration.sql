-- P2-ST2-T01 login คนขับด้วย OTP + จำเครื่อง (API) — docs/04 E2 M1 · A1 "Login คนขับ" · A Auth `driver_device` · docs/01 §3.9 / §5.5
-- · docs/02 §3.3 (Driver app = add-on 80 บาท/คนขับ active/เดือน)
-- driver_device = ตารางของ tenant (RLS) · driver_otp = ตาราง platform ก่อนรู้บริษัท (ไม่มี tenant_id → REVOKE จาก tms_app)
-- ไม่มี hard delete (เพิกถอน = revoked_at + เหตุผล + audit) · token/OTP เก็บเฉพาะ hash

-- CreateEnum
CREATE TYPE "driver_device_platform" AS ENUM ('ANDROID', 'IOS', 'WEB');

-- CreateTable
CREATE TABLE "driver_device" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "device_id" VARCHAR(100) NOT NULL,
    "platform" "driver_device_platform" NOT NULL,
    "os_version" VARCHAR(40),
    "device_model" VARCHAR(100),
    "app_version" VARCHAR(40) NOT NULL,
    "push_token" VARCHAR(4096),
    "push_token_updated_at" TIMESTAMPTZ(6),
    "refresh_token_hash" TEXT NOT NULL,
    "prev_refresh_token_hash" TEXT,
    "refresh_rotated_at" TIMESTAMPTZ(6),
    "remembered" BOOLEAN NOT NULL DEFAULT true,
    "trusted_until" TIMESTAMPTZ(6) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6),
    "last_ip" VARCHAR(64),
    "locale" VARCHAR(5) NOT NULL DEFAULT 'th',
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" TEXT,
    "revoke_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_device_pkey" PRIMARY KEY ("id"),
    -- เก็บเฉพาะ sha256 base64url (43 ตัว) — กันเก็บ token ดิบ
    CONSTRAINT "driver_device_refresh_hash_chk" CHECK (
      "refresh_token_hash" ~ '^[A-Za-z0-9_-]{43}$'
      AND ("prev_refresh_token_hash" IS NULL OR "prev_refresh_token_hash" ~ '^[A-Za-z0-9_-]{43}$')),
    CONSTRAINT "driver_device_revoke_chk" CHECK (
      ("revoked_at" IS NULL) = ("revoke_reason" IS NULL) AND ("revoked_at" IS NULL) = ("revoked_by" IS NULL)),
    CONSTRAINT "driver_device_device_id_chk" CHECK (length(btrim("device_id")) >= 8)
);

-- CreateTable
CREATE TABLE "driver_otp" (
    "id" UUID NOT NULL,
    "phone_key" TEXT NOT NULL,
    "otp_hash" TEXT,
    "otp_sent_at" TIMESTAMPTZ(6),
    "otp_expires_at" TIMESTAMPTZ(6),
    "otp_failed_count" INTEGER NOT NULL DEFAULT 0,
    "otp_locked_until" TIMESTAMPTZ(6),
    "otp_send_count" INTEGER NOT NULL DEFAULT 0,
    "selection_token_hash" TEXT,
    "selection_expires_at" TIMESTAMPTZ(6),
    "pending" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "driver_otp_pkey" PRIMARY KEY ("id"),
    -- HMAC base64url เท่านั้น (กันเก็บรหัสดิบ 6 หลัก) · ตัวนับไม่ติดลบ
    CONSTRAINT "driver_otp_hash_chk" CHECK ("otp_hash" IS NULL OR "otp_hash" ~ '^[A-Za-z0-9_-]{43}$'),
    CONSTRAINT "driver_otp_counts_chk" CHECK ("otp_failed_count" >= 0 AND "otp_send_count" >= 0),
    CONSTRAINT "driver_otp_selection_chk" CHECK (("selection_token_hash" IS NULL) = ("selection_expires_at" IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "driver_device_refresh_token_hash_key" ON "driver_device"("refresh_token_hash");
CREATE UNIQUE INDEX "driver_device_prev_refresh_token_hash_key" ON "driver_device"("prev_refresh_token_hash");
CREATE INDEX "driver_device_tenant_id_driver_id_created_at_idx" ON "driver_device"("tenant_id", "driver_id", "created_at");
-- docs/01 §3.9 unique(tenant_id, driver_id, device_id) — เฉพาะแถวที่ยังไม่เพิกถอน (แถวที่เพิกถอนคงไว้เป็นประวัติ)
CREATE UNIQUE INDEX "driver_device_one_active" ON "driver_device"("tenant_id", "driver_id", "device_id")
  WHERE "revoked_at" IS NULL;
CREATE UNIQUE INDEX "driver_otp_phone_key_key" ON "driver_otp"("phone_key");
CREATE UNIQUE INDEX "driver_otp_selection_token_hash_key" ON "driver_otp"("selection_token_hash");

-- AddForeignKey
ALTER TABLE "driver_device" ADD CONSTRAINT "driver_device_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────── entitlement: ฟีเจอร์ `driver_app` + add-on (docs/02 §3.3 "Driver app (ePOD บนมือถือ) 80 บาท/คนขับ active/เดือน") ─────────
-- ฟีเจอร์เปิด/ปิด · ทุกแพ็กเกจ = `addon` (docs/02 §3.3 ไม่กำหนด tier ขั้นต่ำ — ePOD พื้นฐาน `driver` ยังรวมใน Starter)
-- ไม่แสดงบนหน้าราคา/ตารางแพ็กเกจสาธารณะ (show_on_web = false) จนกว่างานราคา/นับคนขับ active (P2-ST2-T07, DR-18) เสร็จ
-- เพิ่มเซลล์ให้ทุก plan version (รวมที่ publish แล้ว) ในฐานะเจ้าของตาราง — แบบเดียวกับ 0216 (ยังไม่มีลูกค้าจริง — D-76)
INSERT INTO "feature" (key, category, name_th, name_en, type, unit, is_basic, sort_order, show_on_web) VALUES
  ('driver_app', 'ปฏิบัติการ', 'Driver app (ePOD บนมือถือ)', 'Driver app (mobile ePOD)', 'boolean', NULL, false, 35, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO "plan_entitlement" (plan_version_id, feature_key, mode, "limit")
  SELECT id, 'driver_app', 'addon', NULL
    FROM plan_version
   WHERE NOT EXISTS (SELECT 1 FROM plan_entitlement e WHERE e.plan_version_id = plan_version.id AND e.feature_key = 'driver_app');

-- ราคาต่อหน่วย = 80 บาท/คนขับ/เดือน · จำนวนที่ซื้อ = จำนวนคนขับ (ทีมงานตั้งจาก Console) · ทุกแพ็กเกจ (plan_codes ว่าง)
-- [OPEN — P2-ST2-T07 / DR-18] ราคา = ตาม docs/02 §3.3 ตรงตัว · การคิดตามคนขับ active จริงต่อเดือน (metered) ยังไม่ทำในงานนี้
INSERT INTO "add_on" ("code", "name_th", "name_en", "unit", "billing", "price", "feature_key", "feature_quantity", "plan_codes", "sort_order")
VALUES ('driver_app', 'Driver app (ePOD บนมือถือ)', 'Driver app (mobile ePOD)', 'ต่อคนขับ / เดือน', 'monthly', 80.00, 'driver_app', 1, ARRAY[]::TEXT[], 30)
ON CONFLICT ("code") DO NOTHING;

-- ───────── สิทธิ์ ─────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    -- driver_otp: ก่อนรู้บริษัท (เบอร์ข้ามบริษัท) — เข้าผ่าน client platform เท่านั้น
    EXECUTE 'REVOKE ALL ON driver_otp FROM tms_app';
    -- driver_device: ไม่มี hard delete
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_device FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_device FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driver_device');
