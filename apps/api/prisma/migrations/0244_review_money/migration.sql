-- review 12 ธ.ค. 2569 (เงิน/ภาษี) — [DECISION spec/12 §3 แถว "review 12 ธ.ค. M1/M3" — lead, ย้อนได้; รอ PO/นักบัญชียืนยัน]
-- (1) M1 รับชำระ: เหตุผลของค่าธรรมเนียมที่เกินวงเงิน + เหตุผลที่ WHT ต่างจากที่คาด (spec/05 BIL-052) — เนื้อหาแก้ไม่ได้เหมือนช่องอื่น (trigger 0143)
-- (2) M3 ใบสำคัญจ่าย: ใบ APPROVED / PAID ต้องมียอดจ่ายจริง (net_payable − wht_amount) ไม่ติดลบ
--     ยังไม่มีลูกค้าจริง (PO 22 พ.ย. 2569) → ไม่ backfill · เพิ่มแบบ NOT VALID (บังคับทุกแถวใหม่/ที่ถูกแก้) แล้ว VALIDATE เฉพาะเมื่อแถวเดิมสะอาด
--     (ฐาน dev/staging ที่มีใบเก่ายอดติดลบ = constraint คง NOT VALID ไว้ — migration ไม่ล้ม)

-- ---------- (1) payment ----------
ALTER TABLE "payment" ADD COLUMN "fee_reason" TEXT,
ADD COLUMN "wht_difference_reason" TEXT;

CREATE OR REPLACE FUNCTION tms_payment_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment %: cannot be deleted (reverse it instead)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_no_delete';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.payment_no, NEW.customer_id, NEW.received_date, NEW.method, NEW.reference,
      NEW.cheque_no, NEW.cheque_bank, NEW.cheque_date, NEW.amount_received, NEW.wht_amount, NEW.wht_certificate_no,
      NEW.fee_amount, NEW.difference_amount, NEW.difference_reason, NEW.note, NEW.source, NEW.created_by, NEW.created_at,
      NEW.fee_reason, NEW.wht_difference_reason)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.payment_no, OLD.customer_id, OLD.received_date, OLD.method, OLD.reference,
      OLD.cheque_no, OLD.cheque_bank, OLD.cheque_date, OLD.amount_received, OLD.wht_amount, OLD.wht_certificate_no,
      OLD.fee_amount, OLD.difference_amount, OLD.difference_reason, OLD.note, OLD.source, OLD.created_by, OLD.created_at,
      OLD.fee_reason, OLD.wht_difference_reason) THEN
    RAISE EXCEPTION 'payment %: content cannot change (reverse and record again)', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_immutable';
  END IF;
  IF OLD.status = 'REVERSED' AND (NEW.status, NEW.reversed_at, NEW.reversed_by, NEW.reverse_reason, NEW.cheque_status)
       IS DISTINCT FROM (OLD.status, OLD.reversed_at, OLD.reversed_by, OLD.reverse_reason, OLD.cheque_status) THEN
    RAISE EXCEPTION 'payment %: already reversed', OLD.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_reversed_final';
  END IF;
  IF NEW.cheque_status IS DISTINCT FROM OLD.cheque_status
     AND NOT ((OLD.cheque_status = 'PENDING' AND NEW.cheque_status = 'CLEARED' AND NEW.status = 'RECORDED')
           OR (OLD.cheque_status IN ('PENDING', 'CLEARED') AND NEW.cheque_status = 'BOUNCED' AND NEW.status = 'REVERSED')) THEN
    RAISE EXCEPTION 'payment %: cheque % → % is not allowed', OLD.id, OLD.cheque_status, NEW.cheque_status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_cheque_transition';
  END IF;
  RETURN NEW;
END
$$;

-- ---------- (2) carrier_settlement ----------
ALTER TABLE "carrier_settlement" ADD CONSTRAINT "carrier_settlement_net_after_wht_check" CHECK (
  "status" NOT IN ('APPROVED', 'PAID') OR "wht_amount" IS NULL OR "net_payable" - "wht_amount" >= 0) NOT VALID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "carrier_settlement"
     WHERE "status" IN ('APPROVED', 'PAID') AND "wht_amount" IS NOT NULL AND "net_payable" - "wht_amount" < 0
  ) THEN
    ALTER TABLE "carrier_settlement" VALIDATE CONSTRAINT "carrier_settlement_net_after_wht_check";
  ELSE
    RAISE NOTICE 'carrier_settlement_net_after_wht_check left NOT VALID: existing approved/paid settlements have a negative amount payable after WHT';
  END IF;
END
$$;
