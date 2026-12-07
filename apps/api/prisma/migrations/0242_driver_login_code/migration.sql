-- D-85 (PO 7 ธ.ค. 2569) คนขับเข้าแอปด้วย QR ที่บริษัทออกให้ (plan/05 D-85 · spec/04 §8)
-- driver_login_code = ตารางของ tenant (RLS) เก็บเฉพาะ hash · driver_device.login_method: แถวเดิม = OTP (วันจำคงที่เหมือนเดิม)

CREATE TYPE "driver_login_method" AS ENUM ('OTP', 'QR');

ALTER TABLE "driver_device" ADD COLUMN "login_method" "driver_login_method" NOT NULL DEFAULT 'OTP';

CREATE TABLE "driver_login_code" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "device_id" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "issued_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "driver_login_code_pkey" PRIMARY KEY ("id"),
    -- sha256 / HMAC base64url เท่านั้น (กันเก็บ token หรือรหัสดิบ)
    CONSTRAINT "driver_login_code_hash_chk" CHECK (
      "token_hash" ~ '^[A-Za-z0-9_-]{43}$' AND "code_hash" ~ '^[A-Za-z0-9_-]{43}$'),
    CONSTRAINT "driver_login_code_used_chk" CHECK (
      ("used_at" IS NULL OR "cancelled_at" IS NULL) AND ("device_id" IS NULL OR "used_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "driver_login_code_token_hash_key" ON "driver_login_code"("token_hash");
CREATE INDEX "driver_login_code_tenant_id_driver_id_created_at_idx" ON "driver_login_code"("tenant_id", "driver_id", "created_at");
-- ใบที่ยังค้าง: รหัส 8 หลักไม่ซ้ำกันทั้งระบบ (ใช้หาใบ) · ใบเดียวต่อคนขับ
CREATE UNIQUE INDEX "driver_login_code_open_code" ON "driver_login_code"("code_hash")
  WHERE "used_at" IS NULL AND "cancelled_at" IS NULL;
CREATE UNIQUE INDEX "driver_login_code_open_driver" ON "driver_login_code"("driver_id")
  WHERE "used_at" IS NULL AND "cancelled_at" IS NULL;

ALTER TABLE "driver_login_code" ADD CONSTRAINT "driver_login_code_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_login_code" ADD CONSTRAINT "driver_login_code_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "driver_device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "driver_login_code" ADD CONSTRAINT "driver_login_code_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- role แอปลบไม่ได้ (งานบำรุงรักษาลบใบที่หมดอายุนานแล้วด้วย client platform)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON driver_login_code FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('driver_login_code');
