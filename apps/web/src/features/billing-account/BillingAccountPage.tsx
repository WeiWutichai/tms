import type { components } from '@tms/contracts';
import { Badge, Drawer, DrawerFooterButtons, EmptyState, Field, Icon, TextInput } from '@tms/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, queryClient, unwrap } from '../../api';
import { formatDate, formatMoney, formatMonth, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { NAV } from '../../nav';
import { PageHeader } from '../../shell/Header';
import { TENANT_BADGE } from '../../shell/tenantBadge';
import { fieldErrors, isStale, problemText } from '../master/problems';
import { useMe } from '../../shell/AppShell';
import { ActiveVehiclesDrawer, useActiveVehicles } from '../vehicles/ActiveVehiclesBar';
import { CancelDialog, lastDay, PlanChangeDialog } from './PlanDialogs';

type Summary = components['schemas']['BillingSummaryDto'];
type Doc = components['schemas']['BillingDocumentDto'];
type Contact = components['schemas']['BillingContactDto'];
type Mod = components['schemas']['BillingModuleDto'];

/* ---------- ค่าจากต้นแบบ TMS v4 `is.billing` (สี/ขนาด/ระยะ) ---------- */
const CARD: CSSProperties = {
  background: '#FFFFFF',
  border: '1px solid #CDD1C8',
  borderRadius: 12,
  boxShadow: '0 1px 2px rgba(16,20,24,.06),0 2px 6px rgba(16,20,24,.04)',
};
const H2: CSSProperties = { margin: 0, fontSize: 15, fontWeight: 600, color: '#101418' };
const CAP: CSSProperties = { fontSize: 12.5, fontWeight: 500, color: '#59606B' };
const SUBT: CSSProperties = { fontSize: 12.5, color: '#59606B' };
const LINK: CSSProperties = {
  border: 0,
  background: 'transparent',
  padding: 0,
  color: '#2257C4',
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  font: 'inherit',
};
const PILL: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 24,
  padding: '0 8px',
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  flexShrink: 0,
};
const BTN_PRI: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  height: 36,
  padding: '0 16px',
  border: '1px solid #2257C4',
  borderRadius: 999,
  background: '#2257C4',
  color: '#FFFFFF',
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  font: 'inherit',
};
const BTN_SEC: CSSProperties = {
  ...BTN_PRI,
  padding: '0 14px',
  border: '1px solid #9DB6E3',
  background: '#FFFFFF',
  color: '#2257C4',
};
const OFF: CSSProperties = { opacity: 0.5, cursor: 'not-allowed' };
/** โทน `soft()` ของต้นแบบ */
const TONE = {
  ok: { c: '#17733F', bg: '#E7F3EC', i: 'circle-check' },
  warn: { c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' },
  off: { c: '#59606B', bg: '#EEF0EC', i: 'circle' },
} as const;

/** "280.00" → "280" (ต้นแบบ `T.priceL` — ไม่มีสตางค์เมื่อเป็นจำนวนเต็ม) · สัญลักษณ์บาทจาก i18n `bla.baht` */
export function bahtNum(v: string): string {
  return v.endsWith('.00') ? formatMoney(v).slice(0, -3) : formatMoney(v);
}
const num = (n: number) => n.toLocaleString('en-US');

/**
 * สีแถบการใช้งานตาม spec/01 §8: < 80% สีหลัก · 80–99% รอ · ≥ 100% ผิดพลาด
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ต้นแบบใช้ 75/90 — ยึดเกณฑ์ของ spec (ตรงกับแจ้งเตือนโควตา 80/90/100 ของ P1-ST1-T08)
 */
export function usageTone(pct: number): string {
  return pct >= 100 ? '#B3322A' : pct >= 80 ? '#8F5500' : '#2257C4';
}

/** path ของหน้าของฟีเจอร์ (ปุ่ม "ดูรายละเอียด" → หน้าแนะนำโมดูลที่ล็อก — ต้นแบบ `PAGE[f]`) */
function pathOfFeature(key: string): string | undefined {
  for (const g of NAV) {
    if (g.feature === key && g.path) return g.path;
    const k = (g.kids ?? []).find((x) => x.feature === key);
    if (k) return k.path;
  }
  return undefined;
}

function Section({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <section style={{ ...CARD, ...style }}>{children}</section>;
}

/** ปุ่มของงานที่อยู่นอกขอบเขต task นี้ (Add-on/ชำระเงิน — P1-ST3-T04, P1-ST4-T04) */
function SoonButton({ style, children }: { style: CSSProperties; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <button type="button" disabled title={t('bla.soon')} style={{ ...style, ...OFF }}>
      {children}
    </button>
  );
}

/**
 * หน้า "แพ็กเกจและการเรียกเก็บเงิน" ฝั่งลูกค้า (P1-ST3-T03) — ตามต้นแบบ TMS v4 `is.billing` (vBilling)
 * แถว 1: การ์ดแพ็กเกจปัจจุบัน | การใช้งานเดือนนี้ · แถว 2: โมดูลในแพ็กเกจ · แถว 3: วิธีชำระ | เอกสารจากผู้ให้บริการระบบ
 * + ข้อมูลผู้ซื้อบนเอกสาร (spec/01 §8 — ต้นแบบไม่มี: ประกอบจากการ์ดแบบเดียวกัน [DECISION spec/12 §3])
 * สิทธิ์: ดู `billing:read` · ปุ่มจัดการ/แก้ข้อมูลผู้ซื้อ `billing:write` (`canManage` จาก API)
 */
export function BillingAccountPage() {
  const { t } = useI18n();
  const q = useQuery({
    queryKey: ['billing', 'summary'],
    queryFn: () => unwrap(api.GET('/v1/billing/summary')),
  });
  return (
    <>
      <PageHeader title={t('page.billing.title')} sub={t('page.billing.sub')} />
      {q.isError ? (
        <Section>
          <EmptyState
            icon="circle-alert"
            title={t('bla.err')}
            description={problemText(q.error, t) ?? undefined}
            action={
              <button type="button" style={BTN_SEC} onClick={() => void q.refetch()}>
                {t('bla.retry')}
              </button>
            }
          />
        </Section>
      ) : !q.data ? (
        <Skeleton />
      ) : (
        <Body s={q.data} />
      )}
    </>
  );
}

/** โครงหน้าระหว่างโหลด — การ์ดเดียวกับหน้าจริง + แถบเทา (#EEF0EC รูปแบบ skeleton ของระบบ) */
function Skeleton() {
  const bar = (w: string, h = 14) => (
    <span
      style={{ display: 'block', width: w, height: h, borderRadius: 4, background: '#EEF0EC' }}
    />
  );
  const card = (rows: [string, number?][]) => (
    <Section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
      {rows.map(([w, h], i) => (
        <span key={i}>{bar(w, h)}</span>
      ))}
    </Section>
  );
  return (
    <div
      aria-busy="true"
      data-testid="bla-loading"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16 }}>
        {card([['30%'], ['55%', 28], ['40%'], ['70%'], ['45%', 18]])}
        {card([
          ['35%', 16],
          ['100%', 6],
          ['100%', 6],
          ['100%', 6],
          ['100%', 6],
        ])}
      </div>
      {card([['25%', 16], ['90%'], ['80%'], ['85%']])}
    </div>
  );
}

function Body({ s }: { s: Summary }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 16 }}>
        <PlanCard s={s} />
        <UsageCard s={s} />
      </div>
      <ModulesCard s={s} />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.4fr)',
          gap: 16,
          alignItems: 'start',
        }}
      >
        <PayMethods s={s} />
        <Documents />
      </div>
      <ContactCard canManage={s.canManage} />
    </div>
  );
}

function PlanCard({ s }: { s: Summary }) {
  const { t, lang } = useI18n();
  const baht = (v: string) => t('bla.baht', { n: bahtNum(v) });
  const b = TENANT_BADGE[s.status] ?? TENANT_BADGE.active!;
  const p = s.plan;
  const d = (iso: string | null | undefined) => (iso ? formatDate(new Date(iso), lang) : '—');
  const price = p.pricePerVehicleMonthly
    ? t('bla.price', { p: baht(p.pricePerVehicleMonthly) })
    : t('bla.contactSales');
  const ver = p.keptPrice
    ? t('bla.verKept', {
        v: p.version,
        d: d(p.effectiveFrom),
        p: p.currentPricePerVehicleMonthly
          ? baht(p.currentPricePerVehicleMonthly)
          : t('bla.contactSales'),
        nv: p.currentVersion,
      })
    : t('bla.ver', { v: p.version, d: d(p.effectiveFrom) });
  const cycle =
    s.billingCycle === 'annual'
      ? s.committedVehicles
        ? t('bla.cycle.annualN', { n: s.committedVehicles })
        : t('bla.cycle.annual')
      : t('bla.cycle.monthly');
  // ทดลองใช้ / รอยืนยันตัวตน (ยังไม่คิดเงิน) = "เริ่มคิดเงิน {วันหมดทดลอง}" · วันสุดท้าย = "หมดวันนี้" (แบบแถบสถานะ acctBn.trialToday)
  const trialing = s.status === 'trialing' || s.status === 'pending_verification';
  // P1-ST3-T05: ยกเลิก = วันสุดท้ายที่ใช้งานได้ (ต้นแบบ "ยกเลิกเมื่อครบรอบ 30 พ.ย." / "ต่ออายุ 1 ธ.ค.") · ดาวน์เกรดที่รอ = ต่อท้ายชื่อแพ็กเกจใหม่
  // P1-ST3-T09 (PO 29 พ.ย. 2569 · D-84) เก็บเงินนอกระบบ: ทีมงานตั้ง "ใช้งานได้ถึง" → แสดงวันนั้นแทนวันต่ออายุ/เริ่มคิดเงิน
  // (ยกเว้นขอยกเลิกไว้ — วันสุดท้ายตามการยกเลิก) · ทดลองใช้ไม่ได้ตั้ง = ใช้งานได้ถึงวันหมดทดลอง
  const svcDate = s.serviceUntil
    ? formatDate(new Date(`${s.serviceUntil}T00:00:00+07:00`), lang)
    : '';
  const renew =
    // ไม่ได้ตั้งวันแต่พ้นทดลองแล้ว (เลือกแพ็กเกจ) = ใช้งานได้ถึงวันหมดทดลอง (lead 29 พ.ย. 2569)
    s.serviceUntil && (s.serviceUntilSet || !trialing) && !s.cancelAtPeriodEnd
      ? s.serviceDaysLeft !== null &&
        s.serviceWarnDays > 0 &&
        s.serviceDaysLeft <= s.serviceWarnDays
        ? t('bla.renew.untilLeft', { d: svcDate, n: s.serviceDaysLeft })
        : t('bla.renew.until', { d: svcDate })
      : trialing && s.cancelAtPeriodEnd
        ? t('bla.renew.cancel', { d: d(s.trialEndsAt) })
        : trialing
          ? s.planSelected
            ? t('bla.renew.selected', { d: d(s.trialEndsAt) })
            : s.trialDaysLeft === 0
              ? t('bla.renew.trialToday', { d: d(s.trialEndsAt) })
              : s.trialDaysLeft
                ? t('bla.renew.trialLeft', { d: d(s.trialEndsAt), n: s.trialDaysLeft })
                : t('bla.renew.trial', { d: d(s.trialEndsAt) })
          : s.cancelAtPeriodEnd
            ? t('bla.renew.cancel', {
                d: s.currentPeriodEnd ? formatDate(lastDay(s.currentPeriodEnd), lang) : '—',
              })
            : s.pendingPlan
              ? t('bla.renew.next', { d: d(s.currentPeriodEnd), p: s.pendingPlan.name })
              : t('bla.renew.on', { d: d(s.currentPeriodEnd) });
  const e = s.estimate;
  const estL = !e.priced
    ? t('bla.estL.contract')
    : s.billingCycle === 'annual'
      ? t('bla.estL.annual')
      : e.minimumApplied && e.minimumMonthly
        ? t('bla.estL.min', { p: baht(e.minimumMonthly) })
        : t('bla.estL', {
            n: e.billableVehicles.replace(/\.00$/, ''),
            p: p.pricePerVehicleMonthly ? baht(p.pricePerVehicleMonthly) : '',
          });
  const est =
    e.priced && e.subtotal ? t('bla.baht', { n: formatMoney(e.subtotal) }) : t('bla.est.contract');
  // PLT-015: ยกเลิกเองได้เฉพาะ active/trialing (ค้างชำระเดินตาม dunning) · ขอยกเลิกไว้แล้ว = ปุ่ม "ไม่ยกเลิกแล้ว"
  const cancellable = s.cancelAtPeriodEnd || s.status === 'active' || s.status === 'trialing';
  const me = useMe();
  // หน้าโมดูลที่ล็อก → "อัปเกรด" (`?plan=`) เปิด dialog พร้อมเลือกแพ็กเกจนั้น (ต้นแบบ lkp.up → bl m=plan sel) — ครั้งเดียวตอนเปิดหน้า
  const [params] = useSearchParams();
  const [dlg, setDlg] = useState<{ m: 'plan' | 'cancel'; pre?: string | null } | null>(() => {
    const pre = params.get('plan');
    return pre && s.canManage ? { m: 'plan', pre } : null;
  });
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3000);
    return () => clearTimeout(h);
  }, [toast]);
  const close = () => setDlg(null);
  const undo = useMutation({
    mutationFn: () => unwrap(api.POST('/v1/billing/cancel/undo', { body: {} })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['billing'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      setToast(t('bla.cx.undone'));
    },
  });
  return (
    <Section
      style={{
        padding: 20,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        // ไม่มีสิทธิ์จัดการ = ไม่มีแถวปุ่ม → การ์ดสูงตามเนื้อหา (ไม่เว้นช่องว่างที่ปุ่มเคยอยู่)
        ...(s.canManage ? {} : { alignSelf: 'start' }),
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={CAP}>{t('bla.cur')}</span>
        <span style={{ ...PILL, background: b.bg, color: b.c }} data-testid="bla-status">
          <Icon n={b.i} s={12} />
          {t(b.k)}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 28, fontWeight: 600, color: '#13213F' }}>{p.name}</span>
        <span style={{ fontVariantNumeric: 'tabular-nums', color: '#3B424C' }}>{price}</span>
      </div>
      <span style={{ ...SUBT, marginTop: -6 }} data-testid="bla-ver">
        {ver}
      </span>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px 20px' }}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <span style={CAP}>{t('bla.cycle')}</span>
          <span>{cycle}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <span style={CAP}>{t('bla.renew')}</span>
          <span data-testid="bla-renew">{renew}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gridColumn: 'span 2' }}>
          <span style={CAP}>{estL}</span>
          <span
            style={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
            data-testid="bla-est"
          >
            {est}
          </span>
        </div>
      </div>
      {s.canManage && (
        <div
          style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 6 }}
          data-testid="bla-actions"
        >
          <button
            type="button"
            style={BTN_PRI}
            data-testid="bla-chg"
            onClick={() => setDlg({ m: 'plan' })}
          >
            {t('bla.chg')}
          </button>
          <SoonButton style={BTN_SEC}>{t('bla.addon')}</SoonButton>
          {/* P1-ST3-T09 (PO 29 พ.ย. 2569): ไม่ชำระผ่านระบบ — ไม่มีปุ่ม "ชำระเงิน" (ลูกค้าโอนตรงถึง Innovera) */}
          {cancellable && (
            <button
              type="button"
              data-testid={s.cancelAtPeriodEnd ? 'bla-undo-cancel' : 'bla-cancel'}
              disabled={undo.isPending}
              onClick={() => (s.cancelAtPeriodEnd ? undo.mutate() : setDlg({ m: 'cancel' }))}
              style={{
                ...LINK,
                color: s.cancelAtPeriodEnd ? '#2257C4' : '#3B424C',
                fontWeight: s.cancelAtPeriodEnd ? 600 : 500,
                marginLeft: 'auto',
              }}
            >
              {s.cancelAtPeriodEnd ? t('bla.undoCancel') : t('bla.cancel')}
            </button>
          )}
        </div>
      )}
      {undo.error && (
        <span role="alert" style={{ color: '#B3322A', fontSize: 13 }}>
          {problemText(undo.error, t)}
        </span>
      )}
      {dlg?.m === 'plan' && (
        <PlanChangeDialog
          preselect={dlg.pre}
          onClose={close}
          onDone={(msg) => {
            close();
            setToast(msg);
          }}
        />
      )}
      {dlg?.m === 'cancel' && (
        <CancelDialog
          canExport={!!me.data?.account.canExportTenant}
          onClose={close}
          onDone={(msg) => {
            close();
            setToast(msg);
          }}
        />
      )}
      {toast && (
        <div role="status" className="set-toast">
          <span className="set-toast__ic">
            <Icon n="check" s={14} />
          </span>
          <span>{toast}</span>
        </div>
      )}
    </Section>
  );
}

function UsageRow({
  label,
  value,
  pct,
  note,
  onClick,
  testId,
}: {
  label: string;
  value: string;
  /** null = ไม่มีแถบ (ไม่จำกัด/ไม่มีโควตา) */
  pct: number | null;
  note?: string;
  onClick?: () => void;
  testId?: string;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-testid={testId}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
        {onClick ? (
          <button type="button" onClick={onClick} style={{ ...LINK, fontWeight: 500 }}>
            {label}
          </button>
        ) : (
          <span>{label}</span>
        )}
        <span
          style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: '#3B424C' }}
        >
          {value}
        </span>
      </div>
      {pct !== null && (
        <div style={{ height: 6, borderRadius: 3, background: '#EBEDE8', overflow: 'hidden' }}>
          <div
            data-testid={testId ? `${testId}-bar` : undefined}
            style={{
              height: '100%',
              width: `${Math.min(100, pct).toFixed(0)}%`,
              background: usageTone(pct),
            }}
          />
        </div>
      )}
      {note && <span style={SUBT}>{note}</span>}
    </div>
  );
}

function UsageCard({ s }: { s: Summary }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const veh = useActiveVehicles(open);
  const u = s.usage;
  const of = (used: string, q: number | null, unit: string) =>
    t('bla.use.of', { u: used, q: q === null ? t('bla.unlimited') : num(q), unit });
  const pctOf = (used: number, q: number | null) => (q ? (used / q) * 100 : null);
  return (
    <Section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h2 style={H2}>{t('bla.use.h')}</h2>
      <UsageRow
        testId="bla-use-veh"
        label={t('bla.use.veh')}
        value={of(num(u.activeVehicles), u.vehicleLimit, t('bla.unit.veh'))}
        pct={pctOf(u.activeVehicles, u.vehicleLimit)}
        note={t('usage.note')}
        onClick={() => setOpen(true)}
      />
      {/* ไม่มีโควตาพื้นที่ในเฟส 1 → แสดงยอดใช้อย่างเดียว ไม่มีแถบ */}
      <UsageRow
        testId="bla-use-pod"
        label={t('bla.use.pod')}
        value={t('bla.use.only', { u: u.podStorageGb.toFixed(1), unit: t('bla.unit.gb') })}
        pct={null}
      />
      <UsageRow
        testId="bla-use-conn"
        label={t('bla.use.conn')}
        value={of(num(u.connectors), u.connectorLimit, t('bla.unit.conn'))}
        pct={u.connectorEnabled ? pctOf(u.connectors, u.connectorLimit) : null}
        note={u.connectorEnabled ? undefined : t('bla.use.connNote')}
      />
      <UsageRow
        testId="bla-use-api"
        label={t('bla.use.api')}
        value={t('bla.use.only', { u: num(u.apiCalls), unit: t('bla.unit.req') })}
        pct={null}
        note={
          u.apiEnabled
            ? u.apiRateLimit !== null
              ? t('bla.use.apiNote', { n: num(u.apiRateLimit) })
              : undefined
            : t('bla.use.apiNa')
        }
      />
      {/* P2-ST2-T07 add-on Driver app คิดตามคนขับ active — แสดงเฉพาะบริษัทที่เปิด add-on (ประกอบจากแถวเดิมของการ์ด — D-83) */}
      {u.driverAppEnabled && (
        <UsageRow
          testId="bla-use-drv"
          label={t('bla.use.drv')}
          value={t('bla.use.only', { u: num(u.activeDrivers), unit: t('bla.unit.drv') })}
          pct={null}
          note={t('bla.use.drvNote')}
        />
      )}
      {veh.data && (
        <ActiveVehiclesDrawer open={open} usage={veh.data} onClose={() => setOpen(false)} />
      )}
    </Section>
  );
}

function modText(m: Mod, t: ReturnType<typeof useI18n>['t']): string {
  switch (m.state) {
    case 'included':
      return m.limit !== null
        ? num(m.limit)
        : m.type === 'boolean'
          ? t('bla.mod.has')
          : t('bla.unlimited');
    case 'addon':
      return t('bla.mod.addon');
    case 'grant':
      return t('bla.mod.grant');
    case 'addon_available':
      return t('bla.mod.addonAvail');
    case 'revoked':
      return t('bla.mod.revoked');
    default:
      return m.planName ? t('bla.mod.in', { p: m.planName }) : t('bla.mod.none');
  }
}

function ModulesCard({ s }: { s: Summary }) {
  const { t } = useI18n();
  const go = useNavigate();
  const cats = [...new Set(s.modules.map((m) => m.category))];
  return (
    <Section style={{ overflow: 'hidden' }}>
      <div
        style={{
          padding: '16px 20px',
          borderBottom: '1px solid #E4E6E0',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <h2 style={{ ...H2, flex: 1 }}>{t('bla.mod.h')}</h2>
        <span style={SUBT}>{t('bla.mod.note')}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))' }}>
        {cats.map((c) => (
          <div
            key={c}
            style={{
              padding: '12px 20px 16px',
              borderRight: '1px solid #E4E6E0',
              borderBottom: '1px solid #E4E6E0',
            }}
          >
            <div style={{ ...CAP, padding: '4px 0 6px' }}>{c}</div>
            {s.modules
              .filter((m) => m.category === c)
              .map((m) => {
                const ok = m.state === 'included' || m.state === 'addon' || m.state === 'grant';
                const color = ok ? '#17733F' : '#59606B';
                const page = m.state === 'locked' ? pathOfFeature(m.key) : undefined;
                return (
                  <div
                    key={m.key}
                    data-testid={`bla-mod-${m.key}`}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36 }}
                  >
                    <Icon n={ok ? 'check' : 'lock'} s={16} style={{ color, flexShrink: 0 }} />
                    {/* ชื่อโมดูลไม่ถูกบีบ: สถานะ + ลิงก์ขึ้นบรรทัดใหม่เองเมื่อคอลัมน์แคบ (แทนการหักชื่อหลายบรรทัด) */}
                    <div
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        columnGap: 10,
                      }}
                    >
                      <span style={{ flex: '1 1 160px', minWidth: 0 }}>
                        {m.nameTh}
                        {/* PLAN §11 ข้อ 2: ยังไม่มีโมดูลจริง — ป้ายแบบ Badge ของต้นแบบ (tone info + clock) [DECISION spec/12 §3] */}
                        {m.comingSoon && (
                          <span
                            data-testid={`bla-mod-soon-${m.key}`}
                            style={{
                              marginLeft: 8,
                              display: 'inline-flex',
                              verticalAlign: 'middle',
                            }}
                          >
                            <Badge label={t('bla.mod.soon')} tone="info" icon="clock" />
                          </span>
                        )}
                      </span>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 10,
                          marginLeft: 'auto',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span style={{ fontSize: 13, color, fontVariantNumeric: 'tabular-nums' }}>
                          {modText(m, t)}
                        </span>
                        {m.state === 'addon_available' && s.canManage && (
                          <SoonButton style={{ ...LINK, fontSize: 13 }}>
                            {t('bla.mod.buy')}
                          </SoonButton>
                        )}
                        {page && (
                          <button
                            type="button"
                            style={{ ...LINK, fontSize: 13 }}
                            onClick={() => go(page)}
                          >
                            {t('bla.mod.see')}
                          </button>
                        )}
                      </span>
                    </div>
                  </div>
                );
              })}
          </div>
        ))}
      </div>
    </Section>
  );
}

const PM_META: Record<string, { l: MessageKey; d: MessageKey; i: string }> = {
  card: { l: 'bla.pm.card', d: 'bla.pm.cardD', i: 'credit-card' },
  promptpay: { l: 'bla.pm.promptpay', d: 'bla.pm.promptpayD', i: 'qr-code' },
  transfer: { l: 'bla.pm.transfer', d: 'bla.pm.transferD', i: 'landmark' },
};

/**
 * วิธีชำระ (ต้นแบบ `bl.pms`) — R-04: แสดงเฉพาะช่องทางที่เปิดในค่าตั้ง `billing.paymentMethods` (เฟส 1 = โอน + แนบสลิป)
 * การชำระจริง (dialog "ชำระค่าบริการ") = P1-ST3-T04
 */
function PayMethods({ s }: { s: Summary }) {
  const { t } = useI18n();
  const methods = s.paymentMethods.filter((k) => PM_META[k]);
  const [sel, setSel] = useState(methods[0]);
  return (
    <Section style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 style={H2}>{t('bla.pm.h')}</h2>
      {methods.map((k) => {
        const m = PM_META[k]!;
        const on = sel === k;
        return (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={on}
            data-testid={`bla-pm-${k}`}
            onClick={() => setSel(k)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: 12,
              border: `1px solid ${on ? '#2257C4' : '#CDD1C8'}`,
              borderRadius: 10,
              background: on ? '#E9F0FA' : '#FFFFFF',
              cursor: 'pointer',
              textAlign: 'left',
              color: '#101418',
              font: 'inherit',
            }}
          >
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: '50%',
                border: `1.5px solid ${on ? '#2257C4' : '#C9CDC3'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: on ? '#2257C4' : 'transparent',
                }}
              />
            </span>
            <Icon n={m.i} s={18} style={{ color: '#3B424C' }} />
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontWeight: 500 }}>{t(m.l)}</span>
              <span style={SUBT}>{t(m.d)}</span>
            </div>
          </button>
        );
      })}
    </Section>
  );
}

function docTone(x: Doc): { k: MessageKey; c: string; bg: string; i: string } {
  if (x.status === 'paid') return { k: 'bla.doc.st.paid', ...TONE.ok };
  if (x.overdue) return { k: 'bla.doc.st.overdue', ...TONE.warn };
  if (x.status === 'partially_paid') return { k: 'bla.doc.st.partially_paid', ...TONE.warn };
  return { k: 'bla.doc.st.open', ...TONE.warn };
}

async function downloadPdf(x: Doc) {
  const r = await api.GET('/v1/billing/invoices/{id}/pdf', {
    params: { path: { id: x.id } },
    parseAs: 'blob',
  });
  if (!r.response.ok || !r.data) throw new Error(String(r.response.status));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(r.data as Blob);
  a.download = `${x.number.replace(/[^\w.-]/g, '_')}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** เอกสารจากผู้ให้บริการระบบ (ต้นแบบ `bl.inv`) — `platform_invoice` ของบริษัท (P1-ST3-T02) แยกจากเอกสารที่บริษัทออกให้ลูกค้าเอง */
function Documents() {
  const { t, lang } = useI18n();
  const q = useQuery({
    queryKey: ['billing', 'invoices'],
    queryFn: () => unwrap(api.GET('/v1/billing/invoices')),
  });
  const [err, setErr] = useState('');
  const rows = q.data?.data ?? [];
  return (
    <Section style={{ overflow: 'hidden' }}>
      <div
        style={{
          padding: '16px 20px',
          borderBottom: '1px solid #E4E6E0',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <h2 style={H2}>{t('bla.doc.h')}</h2>
        <span style={SUBT}>{t('bla.doc.sub')}</span>
      </div>
      {err && (
        <div role="alert" style={{ padding: '8px 20px', color: '#B3322A', fontSize: 13 }}>
          {err}
        </div>
      )}
      {q.isSuccess && rows.length === 0 && (
        <EmptyState icon="receipt" title={t('bla.doc.empty')} description={t('bla.doc.emptyD')} />
      )}
      {rows.map((x) => {
        const b = docTone(x);
        return (
          <div
            key={x.id}
            data-testid="bla-doc"
            style={{
              display: 'grid',
              // คอลัมน์ป้ายสถานะกว้างคงที่ → ยอดตรงคอลัมน์ทุกแถว และรายการไม่ถูกบีบตามความกว้างป้าย
              gridTemplateColumns: '150px minmax(0,1fr) 110px 118px 32px',
              gap: 12,
              alignItems: 'center',
              padding: '10px 20px',
              borderBottom: '1px solid #E4E6E0',
            }}
          >
            <span style={{ color: '#2257C4', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
              {x.number}
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {x.description ?? t('bla.doc.item', { m: formatMonth(x.period, lang) })}
              </span>
              <span style={SUBT}>{formatDate(new Date(`${x.issueDate}T00:00:00`), lang)}</span>
            </div>
            <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {formatMoney(x.total)}
            </span>
            <span style={{ ...PILL, background: b.bg, color: b.c }}>
              <Icon n={b.i} s={12} />
              {t(b.k)}
            </span>
            <button
              type="button"
              aria-label={t('bla.doc.pdf')}
              title={x.hasPdf ? t('bla.doc.pdf') : t('bla.doc.noPdf')}
              disabled={!x.hasPdf}
              onClick={() => {
                setErr('');
                downloadPdf(x).catch(() => setErr(t('bla.doc.pdfFail')));
              }}
              style={{
                width: 32,
                height: 32,
                border: 0,
                borderRadius: 999,
                background: 'transparent',
                color: '#3B424C',
                cursor: x.hasPdf ? 'pointer' : 'not-allowed',
                opacity: x.hasPdf ? 1 : 0.4,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon n="download" s={16} />
            </button>
          </div>
        );
      })}
    </Section>
  );
}

/**
 * ข้อมูลผู้ซื้อบนเอกสาร + อีเมลรับเอกสาร (spec/01 §8 `BillingContact`) — ต้นแบบไม่มีส่วนนี้
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] ประกอบจากการ์ดแบบ "สถานะ API" ของต้นแบบ (แถว label 160px | ค่า) + ปุ่ม "แก้ไข" → Drawer มาตรฐาน
 */
function ContactCard({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  const q = useQuery({
    queryKey: ['billing', 'contact'],
    queryFn: async () => {
      const r = await api.GET('/v1/billing/contact');
      const data = await unwrap(Promise.resolve(r));
      return { data, etag: r.response.headers.get('etag') ?? undefined };
    },
  });
  const [edit, setEdit] = useState(false);
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3000);
    return () => clearTimeout(h);
  }, [toast]);
  const c = q.data?.data;
  const branch = (code: string) =>
    code === '00000' ? t('bla.ct.branchHq') : t('bla.ct.branchN', { c: code });
  const rows: [MessageKey, string][] = c
    ? [
        ['bla.ct.name', c.name],
        ['bla.ct.taxId', c.taxId || '—'],
        ['bla.ct.branch', branch(c.branchCode)],
        ['bla.ct.address', c.address || '—'],
        ['bla.ct.emails', c.emails.join(', ') || '—'],
      ]
    : [];
  return (
    <Section style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
          <h2 style={H2}>{t('bla.ct.h')}</h2>
          <span style={SUBT}>{t('bla.ct.sub')}</span>
        </div>
        {canManage && c && (
          <button
            type="button"
            style={LINK}
            onClick={() => setEdit(true)}
            data-testid="bla-ct-edit"
          >
            {t('common.edit')}
          </button>
        )}
      </div>
      {c && (
        <div style={{ display: 'flex', flexDirection: 'column' }} data-testid="bla-ct">
          {rows.map(([k, v]) => (
            <div
              key={k}
              style={{
                display: 'grid',
                gridTemplateColumns: '160px minmax(0,1fr)',
                gap: 12,
                padding: '8px 0',
                borderTop: '1px solid #EBEDE8',
              }}
            >
              <span style={CAP}>{t(k)}</span>
              <span style={{ wordBreak: 'break-word' }}>{v}</span>
            </div>
          ))}
          {c.isDefault && (
            <span style={{ ...SUBT, paddingTop: 8, borderTop: '1px solid #EBEDE8' }}>
              {t('bla.ct.default')}
            </span>
          )}
        </div>
      )}
      {edit && c && (
        <ContactDrawer
          c={c}
          etag={q.data?.etag}
          onClose={() => setEdit(false)}
          onSaved={() => {
            setEdit(false);
            setToast(t('bla.ct.saved'));
          }}
        />
      )}
      {toast && (
        <div role="status" className="set-toast">
          <span className="set-toast__ic">
            <Icon n="check" s={14} />
          </span>
          <span>{toast}</span>
        </div>
      )}
    </Section>
  );
}

function ContactDrawer({
  c,
  etag,
  onClose,
  onSaved,
}: {
  c: Contact;
  etag?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toForm = (x: Contact) => ({
    name: x.name,
    taxId: x.taxId,
    branchCode: x.branchCode,
    address: x.address,
    emails: x.emails.join(', '),
  });
  const [f, setF] = useState(() => toForm(c));
  // version ที่ฟอร์มนี้แก้จาก — ไม่ตาม query ที่โหลดใหม่ (กันบันทึกค่าเก่าทับการแก้ของคนอื่นด้วย ETag ใหม่)
  const [ver, setVer] = useState(etag);
  const m = useMutation({
    mutationFn: () =>
      unwrap(
        api.PUT('/v1/billing/contact', {
          body: {
            name: f.name.trim(),
            taxId: f.taxId.replace(/\D/g, ''),
            branchCode: f.branchCode.trim(),
            address: f.address.trim(),
            emails: f.emails
              .split(/[,\s]+/)
              .map((x) => x.trim())
              .filter(Boolean),
          },
          headers: ver ? { 'If-Match': ver } : {},
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['billing', 'contact'] });
      onSaved();
    },
    onError: (e) => {
      if (!isStale(e)) return;
      // 412 = คนอื่นบันทึกก่อน → แสดงข้อมูลล่าสุดในฟอร์ม (ทิ้งค่าที่ผู้ใช้พิมพ์) ให้แก้ใหม่ก่อนบันทึก — แบบ `loc.stale`
      void queryClient.invalidateQueries({ queryKey: ['billing', 'contact'] });
      void api.GET('/v1/billing/contact').then(async (r) => {
        if (!r.response.ok || !r.data) return;
        setF(toForm(r.data));
        setVer(r.response.headers.get('etag') ?? undefined);
      });
    },
  });
  const errs = fieldErrors(m.error, t);
  const emailErr =
    errs.emails ?? Object.entries(errs).find(([k]) => k.startsWith('emails['))?.[1] ?? undefined;
  const top = m.error
    ? isStale(m.error)
      ? t('bla.ct.stale')
      : Object.keys(errs).length
        ? null
        : problemText(m.error, t)
    : null;
  const text =
    (k: 'name' | 'taxId' | 'branchCode' | 'address' | 'emails', max: number) =>
    (p: { id: string; 'aria-invalid': boolean }) => (
      <TextInput
        {...p}
        value={f[k]}
        maxLength={max}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
      />
    );
  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('bla.ct.kind')}
      title={t('bla.ct.h')}
      subtitle={t('bla.ct.dr.sub')}
      labels={{ close: t('drawer.close'), more: t('drawer.more') }}
      footer={
        <DrawerFooterButtons
          secondary={[{ label: t('common.cancel'), onClick: onClose }]}
          primary={{
            label: t('common.save'),
            type: 'submit',
            form: 'bla-ct-form',
            disabled: m.isPending,
          }}
        />
      }
    >
      <form
        id="bla-ct-form"
        className="tms-kv"
        style={{ display: 'flex', flexDirection: 'column', gap: 14, borderBottom: 0 }}
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        {top && (
          <div role="alert" style={{ color: '#B3322A', fontSize: 13 }}>
            {top}
          </div>
        )}
        <Field label={t('bla.ct.name')} error={errs.name}>
          {text('name', 200)}
        </Field>
        <Field label={t('bla.ct.taxId')} error={errs.taxId}>
          {text('taxId', 17)}
        </Field>
        <Field label={t('bla.ct.branch')} error={errs.branchCode} hint={t('bla.ct.branchHint')}>
          {text('branchCode', 5)}
        </Field>
        <Field label={t('bla.ct.address')} error={errs.address}>
          {text('address', 500)}
        </Field>
        <Field label={t('bla.ct.emails')} error={emailErr} hint={t('bla.ct.emailsHint')}>
          {text('emails', 1300)}
        </Field>
      </form>
    </Drawer>
  );
}
