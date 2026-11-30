import type { components } from '@tms/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useState, type ReactNode } from 'react';
import { queryClient } from '../api';
import { formatDateTime, formatMoney, useI18n, type Lang } from '../i18n';
import type { MessageKey } from '../i18n/th';
import { useAuditText } from './Audit';
import { useTeam } from './Team';
import { ActionDialog, UserFacingError, type Field } from './Tenants';
import { can, consoleApi, cunwrap, useStaff, type StaffRole } from './session';

/**
 * P1-ST4-T02 แท็บ/การกระทำเพิ่มของ drawer ลูกค้า (ต้นแบบ Platform Console `ten` — vDrawer/tAct) แยกจาก Tenants.tsx
 * (ลดการชนกับงานการเงินที่แก้ไฟล์นั้น) · ทุกการกระทำส่ง `If-Match: "<version>"` (optimistic lock — 412 = "ข้อมูลถูกเปลี่ยนโดย …")
 */
type TenantDetail = components['schemas']['PlatformTenantDetailDto'];
type Override = components['schemas']['EntitlementOverrideDto'];
type OvRequest = components['schemas']['OverrideRequestDto'];
type Feature = components['schemas']['PlatformFeatureDto'];
type Entry = components['schemas']['PlatformAuditEntryDto'];

/** header optimistic lock ของการกระทำต่อลูกค้า */
export const ifMatch = (x: Pick<TenantDetail, 'version'>) => ({ 'If-Match': `"${x.version}"` });

/** ล้าง cache ลูกค้า (drawer + ตาราง) หลังการกระทำ */
export function refreshTenant(id: string) {
  void queryClient.invalidateQueries({ queryKey: ['console', 'tenants'] });
  void queryClient.invalidateQueries({ queryKey: ['console', 'tenant', id] });
}

function dmy(iso: string, lang: Lang) {
  const loc = lang === 'th' ? 'th-TH-u-ca-buddhist' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Bangkok',
  }).format(new Date(iso));
}
/** "2026-11" → "พ.ย. 2569" */
function ym(p: string, lang: Lang) {
  const loc = lang === 'th' ? 'th-TH-u-ca-buddhist' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${p}-01T00:00:00Z`),
  );
}

/** ส่วน kv ของต้นแบบ (`kv(L, o)`) */
export function Kv({ title, rows }: { title: string; rows: [string, string, string?][] }) {
  return (
    <section className="con-sec">
      <span className="con-sec__t">{title}</span>
      <div className="con-kv">
        {rows.map(([k, v, c]) => (
          <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span className="con-kv__k">{k}</span>
            <span className="con-kv__v" style={c ? { color: c } : undefined}>
              {v}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** แถวของต้นแบบ (`rows(t, L, empty)`: a = หัว · s = รอง · b = ขวา · ปุ่มท้ายแถว) */
function Row({ a, s, b, end }: { a: string; s?: string; b?: string; end?: ReactNode }) {
  return (
    <div className="con-row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto auto' }}>
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span style={{ fontWeight: 500 }}>{a}</span>
        {s ? <span style={{ fontSize: 12.5, color: '#59606B' }}>{s}</span> : null}
      </div>
      <span style={{ color: '#3B424C', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
        {b}
      </span>
      {end ?? <span />}
    </div>
  );
}

/** ปุ่มของต้นแบบ (`btns(t, L)` — แสดงเฉพาะที่บทบาททำได้ ตามเกณฑ์ตรวจรับ spec/01 §10.2) */
export function Btns({
  title,
  items,
}: {
  title?: string;
  items: { l: string; i: string; fn: () => void; danger?: boolean }[];
}) {
  if (!items.length) return null;
  return (
    <section className="con-sec">
      {title ? <span className="con-sec__t">{title}</span> : null}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {items.map((a) => (
          <button
            key={a.l}
            type="button"
            className={`con-sbtn${a.danger ? ' con-sbtn--danger' : ''}`}
            onClick={a.fn}
          >
            <Icon n={a.i} s={16} strokeWidth={1.8} />
            {a.l}
          </button>
        ))}
      </div>
    </section>
  );
}

const PLAN_CODES = ['start', 'std', 'biz', 'ent'];
export const planLabel = (t: (k: MessageKey) => string, code: string) =>
  PLAN_CODES.includes(code) ? t(`con.plan.${code}` as MessageKey) : code;

/**
 * แท็บ Subscription (ต้นแบบ `sub`: kv แพ็กเกจ/ราคา/รอบบิล/ส่วนลด/สถานะ/วิธีชำระ + rows Add-on)
 * P1-ST4-T04 rows Add-on = add-on ที่ซื้อ (ชื่อ · หน่วย/จำนวน · ฿ราคา snapshot) · ส่วนคูปอง + ปุ่ม "ใส่ Add-on" / "ใช้คูปอง"
 * ต่อท้ายแบบ rows/btns ของต้นแบบ [DECISION — lead 29 พ.ย. 2569, ย้อนได้ — spec/12 §3: ต้นแบบไม่มีที่ใส่ add-on/คูปองให้ลูกค้า]
 */
export function SubscriptionTab({ x, onToast }: { x: TenantDetail; onToast: (m: string) => void }) {
  const { t, lang } = useI18n();
  const s = x.subscription;
  const rows: [string, string, string?][] = [];
  if (s) {
    rows.push(
      [
        t('con.kv.plan'),
        t('con.kv.planV', {
          p: planLabel(t, s.planCode),
          n: s.planVersion,
          d: dmy(s.planVersionEffectiveFrom, lang),
        }),
      ],
      [
        t('con.kv.price'),
        s.pricePerVehicleMonthly
          ? t('con.kv.priceV', { p: formatMoney(s.pricePerVehicleMonthly) })
          : t('con.kv.priceContract'),
      ],
      [
        t('con.kv.cycle'),
        s.billingCycle === 'annual'
          ? t('con.kv.cycleA', { n: s.committedVehicles ?? 0 })
          : x.currentPeriodEnd
            ? t('con.kv.cycleMDay', {
                d: Number(
                  new Intl.DateTimeFormat('en-GB', {
                    day: 'numeric',
                    timeZone: 'Asia/Bangkok',
                  }).format(new Date(x.currentPeriodEnd)),
                ),
              })
            : t('con.kv.cycleM'),
      ],
      [
        t('con.kv.disc'),
        x.discount
          ? t('con.kv.discV', {
              p: Number(x.discount.percent).toString(),
              from: ym(x.discount.fromPeriod, lang),
              to: ym(x.discount.toPeriod, lang),
            })
          : '—',
      ],
      [t('con.kv.subStatus'), t(`tenantStatus.${s.status}` as MessageKey)],
      // P1-ST3-T09 (PO 29 พ.ย. 2569 · D-84) เก็บเงินนอกระบบ: วิธีชำระ = โอนตรงถึง Innovera · ใช้งานได้ถึง (ทีมงานตั้ง / วันหมดทดลอง)
      [t('con.kv.pay'), t('con.kv.payDirect')],
      [
        t('con.kv.svc'),
        x.serviceUntil
          ? x.serviceExpired
            ? t('con.kv.svcExpiredV', { d: dmy(x.serviceUntil, lang) })
            : x.serviceUntilSet
              ? dmy(x.serviceUntil, lang)
              : t('con.kv.svcTrialV', { d: dmy(x.serviceUntil, lang) })
          : t('con.kv.svcNone'),
        x.serviceExpired ? '#B3322A' : undefined,
      ],
    );
    if (s.nextPlanCode)
      rows.push([t('con.kv.next'), t('con.kv.nextV', { p: planLabel(t, s.nextPlanCode) })]);
    if (s.cancelAtPeriodEnd) rows.push([t('con.kv.cancelEnd'), t('con.f.yes')]);
  }
  return (
    <>
      <Kv title={t('drawer.info')} rows={rows} />
      <AddOnSection x={x} onToast={onToast} />
    </>
  );
}

type SubAddOn = components['schemas']['SubscriptionAddOnDto'];
type SubCoupon = components['schemas']['SubscriptionCouponDto'];

/** rows "Add-on" + คูปองของลูกค้า + การกระทำ (owner/billing ใส่ · owner อนุมัติคูปองเกิน 20%) — P1-ST4-T04 */
function AddOnSection({ x, onToast }: { x: TenantDetail; onToast: (m: string) => void }) {
  const { t, lang } = useI18n();
  const me = useStaff().data;
  const role = me?.role as StaffRole | undefined;
  const [dlg, setDlg] = useState<
    | { k: 'add' }
    | { k: 'end'; a: SubAddOn }
    | { k: 'cp' }
    | { k: 'decide'; c: SubCoupon; ok: boolean }
    | { k: 'cancel'; c: SubCoupon }
    | { k: 'withdraw'; c: SubCoupon }
    | null
  >(null);
  const addOns = useQuery({
    queryKey: ['console', 'tenant', x.id, 'add-ons'],
    queryFn: () =>
      cunwrap(
        consoleApi.GET('/v1/platform/tenants/{id}/add-ons', { params: { path: { id: x.id } } }),
      ),
  });
  const coupons = useQuery({
    queryKey: ['console', 'tenant', x.id, 'coupons'],
    queryFn: () =>
      cunwrap(
        consoleApi.GET('/v1/platform/tenants/{id}/coupons', { params: { path: { id: x.id } } }),
      ),
  });
  const catalog = useQuery({
    queryKey: ['console', 'add-ons'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/add-ons')),
    enabled: dlg?.k === 'add',
  });
  const active = (addOns.data ?? []).filter((a) => a.active);
  const open = (coupons.data ?? []).filter((c) => c.status === 'pending' || c.status === 'active');
  const manage = can.addOn(role);
  const done = (m: string) => {
    setDlg(null);
    refreshTenant(x.id);
    void queryClient.invalidateQueries({ queryKey: ['console', 'add-ons'] });
    void queryClient.invalidateQueries({ queryKey: ['console', 'coupons'] });
    onToast(m);
  };
  const benefit = (c: SubCoupon) =>
    c.kind === 'percent'
      ? t('con.cp.benefitPct', { v: Number(c.value).toString(), n: c.cycles })
      : t('con.cp.benefitAmt', { v: formatMoney(c.value), n: c.cycles });
  return (
    <>
      <section className="con-sec">
        <span className="con-sec__t">{t('con.sec.addon')}</span>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {active.map((a) => (
            <Row
              key={a.id}
              a={a.nameTh}
              s={[
                a.quantity > 1 ? t('con.addon.qty', { u: a.unit, n: a.quantity }) : a.unit,
                ...(a.billing === 'one_time'
                  ? [t('con.addon.once', { m: ym(a.period, lang) })]
                  : []),
                // P2-ST2-T07 นับตามการใช้จริง: ยอด = ราคา × คนขับ active ของเดือนนี้
                ...(a.billing === 'metered' && a.meteredUnits !== null
                  ? [t('con.addon.metered', { n: a.meteredUnits })]
                  : []),
              ].join(' · ')}
              b={a.amount === null ? '—' : t('con.fin.baht', { n: formatMoney(a.amount) })}
              end={
                manage && a.endable ? (
                  <button
                    type="button"
                    className="con-rowbtn con-rowbtn--danger"
                    onClick={() => setDlg({ k: 'end', a })}
                  >
                    {t('con.addon.end')}
                  </button>
                ) : undefined
              }
            />
          ))}
          {addOns.isSuccess && !active.length && (
            <span style={{ color: '#59606B' }}>{t('con.addon.empty')}</span>
          )}
          {addOns.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
        </div>
      </section>
      <section className="con-sec">
        <span className="con-sec__t">{t('con.sec.coupon')}</span>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {open.map((c) => (
            <Row
              key={c.id}
              a={`${c.code} · ${benefit(c)}`}
              s={
                c.status === 'pending'
                  ? t('con.cp.pendingS', { n: c.requestedBy?.name ?? '—', why: c.reason })
                  : t('con.cp.activeS', {
                      from: ym(c.fromPeriod!, lang),
                      to: ym(c.toPeriod!, lang),
                    })
              }
              b={t(`con.scp.st.${c.status}` as MessageKey)}
              end={
                can.couponApprove(role) ? (
                  c.status === 'pending' ? (
                    <span style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="con-rowbtn"
                        onClick={() => setDlg({ k: 'decide', c, ok: true })}
                      >
                        {t('con.act.approve')}
                      </button>
                      <button
                        type="button"
                        className="con-rowbtn con-rowbtn--danger"
                        onClick={() => setDlg({ k: 'decide', c, ok: false })}
                      >
                        {t('con.act.reject')}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="con-rowbtn con-rowbtn--danger"
                      onClick={() => setDlg({ k: 'cancel', c })}
                    >
                      {t('con.cp.cancel')}
                    </button>
                  )
                ) : c.status === 'pending' && me?.id && c.requestedBy?.id === me.id ? (
                  <button
                    type="button"
                    className="con-rowbtn con-rowbtn--danger"
                    onClick={() => setDlg({ k: 'withdraw', c })}
                  >
                    {t('con.cp.withdraw')}
                  </button>
                ) : undefined
              }
            />
          ))}
          {coupons.isSuccess && !open.length && (
            <span style={{ color: '#59606B' }}>{t('con.cp.none')}</span>
          )}
        </div>
      </section>
      <Btns
        items={
          manage
            ? [
                { l: t('con.addon.add'), i: 'plus', fn: () => setDlg({ k: 'add' }) },
                { l: t('con.cp.apply'), i: 'ticket-percent', fn: () => setDlg({ k: 'cp' }) },
              ]
            : []
        }
      />
      {dlg?.k === 'add' &&
        (catalog.isLoading ? (
          <Loading />
        ) : (
          <ActionDialog
            title={t('con.addon.addT', { n: x.name })}
            desc={t('con.addon.addD')}
            fields={[
              {
                k: 'addOn',
                l: 'con.addon.f.addOn',
                type: 'sel',
                opts: (catalog.data ?? [])
                  .filter((a) => a.status === 'active')
                  .map((a) => ({
                    v: a.id,
                    l: `${a.nameTh} · ${t('con.fin.baht', { n: formatMoney(a.price) })} ${a.unit}`,
                  })),
              },
              { k: 'qty', l: 'con.addon.f.qty', type: 'in', im: 'numeric' },
            ]}
            init={{
              addOn: (catalog.data ?? []).find((a) => a.status === 'active')?.id ?? '',
              qty: '1',
            }}
            okL={t('con.addon.add')}
            check={(v) =>
              !v.addOn
                ? t('con.addon.f.pick')
                : !/^\d{1,4}$/.test(v.qty ?? '') || Number(v.qty) < 1
                  ? t('con.addon.f.qtyBad')
                  : ''
            }
            onClose={() => setDlg(null)}
            onOk={async (v, reason) => {
              await cunwrap(
                consoleApi.POST('/v1/platform/tenants/{id}/add-ons', {
                  params: { path: { id: x.id } },
                  headers: ifMatch(x),
                  body: { addOnId: v.addOn!, quantity: Number(v.qty), reason },
                }),
              );
              const n = catalog.data?.find((a) => a.id === v.addOn)?.nameTh ?? '';
              done(t('con.toast.addonAdded', { n }));
            }}
          />
        ))}
      {dlg?.k === 'end' && (
        <ActionDialog
          title={t('con.addon.endT', { n: dlg.a.nameTh })}
          desc={t('con.addon.endD')}
          okL={t('con.addon.end')}
          danger
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            await cunwrap(
              consoleApi.POST('/v1/platform/tenants/{id}/add-ons/{addOnRowId}/end', {
                params: { path: { id: x.id, addOnRowId: dlg.a.id } },
                headers: ifMatch(x),
                body: { reason },
              }),
            );
            done(t('con.toast.addonEnded', { n: dlg.a.nameTh }));
          }}
        />
      )}
      {dlg?.k === 'cp' && (
        <ActionDialog
          title={t('con.cp.applyT', { n: x.name })}
          desc={t(can.couponApprove(role) ? 'con.cp.applyDOwner' : 'con.cp.applyD', { p: 20 })}
          fields={[{ k: 'code', l: 'con.cp.f.code', type: 'in' }]}
          init={{ code: '' }}
          okL={t('con.cp.apply')}
          check={(v) =>
            /^[A-Za-z0-9_-]{3,32}$/.test(v.code?.trim() ?? '') ? '' : t('con.cp.f.codeBad')
          }
          onClose={() => setDlg(null)}
          onOk={async (v, reason) => {
            const r = await cunwrap(
              consoleApi.POST('/v1/platform/tenants/{id}/coupons', {
                params: { path: { id: x.id } },
                headers: ifMatch(x),
                body: { code: v.code!.trim().toUpperCase(), reason },
              }),
            );
            done(
              t(r.status === 'pending' ? 'con.toast.cpPending' : 'con.toast.cpApplied', {
                c: r.code,
              }),
            );
          }}
        />
      )}
      {dlg?.k === 'decide' && (
        <ActionDialog
          title={t(dlg.ok ? 'con.cp.apT' : 'con.cp.rjT', { c: dlg.c.code })}
          desc={
            dlg.ok
              ? t('con.cp.apD', { n: dlg.c.requestedBy?.name ?? '—', v: benefit(dlg.c) })
              : t('con.cp.rjD')
          }
          okL={t(dlg.ok ? 'con.act.approve' : 'con.act.reject')}
          danger={!dlg.ok}
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            const path = { id: x.id, couponRowId: dlg.c.id };
            await cunwrap(
              dlg.ok
                ? consoleApi.POST('/v1/platform/tenants/{id}/coupons/{couponRowId}/approve', {
                    params: { path },
                    headers: ifMatch(x),
                    body: { reason },
                  })
                : consoleApi.POST('/v1/platform/tenants/{id}/coupons/{couponRowId}/reject', {
                    params: { path },
                    headers: ifMatch(x),
                    body: { reason },
                  }),
            );
            done(t(dlg.ok ? 'con.toast.cpApplied' : 'con.toast.cpRejected', { c: dlg.c.code }));
          }}
        />
      )}
      {dlg?.k === 'withdraw' && (
        <ActionDialog
          title={t('con.cp.withdrawT', { c: dlg.c.code })}
          desc={t('con.cp.withdrawD')}
          okL={t('con.cp.withdraw')}
          danger
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            await cunwrap(
              consoleApi.POST('/v1/platform/tenants/{id}/coupons/{couponRowId}/withdraw', {
                params: { path: { id: x.id, couponRowId: dlg.c.id } },
                headers: ifMatch(x),
                body: { reason },
              }),
            );
            done(t('con.toast.cpWithdrawn', { c: dlg.c.code }));
          }}
        />
      )}
      {dlg?.k === 'cancel' && (
        <ActionDialog
          title={t('con.cp.cancelT', { c: dlg.c.code })}
          desc={t('con.cp.cancelD')}
          okL={t('con.cp.cancel')}
          danger
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            await cunwrap(
              consoleApi.POST('/v1/platform/tenants/{id}/coupons/{couponRowId}/cancel', {
                params: { path: { id: x.id, couponRowId: dlg.c.id } },
                headers: ifMatch(x),
                body: { reason },
              }),
            );
            done(t('con.toast.cpCancelled', { c: dlg.c.code }));
          }}
        />
      )}
    </>
  );
}

/** ค่าของ override ตามต้นแบบ ("Feature = ค่า") */
function ovValue(t: (k: MessageKey) => string, o: { mode: string | null; limit: number | null }) {
  if (o.mode === 'revoke') return t('con.ovr.revoke');
  if (o.mode === 'set_limit' || o.limit != null) return String(o.limit ?? '');
  return t('con.ovr.grant');
}

/** แท็บ สิทธิ์พิเศษ (ต้นแบบ `ovr`: rows "สิทธิ์พิเศษที่ใช้อยู่" + ปุ่ม "เพิ่มสิทธิ์พิเศษ") + คำขอรออนุมัติ (support/billing → owner) */
export function OverridesTab({ x, onToast }: { x: TenantDetail; onToast: (m: string) => void }) {
  const { t, lang } = useI18n();
  const role = useStaff().data?.role as StaffRole | undefined;
  const [dlg, setDlg] = useState<
    { k: 'add' } | { k: 'rm'; o: Override } | { k: 'decide'; r: OvRequest; ok: boolean } | null
  >(null);
  const ov = useQuery({
    queryKey: ['console', 'tenant', x.id, 'overrides'],
    queryFn: () =>
      cunwrap(
        consoleApi.GET('/v1/platform/tenants/{id}/entitlement-overrides', {
          params: { path: { id: x.id } },
        }),
      ),
  });
  const reqs = useQuery({
    queryKey: ['console', 'tenant', x.id, 'override-requests'],
    queryFn: () =>
      cunwrap(
        consoleApi.GET('/v1/platform/tenants/{id}/entitlement-override-requests', {
          params: { path: { id: x.id } },
        }),
      ),
  });
  const pending = (reqs.data ?? []).filter((r) => r.status === 'pending');
  // คำขอที่ตัดสินแล้วล่าสุด (ผู้ขอเห็นเหตุผลที่อนุมัติ/ปฏิเสธ) — 5 รายการ
  const decided = (reqs.data ?? []).filter((r) => r.status !== 'pending').slice(0, 5);
  const done = () => {
    setDlg(null);
    refreshTenant(x.id);
  };
  const canAdd = can.override(role) || can.overrideRequest(role);
  return (
    <>
      <section className="con-sec">
        <span className="con-sec__t">{t('con.sec.ovr')}</span>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {(ov.data ?? []).map((o) => (
            <Row
              key={o.featureKey}
              a={`${o.featureName} = ${ovValue(t, o)}`}
              s={t('con.ovr.by', { why: o.reason, n: o.approvedByName ?? '—' })}
              b={
                o.expired
                  ? t('con.ovr.expired')
                  : o.expiresAt
                    ? t('con.ovr.exp', { d: dmy(o.expiresAt, lang) })
                    : dmy(o.createdAt, lang)
              }
              end={
                canAdd ? (
                  <button
                    type="button"
                    className="con-rowbtn con-rowbtn--danger"
                    onClick={() => setDlg({ k: 'rm', o })}
                  >
                    {t(can.override(role) ? 'con.act.ovRemove' : 'con.act.ovRemoveReq')}
                  </button>
                ) : undefined
              }
            />
          ))}
          {ov.isSuccess && !ov.data.length && (
            <span style={{ color: '#59606B' }}>{t('con.ovr.empty')}</span>
          )}
          {ov.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
        </div>
      </section>
      {pending.length > 0 && (
        <section className="con-sec">
          <span className="con-sec__t">{t('con.sec.ovrReq')}</span>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {pending.map((r) => (
              <Row
                key={r.id}
                a={
                  r.action === 'remove'
                    ? `${r.featureName} · ${t('con.ovr.rm')}`
                    : `${r.featureName} = ${ovValue(t, r)}`
                }
                s={t('con.ovr.reqS', {
                  why: r.reason,
                  n: r.requestedBy.name,
                  a: r.approver.name,
                })}
                b={dmy(r.createdAt, lang)}
                end={
                  can.override(role) ? (
                    <span style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="con-rowbtn"
                        onClick={() => setDlg({ k: 'decide', r, ok: true })}
                      >
                        {t('con.act.approve')}
                      </button>
                      <button
                        type="button"
                        className="con-rowbtn con-rowbtn--danger"
                        onClick={() => setDlg({ k: 'decide', r, ok: false })}
                      >
                        {t('con.act.reject')}
                      </button>
                    </span>
                  ) : undefined
                }
              />
            ))}
          </div>
        </section>
      )}
      {decided.length > 0 && (
        <section className="con-sec">
          <span className="con-sec__t">{t('con.sec.ovrDone')}</span>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {decided.map((r) => (
              <Row
                key={r.id}
                a={
                  r.action === 'remove'
                    ? `${r.featureName} · ${t('con.ovr.rm')}`
                    : `${r.featureName} = ${ovValue(t, r)}`
                }
                s={t('con.ovr.doneS', {
                  st: t(`con.ovr.st.${r.status}` as MessageKey),
                  n: r.decidedBy?.name ?? '—',
                  why: r.decisionReason ?? '—',
                })}
                b={r.decidedAt ? dmy(r.decidedAt, lang) : ''}
              />
            ))}
          </div>
        </section>
      )}
      <Btns
        items={canAdd ? [{ l: t('con.act.ovAdd'), i: 'plus', fn: () => setDlg({ k: 'add' }) }] : []}
      />
      {dlg?.k === 'add' && (
        <OverrideDialog
          x={x}
          onClose={() => setDlg(null)}
          onDone={(m) => {
            done();
            onToast(m);
          }}
        />
      )}
      {dlg?.k === 'rm' && (
        <OverrideRemoveDialog
          x={x}
          o={dlg.o}
          onClose={() => setDlg(null)}
          onDone={(m) => {
            done();
            onToast(m);
          }}
        />
      )}
      {dlg?.k === 'decide' && (
        <ActionDialog
          title={t(dlg.ok ? 'con.dlg.ovApT' : 'con.dlg.ovRjT', { f: dlg.r.featureName })}
          desc={
            dlg.ok
              ? t('con.dlg.ovApD', {
                  n: dlg.r.requestedBy.name,
                  v:
                    dlg.r.action === 'remove'
                      ? t('con.ovr.rm')
                      : `${dlg.r.featureName} = ${ovValue(t, dlg.r)}`,
                })
              : t('con.dlg.ovRjD')
          }
          okL={t(dlg.ok ? 'con.act.approve' : 'con.act.reject')}
          danger={!dlg.ok}
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            const opts = {
              params: { path: { id: x.id, requestId: dlg.r.id } },
              body: { reason },
            };
            await cunwrap(
              dlg.ok
                ? consoleApi.POST(
                    '/v1/platform/tenants/{id}/entitlement-override-requests/{requestId}/approve',
                    { ...opts, headers: ifMatch(x) },
                  )
                : consoleApi.POST(
                    '/v1/platform/tenants/{id}/entitlement-override-requests/{requestId}/reject',
                    opts,
                  ),
            );
            done();
            onToast(t(dlg.ok ? 'con.toast.ovAp' : 'con.toast.ovRj', { f: dlg.r.featureName }));
          }}
        />
      )}
    </>
  );
}

/** owner ที่อนุมัติได้ (ช่อง "ผู้อนุมัติ" ของต้นแบบ `ov`) */
function useApprovers() {
  const team = useTeam();
  return {
    loading: team.isLoading,
    list: (team.data ?? []).filter((s) => s.role === 'SUPER_ADMIN' && s.status === 'active'),
  };
}

/** ระหว่างโหลดตัวเลือก (ทีมงาน/ฟีเจอร์) — ไม่เปิด dialog ที่ค่าเริ่มยังว่าง (review: ข้อความ "ยังไม่มี owner" กะพริบ) */
function Loading() {
  const { t } = useI18n();
  return (
    <div className="con-modal">
      <div className="con-dialog" role="status" style={{ padding: 24 }}>
        {t('con.loading')}
      </div>
    </div>
  );
}

/** "เปิด" / "ปิด" / ตัวเลข → mode + limit (ต้นแบบ: ช่อง "ค่าใหม่" เช่น เปิด, ปิด, 40) */
function parseOvValue(
  v: string,
  f: Feature | undefined,
  t: (k: MessageKey) => string,
): { mode: 'grant' | 'revoke' | 'set_limit'; limit?: number } | string {
  const s = v.trim();
  if (!s) return t('con.f.ovValBad');
  if (s === t('con.ovr.grant')) return { mode: 'grant' };
  if (s === t('con.ovr.revoke')) return { mode: 'revoke' };
  if (/^\d{1,7}$/.test(s)) {
    if (f?.type === 'boolean') return t('con.f.ovValBool');
    return { mode: 'set_limit', limit: Number(s) };
  }
  return f?.type === 'boolean' ? t('con.f.ovValBool') : t('con.f.ovValBad');
}

/** เพิ่มสิทธิ์พิเศษ (ต้นแบบ `ov`) — owner ตั้งทันที · support/billing ส่งคำขอให้ owner ที่เลือกอนุมัติ */
function OverrideDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const me = useStaff().data;
  const owner = can.override(me?.role as StaffRole | undefined);
  const features = useQuery({
    queryKey: ['console', 'features'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/features')),
  });
  const list = (features.data ?? []).filter((f) => !f.isBasic);
  const ap = useApprovers();
  const approvers = ap.list;
  const fields: Field[] = [
    {
      k: 'f',
      l: 'con.f.feature',
      type: 'sel',
      opts: list.map((f) => ({ v: f.key, l: `${lang === 'th' ? f.nameTh : f.nameEn} · ${f.key}` })),
    },
    { k: 'v', l: 'con.f.ovVal', type: 'in', hint: t('con.f.ovValHint') },
    { k: 'e', l: 'con.f.expires', type: 'in', hint: t('con.f.expiresHint') },
    ...(owner
      ? []
      : [
          {
            k: 'a',
            l: 'con.f.approver' as MessageKey,
            type: 'sel' as const,
            opts: approvers.map((a) => ({ v: a.id, l: t('con.f.approverV', { n: a.name }) })),
          },
        ]),
  ];
  const expiry = (e: string) => {
    if (!e.trim()) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.trim())) return 'bad';
    const d = new Date(`${e.trim()}T23:59:59+07:00`);
    return Number.isNaN(d.getTime()) || d.getTime() <= Date.now() ? 'bad' : d.toISOString();
  };
  if (features.isLoading || ap.loading) return <Loading />;
  if (!list.length) return null;
  return (
    <ActionDialog
      title={t('con.dlg.ovT', { n: x.name })}
      desc={t('con.dlg.ovD')}
      fields={fields}
      init={{ f: list[0]!.key, v: t('con.ovr.grant'), e: '', a: approvers[0]?.id ?? '' }}
      okL={t(owner ? 'con.dlg.ovOk' : 'con.dlg.ovReqOk')}
      check={(v) => {
        const p = parseOvValue(
          v.v ?? '',
          list.find((f) => f.key === v.f),
          t,
        );
        if (typeof p === 'string') return p;
        if (expiry(v.e ?? '') === 'bad') return t('con.f.expiresBad');
        if (!owner && !v.a) return t('con.f.noApprover');
        return '';
      }}
      onClose={onClose}
      onOk={async (v, reason) => {
        const p = parseOvValue(
          v.v ?? '',
          list.find((f) => f.key === v.f),
          t,
        );
        if (typeof p === 'string') throw new UserFacingError(p);
        const e = expiry(v.e ?? '');
        const expiresAt = e === 'bad' ? null : e;
        if (owner) {
          await cunwrap(
            consoleApi.PUT('/v1/platform/tenants/{id}/entitlement-overrides/{featureKey}', {
              params: { path: { id: x.id, featureKey: v.f! } },
              headers: ifMatch(x),
              body: { ...p, ...(expiresAt ? { expiresAt } : {}), reason },
            }),
          );
          void queryClient.invalidateQueries({
            queryKey: ['console', 'tenant', x.id, 'overrides'],
          });
          onDone(t('con.toast.ov'));
        } else {
          await cunwrap(
            consoleApi.POST('/v1/platform/tenants/{id}/entitlement-override-requests', {
              params: { path: { id: x.id } },
              body: {
                featureKey: v.f!,
                action: 'set',
                ...p,
                ...(expiresAt ? { expiresAt } : {}),
                approverId: v.a!,
                reason,
              },
            }),
          );
          void queryClient.invalidateQueries({
            queryKey: ['console', 'tenant', x.id, 'override-requests'],
          });
          onDone(t('con.toast.ovReq', { n: approvers.find((a) => a.id === v.a)?.name ?? '—' }));
        }
      }}
    />
  );
}

/** ลบสิทธิ์พิเศษ — owner ลบทันที · support/billing ส่งคำขอลบ */
function OverrideRemoveDialog({
  x,
  o,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  o: Override;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t } = useI18n();
  const owner = can.override(useStaff().data?.role as StaffRole | undefined);
  const ap = useApprovers();
  const approvers = ap.list;
  if (ap.loading) return <Loading />;
  return (
    <ActionDialog
      title={t('con.dlg.ovRmT', { f: o.featureName })}
      desc={t('con.dlg.ovRmD')}
      danger
      fields={
        owner
          ? []
          : [
              {
                k: 'a',
                l: 'con.f.approver',
                type: 'sel',
                opts: approvers.map((a) => ({ v: a.id, l: t('con.f.approverV', { n: a.name }) })),
              },
            ]
      }
      init={{ a: approvers[0]?.id ?? '' }}
      check={(v) => (!owner && !v.a ? t('con.f.noApprover') : '')}
      okL={t(owner ? 'con.act.ovRemove' : 'con.dlg.ovReqOk')}
      onClose={onClose}
      onOk={async (v, reason) => {
        if (owner) {
          await cunwrap(
            consoleApi.POST('/v1/platform/tenants/{id}/entitlement-overrides/{featureKey}/remove', {
              params: { path: { id: x.id, featureKey: o.featureKey } },
              headers: ifMatch(x),
              body: { reason },
            }),
          );
          void queryClient.invalidateQueries({
            queryKey: ['console', 'tenant', x.id, 'overrides'],
          });
          onDone(t('con.toast.ovRm', { f: o.featureName }));
        } else {
          await cunwrap(
            consoleApi.POST('/v1/platform/tenants/{id}/entitlement-override-requests', {
              params: { path: { id: x.id } },
              body: { featureKey: o.featureKey, action: 'remove', approverId: v.a!, reason },
            }),
          );
          void queryClient.invalidateQueries({
            queryKey: ['console', 'tenant', x.id, 'override-requests'],
          });
          onDone(t('con.toast.ovReq', { n: approvers.find((a) => a.id === v.a)?.name ?? '—' }));
        }
      }}
    />
  );
}

/** ต่อนาทีของโปรไฟล์ rate limit (ตรงกับ apps/api/src/http/rate-limit/profiles.ts — tenant.rate × 60) */
const PROFILE_PER_MIN: Record<string, number> = { standard: 3000, high: 6000 };

/**
 * แท็บ API / AI (ต้นแบบ `api`) — ส่วน AI/MCP นอกเฟส (D-48) จึงแสดงเฉพาะ Open API (REST) · ข้อมูลจาก `/v1/platform/api-usage`
 * (30 วันล่าสุด) · ปุ่ม ปิด/เปิด API (owner + support) · ปรับ rate limit (owner)
 */
export function ApiTab({ x, onToast }: { x: TenantDetail; onToast: (m: string) => void }) {
  const { t } = useI18n();
  const role = useStaff().data?.role as StaffRole | undefined;
  const [dlg, setDlg] = useState<'tog' | 'rate' | null>(null);
  const u = useQuery({
    queryKey: ['console', 'api-usage'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/api-usage')),
  });
  const r = u.data?.rows.find((row) => row.tenantId === x.id);
  const num = (n: number) => n.toLocaleString('en-US');
  const rows: [string, string, string?][] = [
    [
      t('con.kv.apiRest'),
      r && !r.apiInPlan ? t('con.apiu.notInPlan') : t(x.apiDisabled ? 'con.f.off' : 'con.f.on'),
      x.apiDisabled ? '#B3322A' : undefined,
    ],
    [
      t('con.kv.rate'),
      r
        ? `${t('con.apiu.perMin', { n: num(r.rateLimit.tenantPerMinute) })}${r.rateLimit.override ? ` · ${t('con.apiu.override')}` : ''}`
        : '—',
    ],
    [t('con.kv.rest30'), r ? t('con.apiu.times', { n: num(r.requests) }) : '—'],
    [t('con.kv.err'), r ? `${num(r.errors4xx)} / ${num(r.errors5xx)}` : '—'],
    [
      t('con.kv.p95'),
      r?.p95Ms != null
        ? t(r.p95Over ? 'con.apiu.msOver' : 'con.apiu.ms', { n: num(r.p95Ms) })
        : '—',
    ],
    [t('con.kv.th'), r ? num(r.throttled) : '—'],
  ];
  const items: { l: string; i: string; fn: () => void; danger?: boolean }[] = [];
  if (can.api(role))
    items.push({
      l: t(x.apiDisabled ? 'con.apiu.onOk' : 'con.apiu.offOk'),
      i: 'plug',
      fn: () => setDlg('tog'),
      danger: !x.apiDisabled,
    });
  if (can.rateLimit(role))
    items.push({ l: t('con.act.rate'), i: 'gauge', fn: () => setDlg('rate') });
  return (
    <>
      <Kv title={t('drawer.info')} rows={rows} />
      <Btns items={items} />
      {dlg === 'tog' && (
        <ApiToggleDialog
          x={x}
          onClose={() => setDlg(null)}
          onDone={(m) => {
            setDlg(null);
            onToast(m);
          }}
        />
      )}
      {dlg === 'rate' && (
        <ApiRateDialog
          x={x}
          onClose={() => setDlg(null)}
          onDone={(m) => {
            setDlg(null);
            onToast(m);
          }}
        />
      )}
    </>
  );
}

/** ปิด/เปิด Open API (togSvc ของต้นแบบ — ข้อความเดียวกับหน้า "การใช้งาน API") */
function ApiToggleDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t } = useI18n();
  const off = !x.apiDisabled;
  return (
    <ActionDialog
      title={t(off ? 'con.apiu.offT' : 'con.apiu.onT', { n: x.name })}
      desc={t(off ? 'con.apiu.offD' : 'con.apiu.onD')}
      danger={off}
      okL={t(off ? 'con.apiu.offOk' : 'con.apiu.onOk')}
      onClose={onClose}
      onOk={async (_v, reason) => {
        const opts = { params: { path: { id: x.id } }, headers: ifMatch(x), body: { reason } };
        await cunwrap(
          off
            ? consoleApi.POST('/v1/platform/tenants/{id}/api/disable', opts)
            : consoleApi.POST('/v1/platform/tenants/{id}/api/enable', opts),
        );
        refreshTenant(x.id);
        void queryClient.invalidateQueries({ queryKey: ['console', 'api-usage'] });
        onDone(t(off ? 'con.apiu.toastOff' : 'con.apiu.toastOn', { n: x.name }));
      }}
    />
  );
}

/**
 * "ปิด API · rate limit" (ต้นแบบ `api`: Open API เปิด/ปิด + Rate limit) — ช่อง AI ตัดออก (นอกเฟส D-48) ·
 * rate limit เป็นโปรไฟล์ (ตามแพ็กเกจ / standard / high — PLT-116) แสดงเฉพาะ owner
 */
export function ApiRateDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t } = useI18n();
  const role = useStaff().data?.role as StaffRole | undefined;
  const canApi = can.api(role);
  const canRate = can.rateLimit(role);
  const perMin = (p: string) =>
    t('con.apiu.perMin', { n: (PROFILE_PER_MIN[p] ?? 0).toLocaleString('en-US') });
  const fields: Field[] = [
    ...(canApi
      ? [
          {
            k: 'a',
            l: 'con.f.api' as MessageKey,
            type: 'sel' as const,
            opts: [
              { v: 'on', l: t('con.f.on') },
              { v: 'off', l: t('con.f.off') },
            ],
          },
        ]
      : []),
    ...(canRate
      ? [
          {
            k: 'r',
            l: 'con.f.rate' as MessageKey,
            type: 'sel' as const,
            opts: [
              { v: '', l: t('con.f.ratePlan') },
              ...Object.keys(PROFILE_PER_MIN).map((p) => ({ v: p, l: `${p} · ${perMin(p)}` })),
            ],
          },
        ]
      : []),
  ];
  const init = { a: x.apiDisabled ? 'off' : 'on', r: x.rateLimitProfile ?? '' };
  return (
    <ActionDialog
      title={t('con.dlg.apiT', { n: x.name })}
      desc={t('con.dlg.apiD')}
      fields={fields}
      init={init}
      okL={t('common.save')}
      check={(v) => (v.a === init.a && v.r === init.r ? t('con.f.nothing') : '')}
      onClose={onClose}
      onOk={async (v, reason) => {
        let ver = x.version;
        if (canApi && v.a !== init.a) {
          const opts = {
            params: { path: { id: x.id } },
            headers: ifMatch({ version: ver }),
            body: { reason },
          };
          await cunwrap(
            v.a === 'off'
              ? consoleApi.POST('/v1/platform/tenants/{id}/api/disable', opts)
              : consoleApi.POST('/v1/platform/tenants/{id}/api/enable', opts),
          );
          ver += 1;
        }
        if (canRate && v.r !== init.r)
          await cunwrap(
            consoleApi.POST('/v1/platform/tenants/{id}/rate-limit', {
              params: { path: { id: x.id } },
              headers: ifMatch({ version: ver }),
              body: { profile: (v.r || null) as 'standard' | 'high' | null, reason },
            }),
          );
        refreshTenant(x.id);
        void queryClient.invalidateQueries({ queryKey: ['console', 'api-usage'] });
        onDone(t('con.toast.api', { n: x.name }));
      }}
    />
  );
}

/** ขยายทดลองใช้ (ต้นแบบ `trial`: +7/+14/+30 วัน · owner — docs/04 A6) */
export function TrialDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const days = [7, 14, 30];
  return (
    <ActionDialog
      title={t('con.dlg.trialT', { n: x.name })}
      desc={t('con.dlg.trialD', { d: x.trialEndsAt ? dmy(x.trialEndsAt, lang) : '—' })}
      // P1-ST3-T09 review ข้อ 7: ตั้งวันใช้งานได้ถึงไว้แล้ว — การเข้าระบบใช้วันนั้น ไม่ใช่วันหมดทดลอง
      warn={
        x.serviceUntilSet ? t('con.dlg.trialSvcW', { d: dmy(x.serviceUntilSet, lang) }) : undefined
      }
      fields={[
        {
          k: 'd',
          l: 'con.f.days',
          type: 'sel',
          opts: days.map((d) => ({ v: String(d), l: t('con.f.daysV', { n: d }) })),
        },
      ]}
      init={{ d: '7' }}
      okL={t('con.act.trial')}
      onClose={onClose}
      onOk={async (v, reason) => {
        await cunwrap(
          consoleApi.POST('/v1/platform/tenants/{id}/trial/extend', {
            params: { path: { id: x.id } },
            headers: ifMatch(x),
            body: { days: Number(v.d), reason },
          }),
        );
        refreshTenant(x.id);
        onDone(t('con.toast.trial', { n: x.name, d: v.d! }));
      }}
    />
  );
}

/**
 * P1-ST3-T09 ตั้งวันใช้งานได้ถึง (PO สั่ง 29 พ.ย. 2569 · D-84 — ลูกค้าโอนตรง ไม่ชำระผ่านระบบ) · owner + finance
 * ต้นแบบไม่มี dialog นี้ → ประกอบจาก vAct (`ask`: ช่องเลือก + ช่องกรอก + เหตุผล ≥ 10 ตัว) [DECISION — lead 29 พ.ย. 2569, ย้อนได้]
 * เลยวันนี้ของบริษัทที่หมดอายุ = กลับมาใช้งานได้ · ก่อนวันนี้ = หมดอายุทันที (warn ในกล่อง)
 */
export function ServiceUntilDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const init = { m: 'set', d: x.serviceUntilSet ?? x.serviceUntil ?? '' };
  return (
    <ActionDialog
      title={t('con.dlg.svcT', { n: x.name })}
      desc={t('con.dlg.svcD', {
        d: x.serviceUntil ? dmy(x.serviceUntil, lang) : t('con.kv.svcNone'),
      })}
      warn={x.serviceExpired ? t('con.dlg.svcW') : undefined}
      fields={(v) => [
        {
          k: 'm',
          l: 'con.f.svcMode',
          type: 'sel',
          opts: [
            { v: 'set', l: t('con.f.svcSet') },
            { v: 'clear', l: t('con.f.svcClear') },
          ],
        },
        ...(v.m === 'set'
          ? [
              {
                k: 'd',
                l: 'con.f.svcDate' as MessageKey,
                type: 'date' as const,
                // review ข้อ 12: วันที่ที่เลือกแบบไทย (พ.ศ.) ข้างช่องเลือกวันของเบราว์เซอร์
                hint:
                  v.d && /^\d{4}-\d{2}-\d{2}$/.test(v.d)
                    ? `${dmy(v.d, lang)} · ${t('con.f.svcHint')}`
                    : t('con.f.svcHint'),
              },
            ]
          : []),
      ]}
      init={init}
      okL={t('common.save')}
      // review ข้อ 12: ยังไม่ได้เปลี่ยนค่า = ปุ่มบันทึกกดไม่ได้เฉย ๆ (ไม่ขึ้นข้อความแดงก่อนกรอก)
      block={(v) =>
        v.m === 'clear' ? !x.serviceUntilSet : !v.d || v.d === (x.serviceUntilSet ?? '')
      }
      check={(v) => {
        const y = Number((v.d ?? '').slice(0, 4));
        if (v.m === 'set' && v.d && (!/^\d{4}-\d{2}-\d{2}$/.test(v.d) || y < 2000 || y > 2100))
          return t('con.f.svcBad');
        return '';
      }}
      onClose={onClose}
      onOk={async (v, reason) => {
        const r = await cunwrap(
          consoleApi.PUT('/v1/platform/tenants/{id}/service-until', {
            params: { path: { id: x.id } },
            headers: ifMatch(x),
            body: { serviceUntil: v.m === 'clear' ? null : v.d!, reason },
          }),
        );
        refreshTenant(x.id);
        onDone(
          r.effectiveServiceUntil
            ? t('con.toast.svc', { n: x.name, d: dmy(r.effectiveServiceUntil, lang) })
            : t('con.toast.svcNone', { n: x.name }),
        );
      }}
    />
  );
}

/** ให้ส่วนลด (ต้นแบบ `disc`: ส่วนลด (%) + ระยะเวลา 1/3/6/12 เดือน · 1–50% · ไม่ใช่ owner ≤ 20%) */
export function DiscountDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const role = useStaff().data?.role as StaffRole | undefined;
  const pctOk = (s: string) => /^\d{1,2}(\.\d{1,2})?$/.test(s.trim());
  return (
    <ActionDialog
      title={t('con.dlg.discT', { n: x.name })}
      desc={t('con.dlg.discD')}
      warn={
        x.discount
          ? t('con.dlg.discW', {
              p: Number(x.discount.percent).toString(),
              to: ym(x.discount.toPeriod, lang),
            })
          : undefined
      }
      fields={[
        { k: 'pc', l: 'con.f.pct', type: 'in', im: 'numeric' },
        {
          k: 'm',
          l: 'con.f.months',
          type: 'sel',
          opts: [1, 3, 6, 12].map((n) => ({ v: String(n), l: t('con.f.monthsV', { n }) })),
        },
      ]}
      init={{ pc: '10', m: '3' }}
      okL={t('con.act.disc')}
      check={(v) => {
        const s = (v.pc ?? '').trim();
        if (!pctOk(s) || Number(s) <= 0 || Number(s) > 50) return t('con.f.pctBad');
        return '';
      }}
      onClose={onClose}
      onOk={async (v, reason) => {
        await cunwrap(
          consoleApi.POST('/v1/platform/tenants/{id}/discount', {
            params: { path: { id: x.id } },
            headers: ifMatch(x),
            body: { percent: v.pc!.trim(), months: Number(v.m) as 1 | 3 | 6 | 12, reason },
          }),
        );
        refreshTenant(x.id);
        onDone(t('con.toast.disc', { p: v.pc!.trim(), n: x.name }));
      }}
    />
  );
}

/** แก้ข้อมูลภายใน: isInternal + sales ผู้ดูแล (spec/01 §10.2 — ต้นแบบไม่มี dialog นี้ ประกอบจาก vAct) · owner เท่านั้น */
export function ProfileDialog({
  x,
  onClose,
  onDone,
}: {
  x: TenantDetail;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t } = useI18n();
  const team = useTeam();
  const staff = (team.data ?? []).filter((s) => s.status === 'active');
  if (team.isLoading) return <Loading />;
  const init = { i: x.isInternal ? 'y' : 'n', s: x.salesOwner?.id ?? '' };
  return (
    <ActionDialog
      title={t('con.dlg.profT', { n: x.name })}
      desc={t('con.dlg.profD')}
      fields={[
        {
          k: 'i',
          l: 'con.f.internal',
          type: 'sel',
          opts: [
            { v: 'n', l: t('con.f.no') },
            { v: 'y', l: t('con.f.yes') },
          ],
        },
        {
          k: 's',
          l: 'con.f.sales',
          type: 'sel',
          opts: [{ v: '', l: t('con.f.none') }, ...staff.map((s) => ({ v: s.id, l: s.name }))],
        },
      ]}
      init={init}
      okL={t('common.save')}
      check={(v) => (v.i === init.i && v.s === init.s ? t('con.f.nothing') : '')}
      onClose={onClose}
      onOk={async (v, reason) => {
        await cunwrap(
          consoleApi.PATCH('/v1/platform/tenants/{id}', {
            params: { path: { id: x.id } },
            headers: ifMatch(x),
            body: {
              ...(v.i !== init.i ? { isInternal: v.i === 'y' } : {}),
              ...(v.s !== init.s ? { salesOwnerId: v.s || null } : {}),
              reason,
            },
          }),
        );
        refreshTenant(x.id);
        onDone(t('con.toast.profile', { n: x.name }));
      }}
    />
  );
}

/** แท็บ log (ต้นแบบ `log`: rows "Audit log ของลูกค้ารายนี้" — การกระทำ · รายละเอียด / ผู้ทำ · เหตุผล / เวลา) */
export function LogTab({ x }: { x: TenantDetail }) {
  const { t, lang } = useI18n();
  const { label, who, detail } = useAuditText();
  const list = useInfiniteQuery({
    queryKey: ['console', 'audit', { tenantId: x.id }],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      cunwrap(
        consoleApi.GET('/v1/platform/audit-logs', {
          params: { query: { tenantId: x.id, limit: 50, cursor: pageParam } },
        }),
      ),
    getNextPageParam: (p) => p.nextCursor ?? undefined,
  });
  const rows: Entry[] = list.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <section className="con-sec">
      <span className="con-sec__t">{t('con.sec.log')}</span>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {rows.map((e) => {
          const d = detail(e);
          return (
            <Row
              key={e.id}
              a={`${label(e.action)}${d !== '—' ? ` · ${d}` : ''}`}
              s={`${who(e)} · ${e.reason ?? '—'}`}
              b={formatDateTime(e.at, lang)}
            />
          );
        })}
        {list.isSuccess && !rows.length && (
          <span style={{ color: '#59606B' }}>{t('con.log.empty')}</span>
        )}
        {list.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
      </div>
      {list.hasNextPage && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button
            type="button"
            className="con-rowbtn"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {t('con.aud.more')}
          </button>
        </div>
      )}
    </section>
  );
}
