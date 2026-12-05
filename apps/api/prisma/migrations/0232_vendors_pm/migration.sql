-- ผู้ขาย / อู่ซ่อม + แผนซ่อมบำรุงตามระยะ (PM) — PLAN §11.1 (PO 5 ธ.ค. 2569 "ทำให้จบ")
-- docs/01 §3.8 `vendor` (อ้างจาก work_order.vendor_id) · `maintenance_plan` · `maintenance_schedule` · `work_order.maintenance_schedule_id`
-- docs/04 B2 ข้อ 3 (PM) + ข้อ 4 (อู่ภายใน/ภายนอก vendor) · spec/02 §7 · spec/06 FLT-D
-- expand-only: work_order.workshop_name เดิมคงไว้ (ใบเก่าที่พิมพ์ชื่ออู่เองยังอ่านได้) · ใบใหม่ = vendor_id + snapshot ชื่อ
-- ไม่มี hard delete (ปิดใช้พร้อมเหตุผล) · AP/หัก ณ ที่จ่ายค่าซ่อมยังไม่ทำ (Q-A13 / FLT-Q2 OPEN)

-- AlterTable
ALTER TABLE "work_order" ADD COLUMN     "maintenance_schedule_id" UUID,
ADD COLUMN     "vendor_id" UUID;

-- CreateTable
CREATE TABLE "vendor" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tax_id" TEXT,
    "branch_code" TEXT,
    "kinds" TEXT[],
    "credit_term_days" INTEGER NOT NULL DEFAULT 30,
    "price_note" TEXT,
    "status" "active_status" NOT NULL DEFAULT 'ACTIVE',
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_plan" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "vehicle_type_id" UUID,
    "interval_km" INTEGER,
    "interval_days" INTEGER,
    "lead_km" INTEGER NOT NULL DEFAULT 1000,
    "lead_days" INTEGER NOT NULL DEFAULT 7,
    "estimated_cost" DECIMAL(14,2),
    "status" "active_status" NOT NULL DEFAULT 'ACTIVE',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "maintenance_schedule" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "maintenance_plan_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "last_done_km" DECIMAL(10,1),
    "last_done_at" TIMESTAMPTZ(6),
    "due_km" DECIMAL(10,1),
    "due_date" DATE,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "work_order_id" UUID,
    "done_km" DECIMAL(10,1),
    "done_at" TIMESTAMPTZ(6),
    "skipped_reason" TEXT,
    "created_by" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_tenant_id_updated_at_id_idx" ON "vendor"("tenant_id", "updated_at", "id");

-- CreateIndex
CREATE INDEX "vendor_tenant_id_id_idx" ON "vendor"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_tenant_id_code_key" ON "vendor"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "maintenance_plan_tenant_id_vehicle_type_id_sort_order_idx" ON "maintenance_plan"("tenant_id", "vehicle_type_id", "sort_order");

-- CreateIndex
CREATE INDEX "maintenance_plan_tenant_id_id_idx" ON "maintenance_plan"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "maintenance_schedule_tenant_id_vehicle_id_maintenance_plan__idx" ON "maintenance_schedule"("tenant_id", "vehicle_id", "maintenance_plan_id", "status");

-- CreateIndex
CREATE INDEX "maintenance_schedule_tenant_id_work_order_id_idx" ON "maintenance_schedule"("tenant_id", "work_order_id");

-- CreateIndex
CREATE INDEX "maintenance_schedule_tenant_id_id_idx" ON "maintenance_schedule"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "work_order_tenant_id_vendor_id_idx" ON "work_order"("tenant_id", "vendor_id");

-- AddForeignKey
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_maintenance_schedule_id_fkey" FOREIGN KEY ("maintenance_schedule_id") REFERENCES "maintenance_schedule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_plan" ADD CONSTRAINT "maintenance_plan_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_schedule" ADD CONSTRAINT "maintenance_schedule_maintenance_plan_id_fkey" FOREIGN KEY ("maintenance_plan_id") REFERENCES "maintenance_plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_schedule" ADD CONSTRAINT "maintenance_schedule_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_schedule" ADD CONSTRAINT "maintenance_schedule_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────── กฎข้อมูล ─────────
ALTER TABLE "vendor" ALTER COLUMN "kinds" SET NOT NULL;
ALTER TABLE "vendor" ADD CONSTRAINT "vendor_kinds_chk" CHECK (
  cardinality("kinds") >= 1
  AND "kinds" <@ ARRAY['GARAGE', 'TYRE_SHOP', 'PARTS_SHOP', 'FUEL_STATION', 'INSURER', 'TOWING', 'OTHER']::TEXT[]);
ALTER TABLE "vendor" ADD CONSTRAINT "vendor_credit_chk" CHECK ("credit_term_days" BETWEEN 0 AND 180);
ALTER TABLE "vendor" ADD CONSTRAINT "vendor_tax_chk" CHECK (
  ("tax_id" IS NULL AND "branch_code" IS NULL)
  OR ("tax_id" ~ '^[0-9]{13}$' AND "branch_code" ~ '^[0-9]{5}$'));
-- ชื่อห้ามซ้ำ (ต้นแบบ cfVend "มีผู้ขายชื่อนี้แล้ว") · เลขผู้เสียภาษี + สาขา ห้ามซ้ำในกลุ่มผู้ขาย (spec/02 §7 MD-020)
CREATE UNIQUE INDEX "vendor_tenant_name_uq" ON "vendor"("tenant_id", lower("name"));
CREATE UNIQUE INDEX "vendor_tenant_tax_branch_uq" ON "vendor"("tenant_id", "tax_id", "branch_code")
  WHERE "tax_id" IS NOT NULL;

ALTER TABLE "maintenance_plan" ADD CONSTRAINT "maintenance_plan_interval_chk" CHECK (
  ("interval_km" IS NOT NULL OR "interval_days" IS NOT NULL)
  AND ("interval_km" IS NULL OR "interval_km" BETWEEN 500 AND 500000)
  AND ("interval_days" IS NULL OR "interval_days" BETWEEN 7 AND 1825));
ALTER TABLE "maintenance_plan" ADD CONSTRAINT "maintenance_plan_lead_chk" CHECK (
  "lead_km" BETWEEN 0 AND 100000 AND "lead_days" BETWEEN 0 AND 365);
ALTER TABLE "maintenance_plan" ADD CONSTRAINT "maintenance_plan_cost_chk" CHECK (
  "estimated_cost" IS NULL OR "estimated_cost" >= 0);
-- ชื่องานห้ามซ้ำในประเภทรถเดียวกัน (ที่ยังใช้งาน)
CREATE UNIQUE INDEX "maintenance_plan_type_name_uq" ON "maintenance_plan"(
  "tenant_id", COALESCE("vehicle_type_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("name"))
  WHERE "status" = 'ACTIVE';

ALTER TABLE "maintenance_schedule" ADD CONSTRAINT "maintenance_schedule_status_chk" CHECK (
  "status" IN ('PENDING', 'DONE', 'SKIPPED'));
-- docs/01 §3.8 "unique(vehicle_id, maintenance_plan_id) where status = PENDING"
CREATE UNIQUE INDEX "maintenance_schedule_pending_uq" ON "maintenance_schedule"("vehicle_id", "maintenance_plan_id")
  WHERE "status" = 'PENDING';

-- ไม่มี hard delete
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON vendor FROM tms_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON maintenance_plan FROM tms_app';
    EXECUTE 'REVOKE DELETE, TRUNCATE ON maintenance_schedule FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('vendor');
SELECT tms_enable_tenant_rls('maintenance_plan');
SELECT tms_enable_tenant_rls('maintenance_schedule');
