-- P2D-ST5-T06 น้ำมัน/ค่าใช้จ่ายเดินรถ หลังบ้าน (docs/01 §3.8 `fuel_log`, docs/04 B2 ส่วน 6 + E2 M8 + E2.3 · plan/14 P2D-ST5-T06 · DR-23)
-- (1) fuel_log ตาม docs/01 + เลขภายใน `log_no` (FX — ต้นแบบ v4 `fuel`) + สถานะตรวจ PENDING/APPROVED/REJECTED + เหตุผล + client_event_id (แอป M15)
--     [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T06] · เงิน numeric(14,2) · ไม่มีการลบ (REVOKE DELETE)
-- (2) vehicle_cost: หมวดเพิ่ม TOLL / FINE / PARKING (docs/01 §3.8 category) + 1 แถวต่อ fuel_log (partial unique — อนุมัติซ้ำไม่สร้างเพิ่ม)
-- (3) doc_type FX — ชุดเลขของ tenant เดิมสร้างตอนใช้ครั้งแรก / tenants:bootstrap (ensureDefaultSeries)
-- (4) สิทธิ์ fuel-logs:read|write|approve อยู่ใน SYSTEM_ROLES ของ @tms/domain — role ระบบของ tenant เดิมได้สิทธิ์จาก tenants:bootstrap

-- AlterEnum
ALTER TYPE "doc_type" ADD VALUE IF NOT EXISTS 'FX';

-- CreateTable
CREATE TABLE "fuel_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "log_no" TEXT NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID,
    "trip_id" UUID,
    "entry_type" TEXT NOT NULL,
    "filled_at" TIMESTAMPTZ(6) NOT NULL,
    "liters" DECIMAL(10,2),
    "price_per_liter" DECIMAL(10,2),
    "amount" DECIMAL(14,2) NOT NULL,
    "fuel_type" TEXT,
    "odometer_km" DECIMAL(10,1),
    "is_full_tank" BOOLEAN NOT NULL DEFAULT false,
    "station" TEXT,
    "station_lat" DECIMAL(9,6),
    "station_lng" DECIMAL(9,6),
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "import_batch_id" UUID,
    "external_ref" TEXT,
    "client_event_id" TEXT,
    "receipt_document_id" UUID,
    "cash_advance_id" UUID,
    "km_per_liter_calc" DECIMAL(8,2),
    "cycle_distance_km" DECIMAL(10,1),
    "cycle_liters" DECIMAL(10,2),
    "vehicle_avg_km_per_liter" DECIMAL(8,2),
    "anomaly_flag" BOOLEAN NOT NULL DEFAULT false,
    "anomaly_reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decided_by" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fuel_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_filled_at_id_idx" ON "fuel_log"("tenant_id", "filled_at", "id");

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_vehicle_id_filled_at_idx" ON "fuel_log"("tenant_id", "vehicle_id", "filled_at");

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_status_idx" ON "fuel_log"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_driver_id_idx" ON "fuel_log"("tenant_id", "driver_id");

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_cash_advance_id_idx" ON "fuel_log"("tenant_id", "cash_advance_id");

-- CreateIndex
CREATE INDEX "fuel_log_tenant_id_id_idx" ON "fuel_log"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fuel_log_tenant_id_log_no_key" ON "fuel_log"("tenant_id", "log_no");

-- CreateIndex
CREATE UNIQUE INDEX "fuel_log_tenant_id_source_external_ref_key" ON "fuel_log"("tenant_id", "source", "external_ref");

-- CreateIndex
CREATE UNIQUE INDEX "fuel_log_tenant_id_driver_id_client_event_id_key" ON "fuel_log"("tenant_id", "driver_id", "client_event_id");

-- AddForeignKey
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "driver"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_receipt_document_id_fkey" FOREIGN KEY ("receipt_document_id") REFERENCES "stored_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_cash_advance_id_fkey" FOREIGN KEY ("cash_advance_id") REFERENCES "cash_advance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_entry_type_check"
  CHECK ("entry_type" IN ('FUEL', 'TOLL', 'FINE', 'PARKING', 'OTHER'));
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_source_check"
  CHECK ("source" IN ('MANUAL', 'DRIVER_APP', 'DRIVER_LINK', 'FLEET_CARD_IMPORT', 'CASH_ADVANCE', 'GPS_SENSOR'));
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED'));
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_amount_check" CHECK ("amount" > 0);
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_liters_check" CHECK ("liters" IS NULL OR "liters" > 0);
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_price_check" CHECK ("price_per_liter" IS NULL OR "price_per_liter" > 0);
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_odometer_check" CHECK ("odometer_km" IS NULL OR "odometer_km" >= 0);
-- รายการที่ไม่ใช่น้ำมันใช้แค่ amount (docs/01)
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_fuel_fields_check"
  CHECK ("entry_type" = 'FUEL' OR ("liters" IS NULL AND "price_per_liter" IS NULL AND "fuel_type" IS NULL AND NOT "is_full_tank"));
-- ตัดสินแล้วต้องมีผู้ตัดสิน/เวลา/เหตุผล (ทุกการอนุมัติ/ตีกลับมีเหตุผล — CLAUDE.md)
ALTER TABLE "fuel_log" ADD CONSTRAINT "fuel_log_decision_check"
  CHECK ("status" = 'PENDING' OR ("decided_at" IS NOT NULL AND "decided_by" IS NOT NULL AND length(btrim(coalesce("decision_reason", ''))) >= 10));

-- vehicle_cost: หมวดตาม docs/01 §3.8 ที่ fuel_log ใช้ (TOLL / FINE / PARKING) — คงหมวดเดิมทั้งหมด
ALTER TABLE "vehicle_cost" DROP CONSTRAINT "vehicle_cost_category";
ALTER TABLE "vehicle_cost"
  ADD CONSTRAINT "vehicle_cost_category" CHECK ("category" IN ('DOCUMENT', 'DEPRECIATION', 'FUEL', 'REPAIR', 'INCIDENT', 'OTHER', 'TOLL', 'FINE', 'PARKING'));
-- ต้นทุนรถจากบันทึกน้ำมัน 1 แถวต่อรายการ (ledger append-only — อนุมัติซ้ำ/พร้อมกันไม่ลงซ้ำ)
CREATE UNIQUE INDEX "vehicle_cost_fuel_log_once" ON "vehicle_cost"("tenant_id", "source_type", "source_id")
  WHERE "source_type" = 'fuel_log';

-- ไม่มีการลบ (ตีกลับ = สถานะ + เหตุผล)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON fuel_log FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('fuel_log');

-- audit ของบันทึกน้ำมัน (fuel_log) = ต้นทุนรถ + การตรวจ/ตีกลับมีเหตุผล → ไม่ลบตามระยะเก็บ (เพิ่ม fuel_log ในรายการกัน — AUDIT_PROTECTED_ENTITY_TYPES)
CREATE OR REPLACE FUNCTION tms_audit_retention_purge(p_tenant uuid, p_limit integer) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  protected text[] := ARRAY[
    'audit_log', 'retention',
    'tenant', 'tenant_setting', 'company', 'legal_entity', 'branch', 'document_sequence', 'document_series',
    'customer', 'customer_site', 'carrier', 'service_item',
    'rate_card', 'rate_card_accessorial', 'rate_card_line',
    'sales_order', 'sales_order_line', 'sales_order_charge', 'sales_order_stop', 'order_charge',
    'delivery_order', 'delivery_order_line', 'delivery_order_pod', 'do_surcharge', 'field_charge',
    'trip', 'trip_stop', 'trip_cost', 'subcon_offer', 'stop_event',
    'vehicle', 'vehicle_cost', 'fuel_log', 'depreciation',
    'sales_document', 'invoice', 'tax_invoice', 'receipt', 'credit_note', 'debit_note', 'billing_note',
    'payment', 'wht_certificate', 'settlement', 'settlement_line', 'carrier_settlement', 'advance', 'cod', 'expense',
    'platform_invoice', 'platform_payment', 'etax_submission',
    'stored_document'
  ];
  v_years integer;
  v_raw jsonb;
  v_cutoff timestamptz;
  v_n integer;
  v_prev_tenant text := pg_catalog.current_setting('app.tenant_id', true);
BEGIN
  IF p_tenant IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'tms_audit_retention_purge: invalid arguments' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- FORCE RLS: เจ้าของตารางก็ต้องตั้ง tenant (กรณีเจ้าของไม่ใช่ superuser ใน production)
  PERFORM pg_catalog.set_config('app.tenant_id', p_tenant::text, true);
  SELECT value INTO v_raw FROM public.tenant_setting WHERE tenant_id = p_tenant AND key = 'retention.auditLogYears';
  IF v_raw IS NOT NULL AND pg_catalog.jsonb_typeof(v_raw) = 'number' THEN
    v_years := pg_catalog.floor((v_raw #>> '{}')::numeric)::integer;
  END IF;
  v_years := greatest(5, coalesce(v_years, 5));
  v_cutoff := pg_catalog.now() - pg_catalog.make_interval(years => v_years);
  PERFORM pg_catalog.set_config('tms.audit_retention_purge', 'on', true);
  WITH d AS (
    DELETE FROM public.audit_log
     WHERE id IN (SELECT id FROM public.audit_log
                   WHERE tenant_id = p_tenant AND at < v_cutoff
                     AND pg_catalog.lower(entity_type) <> ALL (protected)
                   ORDER BY at LIMIT p_limit)
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_n FROM d;
  PERFORM pg_catalog.set_config('tms.audit_retention_purge', 'off', true);
  IF v_n > 0 THEN
    INSERT INTO public.audit_log (id, tenant_id, actor_id, action, entity_type, entity_id, after, reason)
    VALUES (pg_catalog.gen_random_uuid(), p_tenant, 'system:retention', 'retention.purged', 'retention', 'audit_log',
            pg_catalog.jsonb_build_object('count', v_n, 'olderThan', v_cutoff, 'years', v_years),
            'ลบตามระยะเก็บ audit log (ST9-T14)');
  END IF;
  PERFORM pg_catalog.set_config('app.tenant_id', coalesce(v_prev_tenant, ''), true);
  RETURN v_n;
END
$$;
