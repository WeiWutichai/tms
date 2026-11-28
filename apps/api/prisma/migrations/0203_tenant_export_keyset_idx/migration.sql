-- P1-ST3-T07 ส่งออกข้อมูลทั้งบริษัท: keyset (tenant_id, id) ของตารางที่ใหญ่ — อ่านทีละรอบตาม id ภายใน tenant
CREATE INDEX IF NOT EXISTS "delivery_order_tenant_id_id_idx" ON "delivery_order"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "delivery_order_line_tenant_id_id_idx" ON "delivery_order_line"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "doc_status_history_tenant_id_id_idx" ON "doc_status_history"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "invoice_tenant_id_id_idx" ON "invoice"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "invoice_line_tenant_id_id_idx" ON "invoice_line"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "payment_allocation_tenant_id_id_idx" ON "payment_allocation"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "revenue_line_tenant_id_id_idx" ON "revenue_line"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "sales_order_tenant_id_id_idx" ON "sales_order"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "sales_order_charge_tenant_id_id_idx" ON "sales_order_charge"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "sales_order_line_tenant_id_id_idx" ON "sales_order_line"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "sales_order_stop_tenant_id_id_idx" ON "sales_order_stop"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "stop_event_tenant_id_id_idx" ON "stop_event"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "stored_document_tenant_id_id_idx" ON "stored_document"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "trip_tenant_id_id_idx" ON "trip"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "trip_cost_tenant_id_id_idx" ON "trip_cost"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "trip_stop_tenant_id_id_idx" ON "trip_stop"("tenant_id", "id");
CREATE INDEX IF NOT EXISTS "vehicle_odometer_reading_tenant_id_id_idx" ON "vehicle_odometer_reading"("tenant_id", "id");
