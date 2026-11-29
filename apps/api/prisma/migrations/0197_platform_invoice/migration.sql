-- P1-ST3-T02 ใบแจ้งหนี้/ใบกำกับค่าบริการ TMS ที่ออกนอก TMS (plan/13 R-03 · docs/02 §5 · spec/01 §10.6)
-- ฝ่ายการเงิน Innovera ออกเอกสารจากระบบบัญชีของ Innovera แล้วบันทึกเลขที่ + ยอด + วันครบกำหนด + PDF ใน Console
-- * TMS ไม่ออกเลขเอกสารของแพลตฟอร์ม: ไม่มี sequence — `number` มาจากภายนอก และไม่ซ้ำในใบที่ยังไม่ void
-- * ยอด/ลูกค้า/เลขที่/งวด/วันที่ แก้ไม่ได้หลังบันทึก → void (เหตุผล) แล้วบันทึกใหม่ (`replaces_invoice_id`) · ไม่มี DELETE
-- * เลยวันครบกำหนดและยังไม่ชำระครบ → cron สถานะ tenant (P1-ST1-T03) เปลี่ยน active → past_due

CREATE TABLE "platform_invoice" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "number" VARCHAR(40) NOT NULL,
    "period" CHAR(7) NOT NULL,
    "description" TEXT,
    "issue_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "subtotal" DECIMAL(14,2) NOT NULL,
    "vat_amount" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "paid_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "paid_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "replaces_invoice_id" UUID,
    "pdf_document_id" UUID,
    "source" VARCHAR(8) NOT NULL DEFAULT 'console',
    "created_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_invoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_invoice_number_check" CHECK (length(btrim("number")) BETWEEN 1 AND 40),
    CONSTRAINT "platform_invoice_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT "platform_invoice_dates_check" CHECK ("due_date" >= "issue_date"),
    CONSTRAINT "platform_invoice_status_check" CHECK ("status" IN ('open', 'partially_paid', 'paid', 'void')),
    CONSTRAINT "platform_invoice_source_check" CHECK ("source" IN ('console', 'csv')),
    -- ยอดตามเอกสาร (TMS ไม่คำนวณภาษีของใบ — ตรวจแค่ความสอดคล้อง)
    CONSTRAINT "platform_invoice_amounts_check" CHECK (
      "subtotal" >= 0 AND "vat_amount" >= 0 AND "total" > 0 AND "subtotal" + "vat_amount" = "total"),
    CONSTRAINT "platform_invoice_paid_check" CHECK ("paid_amount" >= 0 AND "paid_amount" <= "total"),
    -- สถานะตรงกับยอดรับ · void ได้เฉพาะใบที่ยังไม่มีรับชำระ และต้องมีเหตุผล
    CONSTRAINT "platform_invoice_status_paid_check" CHECK (
      ("status" = 'open' AND "paid_amount" = 0) OR
      ("status" = 'partially_paid' AND "paid_amount" > 0 AND "paid_amount" < "total") OR
      ("status" = 'paid' AND "paid_amount" = "total" AND "paid_at" IS NOT NULL) OR
      ("status" = 'void' AND "paid_amount" = 0)),
    CONSTRAINT "platform_invoice_void_check" CHECK (
      ("status" = 'void') = ("voided_at" IS NOT NULL) AND
      ("status" = 'void' OR ("void_reason" IS NULL AND "voided_by" IS NULL)) AND
      ("status" <> 'void' OR length(btrim(coalesce("void_reason", ''))) >= 10))
);

CREATE INDEX "platform_invoice_tenant_id_issue_date_idx" ON "platform_invoice"("tenant_id", "issue_date");
CREATE INDEX "platform_invoice_status_due_date_idx" ON "platform_invoice"("status", "due_date");
-- เลขที่จากระบบบัญชีไม่ซ้ำในใบที่ยังใช้อยู่ (void แล้วบันทึกเลขเดิมใหม่ได้ — แก้ยอดที่บันทึกผิด)
CREATE UNIQUE INDEX "platform_invoice_number_live_key" ON "platform_invoice"(upper(btrim("number"))) WHERE "status" <> 'void';
-- ใบที่ void 1 ใบถูกแทนได้ครั้งเดียว
CREATE UNIQUE INDEX "platform_invoice_replaces_key" ON "platform_invoice"("replaces_invoice_id") WHERE "replaces_invoice_id" IS NOT NULL;

ALTER TABLE "platform_invoice" ADD CONSTRAINT "platform_invoice_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT;
ALTER TABLE "platform_invoice" ADD CONSTRAINT "platform_invoice_replaces_fkey" FOREIGN KEY ("replaces_invoice_id") REFERENCES "platform_invoice"("id") ON DELETE RESTRICT;
ALTER TABLE "platform_invoice" ADD CONSTRAINT "platform_invoice_pdf_fkey" FOREIGN KEY ("pdf_document_id") REFERENCES "stored_document"("id") ON DELETE RESTRICT;
ALTER TABLE "platform_invoice" ADD CONSTRAINT "platform_invoice_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "platform_user"("id") ON DELETE RESTRICT;
ALTER TABLE "platform_invoice" ADD CONSTRAINT "platform_invoice_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "platform_user"("id") ON DELETE RESTRICT;

-- กันแก้/ลบ (ชั้นฐานข้อมูล — ครอบทุก role รวมโค้ดที่ผิด)
CREATE OR REPLACE FUNCTION tms_platform_invoice_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'platform_invoice %: rows cannot be deleted (void with a reason)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_no_delete';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.number, NEW.period, NEW.description, NEW.issue_date, NEW.due_date,
      NEW.subtotal, NEW.vat_amount, NEW.total, NEW.replaces_invoice_id, NEW.source, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.number, OLD.period, OLD.description, OLD.issue_date, OLD.due_date,
      OLD.subtotal, OLD.vat_amount, OLD.total, OLD.replaces_invoice_id, OLD.source, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'platform_invoice %: recorded fields are immutable (void and record again)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_immutable';
  END IF;
  IF OLD.status = 'void' THEN
    RAISE EXCEPTION 'platform_invoice %: a void invoice cannot change', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_void_final';
  END IF;
  IF OLD.pdf_document_id IS NOT NULL AND NEW.pdf_document_id IS DISTINCT FROM OLD.pdf_document_id THEN
    RAISE EXCEPTION 'platform_invoice %: the attached PDF cannot be replaced', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_pdf_once';
  END IF;
  IF OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN
    RAISE EXCEPTION 'platform_invoice %: paid_at is write-once', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_paid_at_once';
  END IF;
  IF NEW.pdf_document_id IS NOT NULL AND OLD.pdf_document_id IS NULL AND NOT EXISTS (
       SELECT 1 FROM public.stored_document d
        WHERE d.id = NEW.pdf_document_id AND d.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'platform_invoice %: the PDF must be a file of the same tenant', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_pdf_tenant';
  END IF;
  IF NEW.paid_amount < OLD.paid_amount THEN
    RAISE EXCEPTION 'platform_invoice %: paid amount cannot decrease', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'platform_invoice_paid_monotonic';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER platform_invoice_guard BEFORE UPDATE OR DELETE ON "platform_invoice"
  FOR EACH ROW EXECUTE FUNCTION tms_platform_invoice_guard();

-- PDF ที่แนบกับใบ (kind PDF · entity platform_invoice) แก้/ลบ/PURGED ไม่ได้ — ต่อรายการเอกสารการเงินของ 0160
CREATE OR REPLACE FUNCTION tms_stored_document_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'stored_document %: rows cannot be deleted (retention marks them PURGED)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stored_document_no_delete';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR (OLD.status <> 'PENDING'
         AND (NEW.file_key, NEW.sha256, NEW.size_bytes, NEW.mime_type, NEW.created_at)
             IS DISTINCT FROM (OLD.file_key, OLD.sha256, OLD.size_bytes, OLD.mime_type, OLD.created_at)) THEN
    RAISE EXCEPTION 'stored_document %: a stored file cannot be replaced (file key / hash / size / type are write-once)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stored_document_content_immutable';
  END IF;
  IF OLD.kind = 'PDF' AND OLD.status <> 'PENDING'
     AND OLD.entity_type IN ('invoice', 'billing_note', 'carrier_settlement', 'platform_invoice') AND OLD.entity_id IS NOT NULL
     AND pg_catalog.to_jsonb(NEW) IS DISTINCT FROM pg_catalog.to_jsonb(OLD) THEN
    RAISE EXCEPTION 'stored_document %: the stored PDF of a financial document is immutable', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'stored_document_financial_immutable';
  END IF;
  RETURN NEW;
END
$$;

-- สิทธิ์: แอปอ่านได้เฉพาะของ tenant ตัวเอง (RLS) · เขียนผ่าน role platform (Console การเงิน) · ไม่มี DELETE
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON platform_invoice FROM tms_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_platform') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON platform_invoice FROM tms_platform';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('platform_invoice');
