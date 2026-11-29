-- P1-ST4-T04 Add-on และคูปอง (spec/01 §10.5 PLT-110/111 · docs/02 §3.1 · ต้นแบบ Platform Console `add`)
-- add_on / coupon = ตารางของแพลตฟอร์ม (ไม่มี tenant_id) · subscription_add_on / subscription_coupon = tenant_id + RLS
-- ไม่มี hard delete ทุกตาราง · เงิน numeric(14,2)

-- CreateTable
CREATE TABLE "add_on" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(40) NOT NULL,
    "name_th" TEXT NOT NULL,
    "name_en" TEXT,
    "unit" TEXT NOT NULL,
    "billing" VARCHAR(10) NOT NULL,
    "price" DECIMAL(14,2) NOT NULL,
    "feature_key" TEXT,
    "feature_quantity" INTEGER NOT NULL DEFAULT 1,
    "plan_codes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "add_on_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "add_on_billing_chk" CHECK ("billing" IN ('monthly', 'one_time')),
    CONSTRAINT "add_on_status_chk" CHECK ("status" IN ('active', 'retired')),
    CONSTRAINT "add_on_price_chk" CHECK ("price" >= 0),
    CONSTRAINT "add_on_feature_quantity_chk" CHECK ("feature_quantity" >= 1),
    CONSTRAINT "add_on_code_chk" CHECK ("code" ~ '^[a-z0-9_]{2,40}$')
);

-- CreateTable
CREATE TABLE "subscription_add_on" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "add_on_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "price_snapshot" DECIMAL(14,2) NOT NULL,
    "billing" VARCHAR(10) NOT NULL,
    "start_at" TIMESTAMPTZ(6) NOT NULL,
    "period" CHAR(7) NOT NULL,
    "end_at" TIMESTAMPTZ(6),
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "ended_by" UUID,
    "end_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_add_on_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_add_on_billing_chk" CHECK ("billing" IN ('monthly', 'one_time')),
    CONSTRAINT "subscription_add_on_quantity_chk" CHECK ("quantity" BETWEEN 1 AND 1000),
    CONSTRAINT "subscription_add_on_price_chk" CHECK ("price_snapshot" >= 0),
    CONSTRAINT "subscription_add_on_end_chk" CHECK (
      ("end_at" IS NULL) = ("ended_by" IS NULL) AND ("end_at" IS NULL OR "end_at" >= "start_at"))
);

-- CreateTable
CREATE TABLE "coupon" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(32) NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "cycles" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(6),
    "max_uses" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "plan_codes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" VARCHAR(10) NOT NULL DEFAULT 'active',
    "disabled_at" TIMESTAMPTZ(6),
    "disabled_by" UUID,
    "disable_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coupon_code_chk" CHECK ("code" ~ '^[A-Z0-9_-]{3,32}$'),
    CONSTRAINT "coupon_kind_chk" CHECK ("kind" IN ('percent', 'amount')),
    CONSTRAINT "coupon_value_chk" CHECK ("value" > 0 AND ("kind" <> 'percent' OR "value" <= 100)),
    CONSTRAINT "coupon_cycles_chk" CHECK ("cycles" BETWEEN 1 AND 36),
    CONSTRAINT "coupon_uses_chk" CHECK (
      "used_count" >= 0 AND ("max_uses" IS NULL OR ("max_uses" >= 1 AND "used_count" <= "max_uses"))),
    CONSTRAINT "coupon_status_chk" CHECK ("status" IN ('active', 'disabled')),
    CONSTRAINT "coupon_disabled_chk" CHECK (("status" = 'disabled') = ("disabled_at" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "subscription_coupon" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "value" DECIMAL(14,2) NOT NULL,
    "cycles" INTEGER NOT NULL,
    "from_period" CHAR(7),
    "to_period" CHAR(7),
    "status" VARCHAR(10) NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "end_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_coupon_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_coupon_kind_chk" CHECK ("kind" IN ('percent', 'amount')),
    CONSTRAINT "subscription_coupon_status_chk" CHECK ("status" IN ('pending', 'active', 'rejected', 'withdrawn', 'cancelled', 'ended')),
    -- มีผลแล้ว (active/ended/cancelled) ต้องมีช่วงเดือน · pending/rejected/withdrawn (ผู้ขอถอนคำขอ) ยังไม่มี
    CONSTRAINT "subscription_coupon_period_chk" CHECK (
      ("status" IN ('pending', 'rejected', 'withdrawn')) = ("from_period" IS NULL) AND ("from_period" IS NULL) = ("to_period" IS NULL)),
    CONSTRAINT "subscription_coupon_decided_chk" CHECK (("decided_at" IS NULL) = ("decided_by" IS NULL))
);

-- CreateIndex
CREATE UNIQUE INDEX "add_on_code_key" ON "add_on"("code");
CREATE INDEX "subscription_add_on_tenant_id_end_at_idx" ON "subscription_add_on"("tenant_id", "end_at");
CREATE INDEX "subscription_add_on_add_on_id_idx" ON "subscription_add_on"("add_on_id");
-- add-on รายเดือนที่ยังมีผล: 1 แถวต่อ add-on ต่อบริษัท (เปลี่ยนจำนวน = ยกเลิกแล้วเพิ่มใหม่)
CREATE UNIQUE INDEX "subscription_add_on_one_active" ON "subscription_add_on"("tenant_id", "add_on_id")
  WHERE "end_at" IS NULL AND "billing" = 'monthly';
CREATE UNIQUE INDEX "coupon_code_key" ON "coupon"("code");
CREATE INDEX "subscription_coupon_tenant_id_status_idx" ON "subscription_coupon"("tenant_id", "status");
CREATE INDEX "subscription_coupon_coupon_id_idx" ON "subscription_coupon"("coupon_id");
-- PLT-111 คูปอง 1 ใบต่อ subscription (ที่รออนุมัติหรือมีผลอยู่)
CREATE UNIQUE INDEX "subscription_coupon_one_open" ON "subscription_coupon"("subscription_id")
  WHERE "status" IN ('pending', 'active');

-- AddForeignKey
ALTER TABLE "add_on" ADD CONSTRAINT "add_on_feature_key_fkey" FOREIGN KEY ("feature_key") REFERENCES "feature"("key") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "subscription_add_on" ADD CONSTRAINT "subscription_add_on_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_add_on" ADD CONSTRAINT "subscription_add_on_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_add_on" ADD CONSTRAINT "subscription_add_on_add_on_id_fkey" FOREIGN KEY ("add_on_id") REFERENCES "add_on"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "subscription_coupon" ADD CONSTRAINT "subscription_coupon_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_coupon" ADD CONSTRAINT "subscription_coupon_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "subscription_coupon" ADD CONSTRAINT "subscription_coupon_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupon"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- featureKey ของ add-on แก้ไม่ได้หลังสร้าง (สิทธิ์ของลูกค้าที่ซื้อไปแล้วต้องไม่เปลี่ยนตาม)
CREATE OR REPLACE FUNCTION tms_add_on_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.feature_key IS DISTINCT FROM OLD.feature_key OR NEW.feature_quantity <> OLD.feature_quantity
     OR NEW.code <> OLD.code OR NEW.billing <> OLD.billing THEN
    RAISE EXCEPTION 'add_on code/billing/feature are immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER add_on_guard BEFORE UPDATE ON "add_on" FOR EACH ROW EXECUTE FUNCTION tms_add_on_guard();

-- ราคาตั้งต้นตาม docs/02 §3.1 (API connector — โปรแกรมบัญชี cloud: 2,000/เดือน/connector · setup 5,000 · tier ต่ำสุด Growth)
INSERT INTO "add_on" ("code", "name_th", "name_en", "unit", "billing", "price", "feature_key", "feature_quantity", "plan_codes", "sort_order")
VALUES
  ('accounting_connector', 'Connector บัญชีเพิ่ม', 'Extra accounting connector', 'ต่อตัว / เดือน', 'monthly', 2000.00, 'conn', 1, ARRAY['std', 'biz', 'ent'], 10),
  ('accounting_connector_setup', 'Setup connector บัญชี', 'Accounting connector setup', 'ครั้งเดียว', 'one_time', 5000.00, NULL, 1, ARRAY['std', 'biz', 'ent'], 20);

-- สิทธิ์: แอปลูกค้าอ่าน add-on/ที่ซื้อ/คูปองที่ใช้ของตัวเองได้ (หน้าแพ็กเกจฝั่งลูกค้า) แต่เขียนไม่ได้ · แคตตาล็อกคูปองเป็นข้อมูลภายใน
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON add_on, subscription_add_on, subscription_coupon FROM tms_app';
    EXECUTE 'REVOKE ALL ON coupon FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON add_on, subscription_add_on, coupon, subscription_coupon FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('subscription_add_on');
SELECT tms_enable_tenant_rls('subscription_coupon');
