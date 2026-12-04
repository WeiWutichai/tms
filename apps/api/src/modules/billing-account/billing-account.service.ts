import { effectiveServiceUntil, serviceDaysLeft } from '../tenants/service-until';
import { Injectable } from '@nestjs/common';
import type { BillingContact, PlatformInvoice } from '@prisma/client';
import {
  BILLING_MANAGE_SCOPE,
  estimateMonthlyBill,
  isValidThaiTaxId,
  scopeAllows,
  type VolumeTier,
} from '@tms/domain';
import { AuditService } from '../../audit/audit.service';
import { Clock } from '../../common/clock';
import { encodeId } from '../../common/ids';
import { ProblemException, type FieldError } from '../../common/problem';
import { ErpAdapterRegistry } from '../erp/erp-adapter.registry';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { PrismaService } from '../../db/prisma.service';
import { defaultFileStore } from '../../pdf/file-store';
import { readPlatformSetting } from '../../platform/platform-settings.service';
import { cheapestPlanWith, EntitlementService } from '../entitlements/entitlement.service';
import { currentPlanVersion, PLANS } from '../entitlements/plan-catalog';
import { addressText } from '../geo/geo.service';
import { PLATFORM_INVOICE_ENTITY } from '../platform-invoices/platform-invoice.service';
import {
  ACTIVE_VEHICLES_METRIC,
  bangkokPeriod,
  readActiveVehicles,
} from '../usage/active-vehicles';
import { readUsageMetrics } from '../usage/usage-metrics';
import { bangkokToday, daysBetween } from '../vehicle-documents/expiry';
import { VehiclesService } from '../vehicles/vehicles.service';
import type {
  BillingContactDto,
  BillingDocumentDto,
  BillingModuleDto,
  BillingSummaryDto,
  PutBillingContactDto,
} from './billing-account.dto';
import { periodEndFor, PlanChangeService } from './plan-change.service';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: { toFixed(n: number): string } | null) => (v === null ? null : v.toFixed(2));

/**
 * สถานะของแถวในตารางโมดูล (ต้นแบบ `bl.mods`: ✓ มี / add-on ที่ซื้อแล้ว / ซื้อเพิ่มได้ / 🔒 ในแพ็กเกจสูงกว่า + spec/01 §8 "สิทธิ์พิเศษ")
 * - เปิดอยู่ (ก่อนตัดตามสถานะบริษัท): แพ็กเกจรวม = included · override grant = grant · อื่น ๆ (add-on) = addon · ฟีเจอร์พื้นฐานเปิดเสมอ
 * - ปิดอยู่: แพ็กเกจรวมแต่ถูกปิด = revoked · แพ็กเกจขายเป็น add-on = addon_available · อื่น ๆ = locked
 */
export function moduleState(
  enabled: boolean,
  planMode: string | undefined,
  granted: boolean,
): BillingModuleDto['state'] {
  if (enabled) return planMode === 'included' ? 'included' : granted ? 'grant' : 'addon';
  if (planMode === 'included') return 'revoked';
  return planMode === 'addon' ? 'addon_available' : 'locked';
}

/**
 * หน้า "แพ็กเกจและการเรียกเก็บเงิน" ฝั่งลูกค้า (P1-ST3-T03; spec/01 §8 · docs/02 §5 "แผนและการชำระเงิน" · ต้นแบบ v4 `billing`)
 * - ข้อมูลของ tenant อ่านผ่าน transaction ของคำขอ (RLS) · แคตตาล็อกแพ็กเกจ/ค่าตั้งแพลตฟอร์มอ่านด้วย client platform (แบบ /public/plans)
 * - ประมาณการใช้ `estimateMonthlyBill` ของ @tms/domain ตัวเดียวกับ Console การเงิน (P1-ST3-T01) — ยอดก่อน VAT · ไม่ใช่เอกสารภาษี (R-03)
 * - "เอกสารจากผู้ให้บริการระบบ" = `platform_invoice` ของ tenant (P1-ST3-T02; บันทึกโดยฝ่ายการเงิน Innovera) ไม่รวมใบที่ void
 */
@Injectable()
export class BillingAccountService {
  constructor(
    private readonly db: DbService,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly entitlements: EntitlementService,
    private readonly vehicles: VehiclesService,
    private readonly audit: AuditService,
    private readonly plans: PlanChangeService,
    private readonly adapters: ErpAdapterRegistry,
  ) {}

  /**
   * P1-ST5-T06 (re-review m2) แถว "connector บัญชี" ของหน้าแพ็กเกจ = connector โปรแกรมบัญชี (adapter ที่ประกาศ `conn_acct`)
   * ที่เปิดใช้อยู่ เทียบกับ limit ของ `conn_acct` (จำนวน add-on ที่ซื้อ — migration 0216)
   */
  private async accountingConnectors(tenantId: string): Promise<number> {
    const keys = this.adapters
      .list()
      .filter((a) => a.entitlement?.feature === 'conn_acct')
      .map((a) => a.key);
    if (!keys.length) return 0;
    return this.prisma.platform.connector.count({
      where: { tenantId, status: 'ACTIVE', adapterKey: { in: keys } },
    });
  }

  private tenantId(): string {
    return requestContext.require().tenantId!;
  }

  async summary(): Promise<BillingSummaryDto> {
    const tenantId = this.tenantId();
    const tx = this.db.tx;
    const platform = this.prisma.platform;
    const now = this.clock.now();
    const period = bangkokPeriod(now);
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { id: true, planCode: true, status: true },
    });
    const sub = await tx.subscription.findUnique({
      where: { tenantId },
      include: { planVersion: true, nextPlanVersion: { include: { plan: true } } },
    });
    const current = await currentPlanVersion(tx, t.planCode);
    // subscription ปักเวอร์ชัน (grandfather — PLT-060) · ไม่มีแถว/ไม่ตรงแพ็กเกจ (sandbox) = เวอร์ชันที่มีผลของแพ็กเกจ
    const v = sub && sub.planVersion.planCode === t.planCode ? sub.planVersion : current;
    if (!v) throw new ProblemException('not_found');
    const plan = await tx.plan.findUniqueOrThrow({ where: { code: t.planCode } });

    const [usage, metrics, ent, vehicleLimit, liveWeight, payMethods] = await Promise.all([
      readActiveVehicles(tx, tenantId, period, { tripCounts: false }),
      readUsageMetrics(tx, tenantId, period, period),
      this.entitlements.detail(tenantId),
      this.vehicles.quotaLimit(),
      readPlatformSetting<string>(platform, 'usage.subconWeight'),
      readPlatformSetting<string[]>(platform, 'billing.paymentMethods'),
    ]);
    // เดือนที่ปิดยอดแล้ว = weight ณ ตอนปิดยอด (เหมือน Console — P1-ST3-T01)
    let weight = liveWeight;
    if (usage.status !== 'open') {
      const rec = await tx.usageRecord.findFirst({
        where: { metric: ACTIVE_VEHICLES_METRIC, period },
        select: { detail: true },
      });
      const w = (rec?.detail as { subconWeight?: unknown } | null)?.subconWeight;
      if (typeof w === 'string') weight = w;
    }
    const e = estimateMonthlyBill({
      cycle: sub?.billingCycle === 'annual' ? 'annual' : 'monthly',
      pricePerVehicleMonthly: money(v.pricePerVehicleMonthly),
      minimumMonthly: money(v.minimumMonthly),
      annualDiscountPct: v.annualDiscountPct.toFixed(2),
      volumeTiers: (Array.isArray(v.volumeTiers) ? v.volumeTiers : []) as unknown as VolumeTier[],
      committedVehicles: sub?.committedVehicles ?? null,
      ownVehicles: usage.own,
      subcontractVehicles: usage.subcontract,
      subconWeight: weight,
    });

    const today = bangkokToday(now);
    const trialDaysLeft =
      t.status === 'TRIALING' && sub?.trialEndsAt
        ? Math.max(0, daysBetween(today, bangkokToday(sub.trialEndsAt)))
        : null;
    return {
      status: t.status.toLowerCase(),
      plan: {
        code: t.planCode,
        name: plan.nameTh,
        version: v.version,
        effectiveFrom: v.effectiveFrom.toISOString(),
        pricePerVehicleMonthly: money(v.pricePerVehicleMonthly),
        minimumMonthly: money(v.minimumMonthly),
        isContactSales: plan.isContactSales,
        keptPrice: !!current && current.id !== v.id && current.version > v.version,
        currentVersion: current?.version ?? v.version,
        currentPricePerVehicleMonthly: money(current?.pricePerVehicleMonthly ?? null),
      },
      billingCycle: sub?.billingCycle ?? 'monthly',
      committedVehicles: sub?.committedVehicles ?? null,
      trialEndsAt: sub?.trialEndsAt?.toISOString() ?? null,
      trialDaysLeft,
      // P1-ST3-T05 สิ้นรอบตามรอบบิล (รายเดือน = เดือนปฏิทินไทย — periodEndFor) · ไม่มีแถว = ค่าที่เก็บไว้
      currentPeriodEnd: (sub ? periodEndFor(t.status, sub, now) : null)?.toISOString() ?? null,
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
      pendingPlan: sub ? this.plans.pending(sub, t, periodEndFor(t.status, sub, now)) : null,
      planSelected: !!sub?.planSelectedAt,
      ...(() => {
        // P1-ST3-T09 (PO 29 พ.ย. 2569) วันใช้งานได้ถึงที่มีผล — การ์ดแพ็กเกจแสดง "ใช้งานได้ถึง {วันที่}"
        const eff = effectiveServiceUntil({ status: t.status, sub });
        return {
          serviceUntil: eff?.day ?? null,
          serviceUntilSet: eff?.source === 'set',
          serviceDaysLeft: eff ? serviceDaysLeft(eff.day, now) : null,
        };
      })(),
      serviceWarnDays: await readPlatformSetting<number>(platform, 'service.expiryWarnDays'),
      usage: {
        period,
        activeVehicles: usage.count,
        ownVehicles: usage.own,
        subcontractVehicles: usage.subcontract,
        vehicleLimit,
        podStorageGb: metrics.podStorageGb,
        connectors: await this.accountingConnectors(tenantId),
        connectorEnabled: !!ent.beforeStatus.conn_acct?.enabled,
        connectorLimit: ent.beforeStatus.conn_acct?.enabled
          ? (ent.beforeStatus.conn_acct.limit ?? null)
          : 0,
        apiCalls: metrics.apiCalls.total,
        // ก่อนตัดตามสถานะ (เหมือนแถว connector และ 🔒 ของเมนู) — สถานะบริษัทบอกด้วยแถบสถานะ ไม่ใช่ "ไม่รวมในแพ็กเกจ"
        apiEnabled: !!ent.beforeStatus.api?.enabled,
        apiRateLimit: ent.beforeStatus.api?.enabled ? (ent.beforeStatus.api.limit ?? null) : null,
        driverAppEnabled: !!ent.beforeStatus.driver_app?.enabled,
        activeDrivers: metrics.activeDrivers,
      },
      estimate: {
        priced: e.priced,
        billableVehicles: e.billableVehicles,
        vehicleCharge: e.vehicleCharge,
        minimumMonthly: e.minimumMonthly,
        minimumApplied: e.minimumApplied,
        annualPrepaid: e.annualPrepaid,
        addons: e.addons,
        discounts: e.discounts,
        subtotal: e.subtotal,
        vatEstimate: e.vatEstimate,
        totalEstimate: e.totalEstimate,
      },
      modules: await this.modules(ent),
      paymentMethods: payMethods,
      canManage: scopeAllows(requestContext.require().scopes ?? [], BILLING_MANAGE_SCOPE),
    };
  }

  /**
   * ตารางโมดูล (ต้นแบบ `bl.cats`) — ฟีเจอร์ที่ขายในเฟส 1 (`feature.showOnWeb` เดียวกับหน้าราคา — R-11) ไม่รวมหมวด "โควตา"
   * สถานะตามชั้น entitlement ก่อนตัดตามสถานะบริษัท (เหมือน 🔒 ของเมนู — PLT-076)
   */
  private async modules(
    ent: Awaited<ReturnType<EntitlementService['detail']>>,
  ): Promise<BillingModuleDto[]> {
    const tx = this.db.tx;
    const now = this.clock.now();
    const [features, grants, plans] = await Promise.all([
      tx.feature.findMany({
        where: { showOnWeb: true, NOT: { category: 'โควตา' } },
        orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      }),
      tx.tenantEntitlementOverride.findMany({
        where: { mode: 'grant', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { featureKey: true },
      }),
      tx.plan.findMany({ select: { code: true, nameTh: true } }),
    ]);
    const granted = new Set(grants.map((g) => g.featureKey));
    const order = PLANS.map((p) => p.code as string).filter((c) => plans.some((p) => p.code === c));
    const first = await cheapestPlanWith(tx as never, order);
    const planName = (code?: string) => plans.find((p) => p.code === code)?.nameTh ?? null;
    return features.map((f) => {
      const cur = ent.beforeStatus[f.key];
      const mode = ent.planModes[f.key];
      const on = ent.basic.includes(f.key) || !!cur?.enabled;
      const state = moduleState(on, mode, granted.has(f.key));
      return {
        key: f.key,
        category: f.category,
        nameTh: f.nameTh,
        nameEn: f.nameEn,
        type: f.type,
        comingSoon: f.comingSoon,
        state,
        limit: on && f.type !== 'boolean' ? (cur?.limit ?? null) : null,
        planName: state === 'locked' ? planName(first[f.key]) : null,
      };
    });
  }

  /** เอกสารจากผู้ให้บริการระบบของบริษัทนี้ (ใหม่ก่อน) — ไม่รวมใบที่ฝ่ายการเงิน void (บันทึกผิด/ยกเลิก → ใบที่บันทึกใหม่แทน) */
  async documents(): Promise<BillingDocumentDto[]> {
    const rows = await this.db.tx.platformInvoice.findMany({
      where: { status: { not: 'void' } },
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
      take: 120,
    });
    const today = bangkokToday(this.clock.now());
    return rows.map((r) => this.doc(r, today));
  }

  private doc(r: PlatformInvoice, today: string): BillingDocumentDto {
    const unpaid = r.status === 'open' || r.status === 'partially_paid';
    return {
      id: encodeId('platformInvoice', r.id),
      number: r.number,
      period: r.period,
      description: r.description,
      issueDate: ymd(r.issueDate),
      dueDate: ymd(r.dueDate),
      subtotal: r.subtotal.toFixed(2),
      vatAmount: r.vatAmount.toFixed(2),
      total: r.total.toFixed(2),
      paidAmount: r.paidAmount.toFixed(2),
      status: r.status,
      overdue: unpaid && ymd(r.dueDate) < today,
      hasPdf: !!r.pdfDocumentId,
    };
  }

  /** PDF ที่ฝ่ายการเงินแนบ — ใบของบริษัทอื่น / void / ไม่มีไฟล์ → 404 */
  async pdf(id: string): Promise<{ data: Buffer; filename: string }> {
    const inv = await this.db.tx.platformInvoice.findFirst({
      where: { id, status: { not: 'void' } },
    });
    if (!inv?.pdfDocumentId) throw new ProblemException('not_found');
    const doc = await this.db.tx.storedDocument.findFirst({
      where: {
        id: inv.pdfDocumentId,
        entityType: PLATFORM_INVOICE_ENTITY,
        status: 'READY',
      },
    });
    if (!doc?.fileKey) throw new ProblemException('not_found');
    return {
      data: await defaultFileStore().get(doc.fileKey),
      filename: doc.filename ?? `${inv.number}.pdf`,
    };
  }

  /** ข้อมูลผู้ซื้อ — ยังไม่บันทึก = ค่าเริ่มจากนิติบุคคลแรก (สำนักงานใหญ่/สาขาออกเอกสารตั้งต้น) + อีเมลเจ้าของบริษัท */
  async contact(): Promise<{ dto: BillingContactDto; version: number }> {
    const row = await this.db.tx.billingContact.findUnique({
      where: { tenantId: this.tenantId() },
    });
    if (row) return { dto: this.contactDto(row), version: row.version };
    return { dto: await this.defaults(), version: 0 };
  }

  private contactDto(r: BillingContact): BillingContactDto {
    return {
      name: r.name,
      taxId: r.taxId,
      branchCode: r.branchCode,
      address: r.address,
      emails: r.emails,
      isDefault: false,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private async defaults(): Promise<BillingContactDto> {
    const tx = this.db.tx;
    const company = await tx.company.findFirst({
      where: { status: 'ACTIVE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const branch = company
      ? await tx.branch.findFirst({
          where: { companyId: company.id },
          orderBy: [{ isDefaultIssuer: 'desc' }, { branchCode: 'asc' }],
        })
      : null;
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: this.tenantId() },
      select: { name: true },
    });
    const ownerRole = await tx.role.findFirst({
      where: { code: 'owner', isSystem: true },
      select: { id: true },
    });
    const ownerIds = ownerRole
      ? (
          await tx.userRole.findMany({ where: { roleId: ownerRole.id }, select: { userId: true } })
        ).map((r) => r.userId)
      : [];
    const owner = ownerIds.length
      ? await tx.appUser.findFirst({
          where: { id: { in: ownerIds }, status: 'ACTIVE', deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { email: true },
        })
      : null;
    return {
      name: company?.legalName ?? tenant.name,
      taxId: company?.taxId ?? '',
      branchCode: branch?.branchCode ?? '00000',
      address: branch ? addressText(branch.address) : '',
      emails: owner ? [owner.email] : [],
      isDefault: true,
      updatedAt: null,
    };
  }

  /** บันทึกข้อมูลผู้ซื้อ (`billing:write`) · If-Match ไม่ตรง → 412 · audit `billing_contact.updated` (เฉพาะช่องที่เปลี่ยน) */
  async putContact(
    body: PutBillingContactDto,
    expected: number | undefined,
  ): Promise<{ dto: BillingContactDto; version: number }> {
    const emails = [...new Set(body.emails.map((x) => x.trim().toLowerCase()).filter(Boolean))];
    const errs: FieldError[] = [];
    const f = (field: string, code: string, message: string) => errs.push({ field, code, message });
    if (!body.name) f('name', 'required', 'name is required');
    if (!isValidThaiTaxId(body.taxId))
      f('taxId', 'thai_tax_id', 'taxId must be a valid 13-digit Thai tax ID');
    if (!/^\d{5}$/.test(body.branchCode)) f('branchCode', 'format', 'branchCode must be 5 digits');
    if (!body.address) f('address', 'required', 'address is required');
    if (!emails.length) f('emails', 'required', 'at least one email is required');
    // index ของ error = ตำแหน่งในอาร์เรย์ที่ส่งมา (ก่อนตัดซ้ำ/ช่องว่าง)
    body.emails.forEach((x, i) => {
      const v = x.trim();
      if (v && !EMAIL.test(v)) f(`emails[${i}]`, 'format', 'invalid email');
    });
    if (errs.length) throw new ProblemException('validation_failed', undefined, errs);
    const tx = this.db.tx;
    const tenantId = this.tenantId();
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing-contact:${tenantId}`}))`;
    const cur = await tx.billingContact.findUnique({ where: { tenantId } });
    if (expected !== undefined && expected !== (cur?.version ?? 0))
      throw new ProblemException('precondition_failed');
    const data = {
      name: body.name,
      taxId: body.taxId,
      branchCode: body.branchCode,
      address: body.address,
      emails,
      updatedBy: requestContext.require().actorId ?? null,
    };
    const actor = /^[0-9a-f-]{36}$/i.test(data.updatedBy ?? '') ? data.updatedBy : null;
    const next = cur
      ? await tx.billingContact.update({
          where: { tenantId },
          data: { ...data, updatedBy: actor, version: { increment: 1 } },
        })
      : await tx.billingContact.create({ data: { ...data, updatedBy: actor, tenantId } });
    const pick = (r: BillingContact | null) =>
      r
        ? {
            name: r.name,
            taxId: r.taxId,
            branchCode: r.branchCode,
            address: r.address,
            emails: r.emails,
          }
        : {};
    await this.audit.changed(
      cur ? 'billing_contact.updated' : 'billing_contact.created',
      'billing_contact',
      tenantId,
      pick(cur),
      pick(next),
    );
    return { dto: this.contactDto(next), version: next.version };
  }
}
