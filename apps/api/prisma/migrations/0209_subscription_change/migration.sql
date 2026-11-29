-- P1-ST3-T05 เปลี่ยนแพ็กเกจ/ยกเลิก (spec/01 PLT-092, 093 · plan/13)
-- (1) subscription: ลูกค้าเลือกแพ็กเกจระหว่างทดลองใช้ (plan_selected_at — "active-pending-payment") +
--     คำขอยกเลิกเมื่อครบรอบ (เวลา + เหตุผลแบบตัวเลือก/ข้อความ — คู่กับ cancel_at_period_end เดิม)
-- (2) subscription_change: ประวัติการเปลี่ยนแพ็กเกจ/ยกเลิก (append-only) + ประมาณการแบ่งตามวันตอนอัปเกรด
--     เขียนผ่าน role platform เท่านั้น (แอปอ่านได้ของ tenant ตัวเอง — RLS)

ALTER TABLE "subscription" ADD COLUMN "plan_selected_at" TIMESTAMPTZ(6),
ADD COLUMN "cancel_requested_at" TIMESTAMPTZ(6),
ADD COLUMN "cancel_reason_code" VARCHAR(20),
ADD COLUMN "cancel_reason" TEXT;

ALTER TABLE "subscription" ADD CONSTRAINT "subscription_cancel_reason_code_check"
  CHECK ("cancel_reason_code" IS NULL OR "cancel_reason_code" IN ('price', 'features', 'other_system', 'closing', 'other'));

CREATE TABLE "subscription_change" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "from_plan_code" TEXT,
    "to_plan_code" TEXT,
    "from_plan_version_id" UUID,
    "to_plan_version_id" UUID,
    "effective_at" TIMESTAMPTZ(6) NOT NULL,
    "reason_code" VARCHAR(20),
    "reason" TEXT,
    "proration" JSONB,
    "actor_type" VARCHAR(16) NOT NULL,
    "actor_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_change_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "subscription_change_kind_check" CHECK ("kind" IN ('upgrade', 'downgrade', 'downgrade_cancelled', 'plan_selected', 'cancel_requested', 'cancel_undone', 'cancelled', 'next_plan_applied')),
    CONSTRAINT "subscription_change_actor_type_check" CHECK ("actor_type" IN ('tenant_user', 'platform_user', 'system')),
    -- ทุกการยกเลิก/ยกเลิกการยกเลิกมีเหตุผล (CLAUDE.md)
    CONSTRAINT "subscription_change_reason_check" CHECK ("kind" NOT IN ('cancel_requested', 'cancel_undone', 'cancelled') OR length(btrim(coalesce("reason", ''))) > 0)
);

CREATE INDEX "subscription_change_tenant_id_created_at_idx" ON "subscription_change"("tenant_id", "created_at");

ALTER TABLE "subscription_change" ADD CONSTRAINT "subscription_change_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON subscription_change FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON subscription_change FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('subscription_change');
