-- P1-ST4-T03 Console แพ็กเกจ: ตัวแก้ feature matrix + ย้ายลูกค้าเดิม (spec/01 §10.4 — PLT-060, 061, 108, 109)
-- 1) plan_version.plan_meta: ค่าของแพ็กเกจ (ชื่อ TH/EN, badge, แสดงบนเว็บ) ที่ร่างตั้งไว้ — preview หน้าราคาอ่านจากร่าง (PLT-108)
--    publish แล้วเขียนลง plan (แถว published คงค่าไว้เป็นประวัติ — trigger 0175 ห้ามแก้หลัง publish อยู่แล้ว)
-- 2) plan_migration: ย้ายลูกค้าเดิมจากเวอร์ชันหนึ่งไปอีกเวอร์ชัน ตั้งวันมีผล (ขึ้นราคา ≥ วันแจ้ง + planMigration.noticeDays — PLT-109)
--    ตารางของแพลตฟอร์ม (ไม่มี tenant_id → ไม่ใช้ RLS; role แอปไม่มีสิทธิ์) · ไม่ลบ: ยกเลิก = status cancelled + เหตุผล
--    ได้ทีละ 1 รายการที่รอมีผลต่อเวอร์ชันต้นทาง
-- ย้อนกลับ: DROP TABLE "plan_migration"; ALTER TABLE "plan_version" DROP COLUMN "plan_meta";

-- AlterTable
ALTER TABLE "plan_version" ADD COLUMN     "plan_meta" JSONB;
ALTER TABLE "plan_version" ADD CONSTRAINT "plan_version_plan_meta_check"
  CHECK ("plan_meta" IS NULL OR jsonb_typeof("plan_meta") = 'object');

-- CreateTable
CREATE TABLE "plan_migration" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "plan_code" TEXT NOT NULL,
    "from_plan_version_id" UUID NOT NULL,
    "to_plan_version_id" UUID NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "notified_at" TIMESTAMPTZ(6) NOT NULL,
    "price_increase" BOOLEAN NOT NULL,
    "notice_days" INTEGER NOT NULL,
    "message" TEXT,
    "reason" TEXT NOT NULL,
    "tenant_ids" UUID[] NOT NULL DEFAULT '{}',
    "status" VARCHAR(10) NOT NULL DEFAULT 'scheduled',
    "moved_count" INTEGER,
    "executed_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plan_migration_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "plan_migration_status_check" CHECK ("status" IN ('scheduled', 'executed', 'cancelled')),
    CONSTRAINT "plan_migration_versions_check" CHECK ("from_plan_version_id" <> "to_plan_version_id"),
    CONSTRAINT "plan_migration_notice_check" CHECK ("notice_days" >= 0),
    CONSTRAINT "plan_migration_reason_check" CHECK (char_length("reason") >= 10),
    CONSTRAINT "plan_migration_executed_check" CHECK ("status" <> 'executed' OR "executed_at" IS NOT NULL),
    CONSTRAINT "plan_migration_cancelled_check" CHECK (
      "status" <> 'cancelled' OR ("cancelled_at" IS NOT NULL AND char_length(coalesce("cancel_reason", '')) >= 10))
);

-- CreateIndex
CREATE INDEX "plan_migration_status_effective_from_idx" ON "plan_migration"("status", "effective_from");

-- CreateIndex
CREATE INDEX "plan_migration_from_plan_version_id_idx" ON "plan_migration"("from_plan_version_id");

-- รอมีผลได้ทีละ 1 รายการต่อเวอร์ชันต้นทาง (กันตั้งซ้อน/แข่งกัน)
CREATE UNIQUE INDEX "plan_migration_one_scheduled_key" ON "plan_migration"("from_plan_version_id") WHERE "status" = 'scheduled';

-- AddForeignKey
ALTER TABLE "plan_migration" ADD CONSTRAINT "plan_migration_from_plan_version_id_fkey" FOREIGN KEY ("from_plan_version_id") REFERENCES "plan_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_migration" ADD CONSTRAINT "plan_migration_to_plan_version_id_fkey" FOREIGN KEY ("to_plan_version_id") REFERENCES "plan_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    -- Console เท่านั้น (แอปลูกค้าไม่อ่าน/เขียน)
    EXECUTE 'REVOKE ALL ON plan_migration FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    -- ไม่มี hard delete (ยกเลิก = status cancelled)
    EXECUTE 'REVOKE DELETE, TRUNCATE ON plan_migration FROM tms_platform';
  END IF;
END $$;
