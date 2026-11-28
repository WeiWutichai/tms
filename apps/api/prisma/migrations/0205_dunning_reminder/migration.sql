-- P1-ST3-T06 dunning: บันทึกการเตือนค้างชำระค่าบริการ (อีเมล + ในแอป) ตาม `dunning.reminderDays` (spec/01 §9, §10.6 · D-45)
-- 1 แถว = เตือน 1 ครั้งของ tenant ในช่วงค้างชำระหนึ่งช่วง (since = วัน 0 ของ dunning ตามใบค้างที่เก่าสุด = invoice_id)
-- auto: ขั้นตามตาราง ส่งได้ครั้งเดียวต่อช่วงค้างชำระ (tenant × วัน 0) × วันในตาราง (unique) — ชำระใบหลักทีละใบไม่ส่งขั้นเดิมซ้ำ · manual: ปุ่ม "ส่งเตือน" ใน Console (เหตุผล ≥ 10 ตัว + ผู้ส่ง)
-- เขียนผ่าน role platform เท่านั้น (แอปอ่านได้ของ tenant ตัวเอง — RLS) · append-only (ไม่มี UPDATE/DELETE)
CREATE TABLE "dunning_reminder" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "since" DATE NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "stage" VARCHAR(24) NOT NULL,
    "day_offset" SMALLINT NOT NULL,
    "invoice_count" INTEGER NOT NULL,
    "outstanding" DECIMAL(14,2) NOT NULL,
    "recipients" INTEGER NOT NULL,
    "reason" TEXT,
    "sent_by" UUID,
    "sent_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dunning_reminder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dunning_reminder_kind_check" CHECK ("kind" IN ('auto', 'manual')),
    CONSTRAINT "dunning_reminder_stage_check" CHECK ("stage" IN ('pending_verification', 'trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled')),
    CONSTRAINT "dunning_reminder_values_check" CHECK ("day_offset" >= 0 AND "invoice_count" > 0 AND "outstanding" > 0 AND "recipients" >= 0),
    CONSTRAINT "dunning_reminder_manual_check" CHECK (
      ("kind" = 'manual') = ("sent_by" IS NOT NULL) AND
      ("kind" <> 'manual' OR length(btrim(coalesce("reason", ''))) >= 10))
);

-- ขั้นอัตโนมัติส่งครั้งเดียวต่อช่วงค้างชำระ × วันในตาราง (cron รันซ้ำ/พร้อมกันหลาย process = ON CONFLICT DO NOTHING)
CREATE UNIQUE INDEX "dunning_reminder_auto_key" ON "dunning_reminder"("tenant_id", "since", "day_offset") WHERE "kind" = 'auto';
CREATE INDEX "dunning_reminder_tenant_id_since_idx" ON "dunning_reminder"("tenant_id", "since");

ALTER TABLE "dunning_reminder" ADD CONSTRAINT "dunning_reminder_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT;
ALTER TABLE "dunning_reminder" ADD CONSTRAINT "dunning_reminder_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "platform_invoice"("id") ON DELETE RESTRICT;
ALTER TABLE "dunning_reminder" ADD CONSTRAINT "dunning_reminder_sent_by_fkey" FOREIGN KEY ("sent_by") REFERENCES "platform_user"("id") ON DELETE RESTRICT;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON dunning_reminder FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE ON dunning_reminder FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('dunning_reminder');
