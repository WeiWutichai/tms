-- P1-ST4-T02 Console ลูกค้า (`ten`) drawer 8 แท็บ + การกระทำของทีมงาน (spec/01 §10.2 PLT-101–103, §11.4)
-- 1) tenant.version / version_by — optimistic lock ของ drawer (If-Match → 412 "ข้อมูลถูกเปลี่ยนโดย …")
-- 2) tenant.sales_owner_id — sales ผู้ดูแล (platform_user)
-- 3) tenant_discount — ส่วนลดที่ทีมงานให้ (มีผลในประมาณการค่าบริการ)
-- 4) entitlement_override_request — คำขอตั้ง/ลบสิทธิ์พิเศษจาก support/billing ที่ owner ต้องอนุมัติ
-- คอลัมน์ใหม่ของ tenant ไม่อยู่ใน column grants ของ tms_app (0011) → แอปลูกค้าแก้ไม่ได้

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "sales_owner_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "version_by" UUID;

-- CreateTable
CREATE TABLE "tenant_discount" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "from_period" CHAR(7) NOT NULL,
    "to_period" CHAR(7) NOT NULL,
    "months" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,

    CONSTRAINT "tenant_discount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tenant_discount_percent_chk" CHECK ("percent" > 0 AND "percent" <= 50),
    CONSTRAINT "tenant_discount_months_chk" CHECK ("months" BETWEEN 1 AND 12),
    CONSTRAINT "tenant_discount_period_chk" CHECK (
      "from_period" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND "to_period" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND "from_period" <= "to_period"),
    CONSTRAINT "tenant_discount_cancel_chk" CHECK (("cancelled_at" IS NULL) = ("cancelled_by" IS NULL))
);

-- CreateTable
CREATE TABLE "entitlement_override_request" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "feature_key" TEXT NOT NULL,
    "action" VARCHAR(8) NOT NULL,
    "mode" VARCHAR(10),
    "limit" INTEGER,
    "expires_at" TIMESTAMPTZ(6),
    "reason" TEXT NOT NULL,
    "requested_by" UUID NOT NULL,
    "approver_id" UUID NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'pending',
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entitlement_override_request_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "entitlement_override_request_action_chk" CHECK (
      ("action" = 'set' AND "mode" IN ('grant', 'revoke', 'set_limit')) OR ("action" = 'remove' AND "mode" IS NULL)),
    CONSTRAINT "entitlement_override_request_status_chk" CHECK ("status" IN ('pending', 'approved', 'rejected')),
    CONSTRAINT "entitlement_override_request_decided_chk" CHECK (
      ("status" = 'pending') = ("decided_at" IS NULL) AND ("decided_at" IS NULL) = ("decided_by" IS NULL))
);

-- CreateIndex
CREATE INDEX "tenant_discount_tenant_id_cancelled_at_idx" ON "tenant_discount"("tenant_id", "cancelled_at");
-- ส่วนลดที่ใช้อยู่ได้ทีละ 1 ต่อบริษัท (ให้ใหม่ = ยกเลิกอันเดิมใน transaction เดียวกัน)
CREATE UNIQUE INDEX "tenant_discount_one_active" ON "tenant_discount"("tenant_id") WHERE "cancelled_at" IS NULL;

-- CreateIndex
CREATE INDEX "entitlement_override_request_tenant_id_status_idx" ON "entitlement_override_request"("tenant_id", "status");
-- คำขอที่รออนุมัติได้ทีละ 1 ต่อฟีเจอร์ต่อบริษัท
CREATE UNIQUE INDEX "entitlement_override_request_one_pending" ON "entitlement_override_request"("tenant_id", "feature_key") WHERE "status" = 'pending';

-- AddForeignKey
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_sales_owner_id_fkey" FOREIGN KEY ("sales_owner_id") REFERENCES "platform_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_discount" ADD CONSTRAINT "tenant_discount_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entitlement_override_request" ADD CONSTRAINT "entitlement_override_request_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- สิทธิ์: แอปลูกค้าอ่านส่วนลดของตัวเองได้ (RLS — หน้าแพ็กเกจฝั่งลูกค้า P1-ST3-T03) แต่เขียนไม่ได้ · คำขอสิทธิ์พิเศษเป็นข้อมูลภายใน (Console เท่านั้น)
-- ไม่มี hard delete ทั้งสองตาราง
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON tenant_discount FROM tms_app';
    EXECUTE 'REVOKE ALL ON entitlement_override_request FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON tenant_discount, entitlement_override_request FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('tenant_discount');
SELECT tms_enable_tenant_rls('entitlement_override_request');
