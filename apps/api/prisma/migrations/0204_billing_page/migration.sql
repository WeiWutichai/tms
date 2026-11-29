-- P1-ST3-T03 หน้า "แพ็กเกจและการเรียกเก็บเงิน" ฝั่งลูกค้า (spec/01 §8 · plan/13)
-- (1) ข้อมูลผู้ซื้อบนเอกสารค่าบริการ TMS + อีเมลรับเอกสาร (`BillingContact`) — 1 แถว/tenant
-- (2) สิทธิ์ `billing:read` (billing.view: owner, admin, accounting) / `billing:write` (billing.manage: owner, admin)
--     อยู่ใน SYSTEM_ROLES ของ @tms/domain — role ระบบของ tenant ที่มีอยู่ได้สิทธิ์ใหม่จาก `tenants:bootstrap`
--     (ensureSystemRoles) ที่รันต่อจาก migrate ทุกครั้ง (db:migrate / db:migrate:prod) — ไม่ UPDATE ที่นี่เพราะ role มี FORCE RLS

CREATE TABLE "billing_contact" (
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tax_id" CHAR(13) NOT NULL,
    "branch_code" CHAR(5) NOT NULL,
    "address" TEXT NOT NULL,
    "emails" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "updated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_contact_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "billing_contact_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 200),
    CONSTRAINT "billing_contact_tax_id_check" CHECK ("tax_id" ~ '^[0-9]{13}$'),
    CONSTRAINT "billing_contact_branch_code_check" CHECK ("branch_code" ~ '^[0-9]{5}$'),
    CONSTRAINT "billing_contact_address_check" CHECK (length(btrim("address")) BETWEEN 1 AND 500),
    CONSTRAINT "billing_contact_emails_check" CHECK (cardinality("emails") BETWEEN 1 AND 5)
);

ALTER TABLE "billing_contact" ADD CONSTRAINT "billing_contact_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ไม่มีการลบ (แก้ได้อย่างเดียว — ประวัติอยู่ใน audit_log)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tms_app') THEN
    EXECUTE 'REVOKE DELETE, TRUNCATE ON billing_contact FROM tms_app';
  END IF;
END $$;

SELECT tms_enable_tenant_rls('billing_contact');
