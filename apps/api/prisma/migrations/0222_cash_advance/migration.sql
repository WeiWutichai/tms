-- P2D-ST5-T04 เงินเบิกคนขับ (docs/04 F7 Cash advance, E2 M8, E2.3 F7 · plan/14 P2D-ST5-T04 · DR-23)
-- (1) cash_advance + การจ่าย/รับคืน (cash_advance_movement) + ค่าใช้จ่ายที่เคลียร์ (cash_advance_expense) + ประวัติอนุมัติ/ตีกลับ (cash_advance_review)
--     docs/01 ไม่มีตาราง cash_advance (มีแค่ fuel_log.cash_advance_id) → ออกแบบขั้นต่ำ [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3]
--     ยอดคงเหลือ = รับ − เคลียร์แล้ว − คืน คำนวณใน @tms/domain (ไม่เก็บซ้ำ) · เงิน numeric(14,2) · ไม่มีการลบ (REVOKE DELETE)
-- (2) doc_type ADV — เลขเงินเบิก (ADV-2611-0021 ตามต้นแบบ) · ชุดเลขของ tenant เดิมสร้างจาก tenants:bootstrap (ensureDefaultSeries)
-- (3) สิทธิ์ cash-advances:read|write|approve อยู่ใน SYSTEM_ROLES ของ @tms/domain — role ระบบของ tenant เดิมได้สิทธิ์จาก tenants:bootstrap

-- CreateEnum
CREATE TYPE "cash_advance_status" AS ENUM ('PAID', 'CLEARING', 'SUBMITTED', 'CLEARED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "doc_type" ADD VALUE IF NOT EXISTS 'ADV';

-- CreateTable
CREATE TABLE "cash_advance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "advance_no" TEXT NOT NULL,
    "driver_id" UUID NOT NULL,
    "driver_name_snapshot" TEXT NOT NULL,
    "trip_id" UUID,
    "trip_no_snapshot" TEXT,
    "advance_date" DATE NOT NULL,
    "purpose" TEXT,
    "status" "cash_advance_status" NOT NULL DEFAULT 'PAID',
    "submitted_by" TEXT,
    "submitted_at" TIMESTAMPTZ(6),
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "cancelled_by" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_advance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_advance_movement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cash_advance_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" TEXT NOT NULL,
    "paid_at" TIMESTAMPTZ(6) NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_advance_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_advance_expense" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cash_advance_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "source_ref_id" UUID,
    "receipt_document_id" UUID,
    "note" TEXT,
    "voided_by" TEXT,
    "voided_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,
    "decision_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_advance_expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_advance_review" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cash_advance_id" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "decided_by" TEXT NOT NULL,
    "decided_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_advance_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cash_advance_tenant_id_status_advance_date_idx" ON "cash_advance"("tenant_id", "status", "advance_date");

-- CreateIndex
CREATE INDEX "cash_advance_tenant_id_driver_id_idx" ON "cash_advance"("tenant_id", "driver_id");

-- CreateIndex
CREATE INDEX "cash_advance_tenant_id_trip_id_idx" ON "cash_advance"("tenant_id", "trip_id");

-- CreateIndex
CREATE INDEX "cash_advance_tenant_id_id_idx" ON "cash_advance"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_advance_tenant_id_advance_no_key" ON "cash_advance"("tenant_id", "advance_no");

-- CreateIndex
CREATE INDEX "cash_advance_movement_tenant_id_cash_advance_id_idx" ON "cash_advance_movement"("tenant_id", "cash_advance_id");

-- CreateIndex
CREATE INDEX "cash_advance_movement_tenant_id_id_idx" ON "cash_advance_movement"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_advance_expense_receipt_document_id_key" ON "cash_advance_expense"("receipt_document_id");

-- CreateIndex
CREATE INDEX "cash_advance_expense_tenant_id_cash_advance_id_idx" ON "cash_advance_expense"("tenant_id", "cash_advance_id");

-- CreateIndex
CREATE INDEX "cash_advance_expense_tenant_id_id_idx" ON "cash_advance_expense"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cash_advance_expense_tenant_id_source_source_ref_id_key" ON "cash_advance_expense"("tenant_id", "source", "source_ref_id");

-- CreateIndex
CREATE INDEX "cash_advance_review_tenant_id_cash_advance_id_idx" ON "cash_advance_review"("tenant_id", "cash_advance_id");

-- CreateIndex
CREATE INDEX "cash_advance_review_tenant_id_id_idx" ON "cash_advance_review"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "cash_advance" ADD CONSTRAINT "cash_advance_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_advance" ADD CONSTRAINT "cash_advance_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_cash_advance_id_fkey" FOREIGN KEY ("cash_advance_id") REFERENCES "cash_advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_cash_advance_id_fkey" FOREIGN KEY ("cash_advance_id") REFERENCES "cash_advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_receipt_document_id_fkey" FOREIGN KEY ("receipt_document_id") REFERENCES "stored_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_advance_review" ADD CONSTRAINT "cash_advance_review_cash_advance_id_fkey" FOREIGN KEY ("cash_advance_id") REFERENCES "cash_advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- tenant FK (แบบตารางอื่น)
ALTER TABLE "cash_advance" ADD CONSTRAINT "cash_advance_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cash_advance_review" ADD CONSTRAINT "cash_advance_review_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ค่าที่รับได้ (เงินเป็นบวกเสมอ — ทิศทางอยู่ที่ kind)
ALTER TABLE "cash_advance" ADD CONSTRAINT "cash_advance_no_check" CHECK (length(btrim("advance_no")) > 0);
ALTER TABLE "cash_advance" ADD CONSTRAINT "cash_advance_cancel_reason_check"
  CHECK ("status" <> 'CANCELLED' OR (length(btrim(coalesce("cancel_reason", ''))) >= 10 AND "cancelled_at" IS NOT NULL));
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_kind_check" CHECK ("kind" IN ('PAYOUT', 'REFUND'));
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_method_check" CHECK ("method" IN ('CASH', 'TRANSFER'));
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_source_check" CHECK ("source" IN ('MANUAL', 'DRIVER_APP'));
ALTER TABLE "cash_advance_movement" ADD CONSTRAINT "cash_advance_movement_amount_check" CHECK ("amount" > 0);
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_category_check"
  CHECK ("category" IN ('FUEL', 'TOLL', 'PARKING', 'FINE', 'ALLOWANCE', 'OTHER'));
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_status_check"
  CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'VOIDED'));
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_source_check"
  CHECK ("source" IN ('MANUAL', 'FUEL_LOG', 'DRIVER_APP'));
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_amount_check" CHECK ("amount" > 0);
ALTER TABLE "cash_advance_expense" ADD CONSTRAINT "cash_advance_expense_ref_check"
  CHECK (("source" = 'MANUAL') = ("source_ref_id" IS NULL));
ALTER TABLE "cash_advance_review" ADD CONSTRAINT "cash_advance_review_decision_check" CHECK ("decision" IN ('APPROVE', 'RETURN'));
ALTER TABLE "cash_advance_review" ADD CONSTRAINT "cash_advance_review_reason_check" CHECK (length(btrim("reason")) >= 10);

-- ไม่มีการลบ (ยกเลิก = สถานะ + เหตุผล · ค่าใช้จ่ายที่ถูกแทนที่ = VOIDED) · การเงินเข้า/ออกและประวัติอนุมัติ = append-only
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON cash_advance, cash_advance_movement, cash_advance_expense, cash_advance_review FROM tms_app';
    EXECUTE 'REVOKE UPDATE ON cash_advance_movement, cash_advance_review FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('cash_advance');
SELECT tms_enable_tenant_rls('cash_advance_movement');
SELECT tms_enable_tenant_rls('cash_advance_expense');
SELECT tms_enable_tenant_rls('cash_advance_review');
