import type { components } from '@tms/contracts';
import { Icon, useEscapeLayer, useModalFocus } from '@tms/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, queryClient, unwrap } from '../../api';
import { formatDate, formatMoney, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { problemText } from '../master/problems';

type Options = components['schemas']['PlanOptionsDto'];
type Opt = components['schemas']['PlanOptionDto'];
type Proration = components['schemas']['PlanChangeProrationDto'];
type T = ReturnType<typeof useI18n>['t'];

/* ---------- ค่าจากต้นแบบ TMS v4 modal `BL` (สี/ขนาด/ระยะ) ---------- */
const SCRIM: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 72,
  background: 'rgba(16,20,24,.32)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
};
const BOX: CSSProperties = {
  width: 760,
  maxWidth: '100%',
  maxHeight: '90vh',
  overflowY: 'auto',
  background: '#FFFFFF',
  border: '1px solid #CDD1C8',
  borderRadius: 16,
  boxShadow: '0 18px 44px rgba(16,20,24,.16)',
  display: 'flex',
  flexDirection: 'column',
};
const PRO: CSSProperties = {
  padding: '12px 14px',
  background: '#F7F8F5',
  border: '1px solid #E4E6E0',
  borderRadius: 10,
  color: '#3B424C',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};
const OK: CSSProperties = {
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
const CAP: CSSProperties = { fontSize: 12.5, fontWeight: 500, color: '#59606B' };

const baht = (t: T, v: string) =>
  t('bla.baht', { n: v.endsWith('.00') ? formatMoney(v).slice(0, -3) : formatMoney(v) });
const bahtFull = (t: T, v: string) => t('bla.baht', { n: formatMoney(v.replace(/^-/, '')) });
/** วันสุดท้ายที่ใช้งานได้ของรอบ (สิ้นรอบ = 00:00 ต้นรอบถัดไป → แสดงวันก่อนหน้า — ต้นแบบ "ครบรอบ 30 พ.ย.") */
export const lastDay = (iso: string) => new Date(new Date(iso).getTime() - 1);

/** กรอบ dialog ของต้นแบบ (หัว + คำอธิบาย + ปุ่มปิด · เนื้อหา · แถบปุ่ม "ปิด" + ปุ่มหลัก) */
function Shell({
  title,
  sub,
  onClose,
  okLabel,
  okDisabled,
  onOk,
  testId,
  children,
}: {
  title: string;
  sub: string;
  onClose: () => void;
  okLabel: string;
  okDisabled: boolean;
  onOk: () => void;
  testId: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  useEscapeLayer(true, onClose);
  const box = useRef<HTMLDivElement>(null);
  useModalFocus(true, box);
  return (
    <div style={SCRIM} onClick={onClose}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-modal-focus=""
        data-testid={testId}
        style={BOX}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '20px 24px 0', display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: '#13213F' }}>{title}</h2>
            <p style={{ margin: '4px 0 0', color: '#3B424C' }}>{sub}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            title={t('bla.dlg.close')}
            aria-label={t('bla.dlg.close')}
            style={{
              width: 32,
              height: 32,
              border: 0,
              borderRadius: 999,
              background: 'transparent',
              color: '#59606B',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon n="x" s={18} />
          </button>
        </div>
        <div style={{ padding: '16px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {children}
        </div>
        <div
          style={{
            padding: '14px 24px',
            borderTop: '1px solid #E4E6E0',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              height: 36,
              padding: '0 14px',
              border: 0,
              borderRadius: 999,
              background: 'transparent',
              color: '#3B424C',
              fontWeight: 500,
              cursor: 'pointer',
              font: 'inherit',
            }}
          >
            {t('bla.dlg.close')}
          </button>
          <button
            type="button"
            data-testid={`${testId}-ok`}
            disabled={okDisabled}
            onClick={onOk}
            style={{
              ...OK,
              opacity: okDisabled ? 0.5 : 1,
              cursor: okDisabled ? 'default' : 'pointer',
            }}
          >
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function Line({ icon, color, children }: { icon: string; color: string; children: ReactNode }) {
  return (
    <span style={{ display: 'flex', gap: 8 }}>
      <Icon n={icon} s={16} style={{ color, marginTop: 4, flexShrink: 0 }} />
      <span>{children}</span>
    </span>
  );
}

function ProrationText({ p, t }: { p: Proration; t: T }) {
  const diff = p.difference ?? '0.00';
  const less = diff.startsWith('-');
  return (
    <>
      <span data-testid="bla-pl-pro-head">
        {t(less ? 'bla.pl.pro.upLess' : 'bla.pl.pro.up', {
          n: p.to.days,
          d: p.daysInMonth,
          x: bahtFull(t, diff),
        })}
      </span>
      {[p.from, p.to].map((s) => (
        <span key={s.planCode} data-testid={`bla-pl-share-${s.planCode}`} style={{ fontSize: 13 }}>
          {t('bla.pl.pro.share', {
            p: s.planName,
            n: s.days,
            d: s.daysInMonth,
            m: s.monthly ? bahtFull(t, s.monthly) : '—',
            a: s.amount ? bahtFull(t, s.amount) : '—',
          })}
        </span>
      ))}
      {p.subtotal && (
        <span style={{ fontSize: 13 }}>
          {t('bla.pl.pro.total', { x: bahtFull(t, p.subtotal) })}
        </span>
      )}
    </>
  );
}

/**
 * dialog "เปลี่ยนแพ็กเกจ" (P1-ST3-T05 · PLT-092) — ตามต้นแบบ v4 `vBl` m=plan: การ์ดแพ็กเกจ + กล่องยอดตามสัดส่วน + ปุ่ม "เปลี่ยนเป็น…"
 * - อัปเกรด: ยอดเพิ่มตามสัดส่วน (n จาก d วัน) + แยกต่อแพ็กเกจ (เกณฑ์ตรวจรับ "15/30 ต่อแพ็กเกจ") · มีผลทันที
 * - ดาวน์เกรด: มีผลรอบถัดไป + ฟีเจอร์/โควตาที่จะเสีย + รายการเกินโควตา (spec — ต้นแบบไม่มีส่วนนี้ [DECISION spec/12 §3])
 * - ทดลองใช้: ยังไม่คิดเงิน · แพ็กเกจตกลงราคา: ติดต่อฝ่ายขาย
 */
export function PlanChangeDialog({
  preselect,
  onClose,
  onDone,
}: {
  preselect?: string | null;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const { t, lang } = useI18n();
  const q = useQuery({
    queryKey: ['billing', 'plan-options'],
    queryFn: () => unwrap(api.GET('/v1/billing/plan-options')),
  });
  const [sel, setSel] = useState<string | null>(preselect ?? null);
  const o = q.data;
  const cur = o?.plans.find((p) => p.isCurrent);
  const s = o?.plans.find((p) => p.code === (sel ?? o.currentPlanCode)) ?? cur;
  const d = (iso: string | null | undefined) => (iso ? formatDate(new Date(iso), lang) : '—');
  const m = useMutation({
    mutationFn: (planCode: string) =>
      unwrap(api.POST('/v1/billing/plan-change', { body: { planCode } })),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['billing'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      const name = o?.plans.find((p) => p.code === r.planCode)?.name ?? r.planCode;
      onDone(
        t(`bla.pl.done.${r.kind}` as MessageKey, {
          p: name,
          d: d(r.effectiveAt),
        }),
      );
    },
  });
  const keep = !!(s?.isCurrent && o?.pendingPlan);
  const selectTrial = !!(s?.isCurrent && o?.trial && !o.planSelected);
  const can =
    !!o &&
    !!s &&
    !o.blockedReason &&
    (s.direction === 'upgrade' || s.direction === 'downgrade' || keep || selectTrial);
  const okLabel = !s
    ? t('bla.chg')
    : s.direction === 'contact_sales'
      ? t('bla.pl.okSales')
      : keep
        ? t('bla.pl.okKeep', { p: s.name })
        : t('bla.pl.ok', { p: s.name });
  const sales = s?.direction === 'contact_sales';
  return (
    <Shell
      testId="bla-pl"
      title={t('bla.chg')}
      sub={o ? t('bla.pl.sub', { n: o.billableVehicles }) : ''}
      onClose={onClose}
      okLabel={okLabel}
      okDisabled={!sales && (!can || m.isPending)}
      onOk={() => {
        if (!s) return;
        if (sales) {
          onDone(t('land.price.salesSoon'));
          return;
        }
        if (can) m.mutate(s.code);
      }}
    >
      {q.isError && (
        <div role="alert" style={{ color: '#B3322A' }}>
          {problemText(q.error, t) ?? t('bla.err')}
        </div>
      )}
      {o && (
        <div
          style={{
            display: 'grid',
            // ต้นแบบมี 3 แพ็กเกจ = 3 คอลัมน์ · แคตตาล็อกจริง 4 แพ็กเกจ (docs/02 §2) = คอลัมน์ละแพ็กเกจ [DECISION spec/12 §3]
            gridTemplateColumns: `repeat(${Math.max(1, o.plans.length)},minmax(0,1fr))`,
            gap: 12,
          }}
        >
          {o.plans.map((p) => (
            <PlanCardBtn key={p.code} p={p} on={p.code === s?.code} onPick={() => setSel(p.code)} />
          ))}
        </div>
      )}
      {o && s && (
        <div style={PRO} data-testid="bla-pl-pro">
          {o.blockedReason ? (
            <span>{t(`bla.pl.block.${o.blockedReason}` as MessageKey)}</span>
          ) : s.isCurrent ? (
            <span>
              {o.pendingPlan
                ? t('bla.pl.pro.pending', {
                    p: o.pendingPlan.name,
                    d: d(o.pendingPlan.effectiveAt),
                  })
                : o.trial && !o.planSelected && o.periodEnd && s.pricePerVehicleMonthly
                  ? t('bla.pl.pro.trial', {
                      p: baht(t, s.pricePerVehicleMonthly),
                      d: d(o.periodEnd),
                    })
                  : t('bla.pl.pro.current')}
            </span>
          ) : sales ? (
            <span>{t('bla.pl.pro.sales')}</span>
          ) : o.trial ? (
            <span>
              {t('bla.pl.pro.trial', {
                p: s.pricePerVehicleMonthly ? baht(t, s.pricePerVehicleMonthly) : '—',
                d: d(o.periodEnd),
              })}
            </span>
          ) : s.proration ? (
            <ProrationText p={s.proration} t={t} />
          ) : s.direction === 'downgrade' ? (
            <span>
              {t('bla.pl.pro.down', {
                d: d(s.effectiveAt),
                p: cur?.name ?? '',
              })}
            </span>
          ) : (
            <span>{t('bla.pl.pro.current')}</span>
          )}
          {m.error && (
            <span role="alert" style={{ color: '#B3322A' }}>
              {problemText(m.error, t)}
            </span>
          )}
        </div>
      )}
      {o && s?.direction === 'downgrade' && !o.trial && !o.blockedReason && <Losses s={s} t={t} />}
    </Shell>
  );
}

function PlanCardBtn({ p, on, onPick }: { p: Opt; on: boolean; onPick: () => void }) {
  const { t } = useI18n();
  const veh =
    p.vehicleMax === null
      ? t('land.price.rangeOpen', { min: p.vehicleMin.toLocaleString('en-US') })
      : t('land.price.range', {
          min: p.vehicleMin.toLocaleString('en-US'),
          max: p.vehicleMax.toLocaleString('en-US'),
        });
  const mods = p.isFirst
    ? t('land.price.ptBasic')
    : p.addedFeatures.length
      ? t('land.price.ptPlus', {
          // PLAN §11 ข้อ 2: ฟีเจอร์ที่ยังไม่มีโมดูลจริงต่อท้าย "(เร็ว ๆ นี้)" แบบหน้าราคา
          list: p.addedFeatures
            .map((f) =>
              p.addedFeaturesComingSoon.includes(f) ? t('land.price.soonItem', { f }) : f,
            )
            .join(', '),
        })
      : '';
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={on}
      data-testid={`bla-pl-card-${p.code}`}
      style={{
        textAlign: 'left',
        padding: 16,
        border: `1px solid ${on ? '#2257C4' : '#CDD1C8'}`,
        boxShadow: on ? '0 0 0 1px #2257C4' : 'none',
        borderRadius: 12,
        background: '#FFFFFF',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        color: '#101418',
        minWidth: 0,
        font: 'inherit',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontWeight: 600, fontSize: 16, flex: 1 }}>{p.name}</span>
        {p.isCurrent && (
          <span
            style={{
              height: 22,
              padding: '0 8px',
              borderRadius: 999,
              background: '#EEF0EC',
              color: '#3B424C',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
            }}
          >
            {t('bla.pl.current')}
          </span>
        )}
      </div>
      <span style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
        {p.pricePerVehicleMonthly ? baht(t, p.pricePerVehicleMonthly) : t('bla.contactSales')}{' '}
        {p.pricePerVehicleMonthly && (
          <span style={{ fontSize: 12.5, fontWeight: 400, color: '#59606B' }}>
            {t('bla.pl.unit')}
          </span>
        )}
      </span>
      <span style={{ fontSize: 13, color: '#3B424C' }}>{veh}</span>
      {mods && <span style={{ fontSize: 12.5, color: '#59606B' }}>{mods}</span>}
    </button>
  );
}

/** ดาวน์เกรด: ฟีเจอร์/โควตาที่จะเสีย + รายการที่เกินโควตาใหม่ (PLT-092) */
function Losses({ s, t }: { s: Opt; t: T }) {
  const lim = (n: number | null) => (n === null ? t('bla.unlimited') : n.toLocaleString('en-US'));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="bla-pl-lost">
      <span style={CAP}>{t('bla.pl.lost.h')}</span>
      {s.lostFeatures.length === 0 && s.overQuota.length === 0 && (
        <Line icon="check" color="#17733F">
          {t('bla.pl.lost.none')}
        </Line>
      )}
      {s.lostFeatures.map((f) => (
        <Line key={f.key} icon="circle-minus" color="#B3322A">
          <span data-testid={`bla-pl-lost-${f.key}`}>
            {f.kind === 'limit'
              ? t('bla.pl.lost.limit', { f: f.nameTh, a: lim(f.fromLimit), b: lim(f.toLimit) })
              : f.kind === 'addon'
                ? t('bla.pl.lost.addon', { f: f.nameTh })
                : t('bla.pl.lost.removed', { f: f.nameTh, p: s.name })}
          </span>
        </Line>
      ))}
      {s.overQuota.map((x) => (
        <Line key={`o-${x.key}`} icon="circle-alert" color="#8F5500">
          <span data-testid={`bla-pl-over-${x.key}`}>
            {t('bla.pl.over', {
              f: x.nameTh,
              u: x.used.toLocaleString('en-US'),
              l: x.limit.toLocaleString('en-US'),
              o: x.over.toLocaleString('en-US'),
            })}
          </span>
        </Line>
      ))}
    </div>
  );
}

const WHYS = ['price', 'features', 'other_system', 'closing', 'other'] as const;

/**
 * dialog "ยกเลิกแพ็กเกจ" (P1-ST3-T05 · PLT-093) — ตามต้นแบบ v4 `vBl` m=cancel: ข้อเท็จจริง 4 ข้อ (ไม่มีค่าปรับ · เก็บข้อมูล 90 วัน ·
 * ส่งออกได้ · เปิดกลับได้) + เหตุผล (ตัวเลือก) · ช่องข้อความเพิ่มเติม = PLT-093 "ตัวเลือก + ข้อความ" (ต้นแบบไม่มี [DECISION spec/12 §3])
 */
export function CancelDialog({
  canExport,
  onClose,
  onDone,
}: {
  canExport: boolean;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const { t, lang } = useI18n();
  const go = useNavigate();
  const q = useQuery({
    queryKey: ['billing', 'plan-options'],
    queryFn: () => unwrap(api.GET('/v1/billing/plan-options')),
  });
  const [why, setWhy] = useState<(typeof WHYS)[number] | ''>('');
  const [note, setNote] = useState('');
  const o: Options | undefined = q.data;
  const end = o?.periodEnd ? lastDay(o.periodEnd) : null;
  const d = (x: Date | null) => (x ? formatDate(x, lang) : '—');
  const keepUntil =
    o?.periodEnd && end
      ? new Date(new Date(o.periodEnd).getTime() + o.retentionDays * 864e5)
      : null;
  const m = useMutation({
    mutationFn: () =>
      unwrap(
        api.POST('/v1/billing/cancel', {
          body: {
            reasonCode: why as (typeof WHYS)[number],
            ...(note.trim() ? { reason: note.trim() } : {}),
          },
        }),
      ),
    onSuccess: (r) => {
      void queryClient.invalidateQueries({ queryKey: ['billing'] });
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      onDone(t('bla.cx.done', { d: d(r.effectiveAt ? lastDay(r.effectiveAt) : end) }));
    },
  });
  const ready = !!why && (why !== 'other' || !!note.trim()) && !m.isPending;
  return (
    <Shell
      testId="bla-cx"
      title={t('bla.cx.h')}
      sub={t('bla.cx.sub', { d: d(end) })}
      onClose={onClose}
      okLabel={t('bla.cx.ok')}
      okDisabled={!ready}
      onOk={() => ready && m.mutate()}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <Line icon="check" color="#17733F">
          {t('bla.cx.f1')}
        </Line>
        <Line icon="check" color="#17733F">
          {t('bla.cx.f2', { n: o?.retentionDays ?? 90, d: d(keepUntil) })}
        </Line>
        <Line icon="check" color="#17733F">
          {t('bla.cx.f3')}
          {canExport && (
            <>
              {' '}
              <button
                type="button"
                onClick={() => go('/settings?sec=export')}
                style={{
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  color: '#2257C4',
                  fontWeight: 600,
                  cursor: 'pointer',
                  font: 'inherit',
                }}
              >
                {t('bla.cx.f3link')}
              </button>
            </>
          )}
        </Line>
        <Line icon="check" color="#17733F">
          {t('bla.cx.f4')}
        </Line>
      </div>
      <span style={CAP}>
        {t('bla.cx.why')} <span style={{ color: '#B3322A' }}>*</span>
      </span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {WHYS.map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={why === w}
            data-testid={`bla-cx-why-${w}`}
            onClick={() => setWhy(w)}
            style={{
              height: 36,
              padding: '0 14px',
              border: `1px solid ${why === w ? '#2257C4' : '#CDD1C8'}`,
              borderRadius: 999,
              background: why === w ? '#E9F0FA' : '#FFFFFF',
              cursor: 'pointer',
              color: '#101418',
              font: 'inherit',
            }}
          >
            {t(`bla.cx.why.${w}` as MessageKey)}
          </button>
        ))}
      </div>
      <label className="tms-field">
        <span className="tms-label">
          {why === 'other' ? t('bla.cx.noteReq') : t('bla.cx.note')}
        </span>
        <textarea
          className="tms-textarea"
          rows={2}
          maxLength={500}
          value={note}
          data-testid="bla-cx-note"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {m.error && (
        <div role="alert" style={{ color: '#B3322A' }}>
          {problemText(m.error, t)}
        </div>
      )}
    </Shell>
  );
}
