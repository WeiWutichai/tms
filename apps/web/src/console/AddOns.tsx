import type { components } from '@tms/contracts';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { queryClient } from '../api';
import { formatDate, formatMoney, useI18n, type Lang } from '../i18n';
import type { MessageKey } from '../i18n/th';
import { planLabel } from './TenantDrawerTabs';
import { ActionDialog, UserFacingError, type Field } from './Tenants';
import { can, consoleApi, cunwrap, useStaff } from './session';

/**
 * หน้า "Add-on และคูปอง" (pg === 'add' ในต้นแบบ Platform Console · P1-ST4-T04 · spec/01 §10.5 PLT-110/111)
 * - แท็บ `?tab=cp` = คูปอง (ไม่ระบุ = Add-on แท็บแรกของต้นแบบ) · ตัวเลขบนแท็บ = จำนวนแถว
 * - ปุ่มหัวหน้า "เพิ่ม Add-on" / "สร้างคูปอง" (acts ของต้นแบบ: ปุ่มน้ำเงิน · ไม่ใช่ owner = จาง + toast "เฉพาะ owner")
 * - ตารางคอลัมน์ตามต้นแบบ: Add-on · หน่วย · ราคา · ลูกค้าที่ซื้อ · ขายในแพ็กเกจ / รหัส · สิทธิประโยชน์ · เงื่อนไข · ใช้แล้ว · สถานะ
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] spec/12 §3: ต้นแบบเปิดแค่ toast "ฟอร์มสร้าง…" → ประกอบฟอร์มจาก dialog การกระทำ (vAct) ·
 * แถวของต้นแบบกดไม่ได้ (open: () => {}) → owner กดแถวเพื่อแก้ (ราคา/สถานะ add-on · วันหมดอายุ/จำนวนครั้ง/ปิดใช้คูปอง) ·
 * "บันทึกเป็นเวอร์ชันแพ็กเกจใหม่" ของต้นแบบไม่ทำ — ราคา add-on ใหม่มีผลกับการซื้อใหม่ ของเดิมเก็บ priceSnapshot (PLT-111)
 */
type AddOn = components['schemas']['AddOnDto'];
type Coupon = components['schemas']['CouponDto'];

type PlanCode = 'start' | 'std' | 'biz' | 'ent';
/** ลำดับแพ็กเกจจากถูกไปแพง (plan-catalog) — "ขายในแพ็กเกจ" = แพ็กเกจที่เลือกขึ้นไป */
const ORDER: PlanCode[] = ['start', 'std', 'biz', 'ent'];
const PLAN_OPTS = ['', ...ORDER];
const plansFrom = (p: string): PlanCode[] => (p ? ORDER.slice(ORDER.indexOf(p as PlanCode)) : []);
/** ชุดแพ็กเกจเท่ากันไหม — ว่าง = ทุกแพ็กเกจ = ระบุครบทุกแพ็กเกจ */
const samePlans = (a: readonly string[], b: readonly string[]) => {
  const n = (x: readonly string[]) =>
    (x.length ? ORDER.filter((p) => x.includes(p)) : ORDER).join();
  return n(a) === n(b);
};

export function useAddOnCatalog() {
  return useQuery({
    queryKey: ['console', 'add-ons'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/add-ons')),
  });
}

function refresh() {
  void queryClient.invalidateQueries({ queryKey: ['console', 'add-ons'] });
  void queryClient.invalidateQueries({ queryKey: ['console', 'coupons'] });
}

const TONE = {
  ok: { c: '#17733F', bg: '#E7F3EC', i: 'circle-check' },
  off: { c: '#59606B', bg: '#EEF0EC', i: 'circle' },
  warn: { c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' },
  info: { c: '#2257C4', bg: '#E9F0FA', i: 'info' },
};
export function Soft({ tone, label }: { tone: keyof typeof TONE; label: string }) {
  const x = TONE[tone];
  return (
    <span className="con-badge" style={{ background: x.bg, color: x.c }}>
      <Icon n={x.i} s={12} strokeWidth={1.8} />
      {label}
    </span>
  );
}

/** ป้ายเดียวแบบฟอร์ม: "ทุกแพ็กเกจ" / "Growth ขึ้นไป" (ชุดอื่นที่ไม่ต่อเนื่อง = รายชื่อ) */
function plansText(t: (k: MessageKey, v?: Record<string, string>) => string, codes: string[]) {
  if (!codes.length) return t('con.add.allPlans');
  const first = ORDER.find((p) => codes.includes(p))!;
  const tail = ORDER.slice(ORDER.indexOf(first));
  if (first === 'start' && tail.every((p) => codes.includes(p))) return t('con.add.allPlans');
  if (tail.length === codes.length && tail.every((p) => codes.includes(p)))
    return t('con.add.fromPlan', { p: planLabel(t, first) });
  return codes.map((c) => planLabel(t, c)).join(', ');
}

/** สิทธิประโยชน์ของคูปอง: "ลด 20% 3 เดือน" / "ลด ฿500 ต่อเดือน 2 เดือน" */
export function couponBenefit(
  t: (k: MessageKey, v?: Record<string, string | number>) => string,
  c: { kind: string; value: string; cycles: number },
) {
  return c.kind === 'percent'
    ? t('con.cp.benefitPct', { v: Number(c.value).toString(), n: c.cycles })
    : t('con.cp.benefitAmt', { v: formatMoney(c.value), n: c.cycles });
}

function couponCond(
  t: (k: MessageKey, v?: Record<string, string | number>) => string,
  c: Coupon,
  lang: Lang,
) {
  const parts = [
    c.planCodes.length
      ? t('con.cp.plans', { p: plansText(t, c.planCodes) })
      : t('con.add.allPlans'),
  ];
  if (c.expiresAt) parts.push(t('con.cp.until', { d: formatDate(new Date(c.expiresAt), lang) }));
  if (c.maxUses != null) parts.push(t('con.cp.max', { n: c.maxUses }));
  return parts.join(' · ');
}

const STATE_TONE: Record<string, keyof typeof TONE> = {
  active: 'ok',
  disabled: 'off',
  expired: 'off',
  exhausted: 'off',
};

export function AddOnsPage() {
  const { t, lang } = useI18n();
  const role = useStaff().data?.role;
  const owner = can.catalog(role);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'cp' ? 'cp' : 'addon';
  const [dlg, setDlg] = useState<
    | { k: 'newAddOn' }
    | { k: 'editAddOn'; a: AddOn }
    | { k: 'newCp' }
    | { k: 'editCp'; c: Coupon }
    | null
  >(null);
  const [toast, setToast] = useState('');
  const addons = useAddOnCatalog();
  const coupons = useQuery({
    queryKey: ['console', 'coupons'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/coupons')),
  });
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);
  const q = tab === 'cp' ? coupons : addons;
  const done = (m: string) => {
    setDlg(null);
    refresh();
    setToast(m);
  };
  const onAct = () => {
    if (!owner) return setToast(t('con.add.ownerOnly'));
    setDlg({ k: tab === 'cp' ? 'newCp' : 'newAddOn' });
  };
  const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;
  const cols: [MessageKey, 'right'?][] =
    tab === 'cp'
      ? [
          ['con.cp.col.code'],
          ['con.cp.col.benefit'],
          ['con.cp.col.cond'],
          ['con.cp.col.used', 'right'],
          ['con.cp.col.status'],
        ]
      : [
          ['con.add.col.name'],
          ['con.add.col.unit'],
          ['con.add.col.price', 'right'],
          ['con.add.col.used', 'right'],
          ['con.add.col.plans'],
        ];

  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.nav.add')}</h1>
          <p>{t('con.add.sub')}</p>
        </div>
        <button
          type="button"
          className="con-act con-act--pri"
          style={{ opacity: owner ? 1 : 0.5 }}
          onClick={onAct}
        >
          <Icon n="plus" s={16} strokeWidth={1.8} />
          {t(tab === 'cp' ? 'con.cp.create' : 'con.add.create')}
        </button>
      </div>
      <div className="con-tabs" role="tablist">
        {(
          [
            ['addon', t('con.add.tab.addon'), addons.data?.length ?? 0],
            ['cp', t('con.add.tab.cp'), coupons.data?.length ?? 0],
          ] as const
        ).map(([k, l, n]) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="con-tab"
            aria-selected={tab === k}
            onClick={() => k !== tab && setParams(k === 'cp' ? { tab: 'cp' } : {})}
          >
            {l}
            {n ? <span className="con-tab__n">{n}</span> : null}
          </button>
        ))}
      </div>
      <section className="con-card">
        <table className={`con-tbl${owner ? '' : ' con-tbl--static'}`}>
          <thead>
            <tr>
              {cols.map(([l, al]) => (
                <th key={l} style={al ? { textAlign: al } : undefined}>
                  {t(l)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.isLoading
              ? Array.from({ length: 4 }, (_, i) => (
                  <tr key={i} aria-hidden="true">
                    {[180, 110, 80, 70, 120].map((w, j) => (
                      <td key={j}>
                        <span className="con-skel" style={{ width: w }} />
                      </td>
                    ))}
                  </tr>
                ))
              : tab === 'cp'
                ? (coupons.data ?? []).map((c) => (
                    <tr
                      key={c.id}
                      onClick={owner ? () => setDlg({ k: 'editCp', c }) : undefined}
                      style={owner ? undefined : { cursor: 'default' }}
                    >
                      <td style={{ fontWeight: 600 }}>{c.code}</td>
                      <td>{couponBenefit(t, c)}</td>
                      <td>{couponCond(t, c, lang)}</td>
                      <td style={num}>{t('con.cp.usedN', { n: c.usedCount })}</td>
                      <td>
                        <Soft
                          tone={STATE_TONE[c.state] ?? 'off'}
                          label={t(`con.cp.st.${c.state}` as MessageKey)}
                        />
                      </td>
                    </tr>
                  ))
                : (addons.data ?? []).map((a) => (
                    <tr
                      key={a.id}
                      onClick={owner ? () => setDlg({ k: 'editAddOn', a }) : undefined}
                      style={owner ? undefined : { cursor: 'default' }}
                    >
                      <td style={{ fontWeight: 500 }}>{a.nameTh}</td>
                      <td>{a.unit}</td>
                      <td style={num}>{t('con.fin.baht', { n: formatMoney(a.price) })}</td>
                      <td style={num}>{t('con.add.usedN', { n: a.tenantsUsing })}</td>
                      <td>
                        {a.status === 'retired' ? t('con.add.retired') : plansText(t, a.planCodes)}
                      </td>
                    </tr>
                  ))}
            {q.isSuccess && !q.data.length && (
              <tr>
                <td colSpan={5} style={{ color: '#59606B' }}>
                  {t(tab === 'cp' ? 'con.cp.empty' : 'con.add.empty')}
                </td>
              </tr>
            )}
            {q.isError && (
              <tr>
                <td colSpan={5} style={{ color: '#59606B' }}>
                  {t('con.loadFailed')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      {dlg?.k === 'newAddOn' && <AddOnDialog onClose={() => setDlg(null)} onDone={done} />}
      {dlg?.k === 'editAddOn' && (
        <AddOnDialog a={dlg.a} onClose={() => setDlg(null)} onDone={done} />
      )}
      {dlg?.k === 'newCp' && <CouponDialog onClose={() => setDlg(null)} onDone={done} />}
      {dlg?.k === 'editCp' && <CouponDialog c={dlg.c} onClose={() => setDlg(null)} onDone={done} />}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;

/** ฟอร์มเพิ่ม/แก้ add-on (owner) — แก้ได้: ชื่อ หน่วย ราคา แพ็กเกจ สถานะ · รหัส/รอบคิดเงิน/ฟีเจอร์แก้ไม่ได้หลังสร้าง */
function AddOnDialog({
  a,
  onClose,
  onDone,
}: {
  a?: AddOn;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t } = useI18n();
  const planOpts = PLAN_OPTS.map((v) => ({
    v,
    l: v ? t('con.add.fromPlan', { p: planLabel(t, v) }) : t('con.add.allPlans'),
  }));
  const fields: Field[] = [
    ...(a
      ? []
      : ([
          { k: 'code', l: 'con.add.f.code', type: 'in', hint: t('con.add.f.codeHint') },
        ] as Field[])),
    { k: 'nameTh', l: 'con.add.f.name', type: 'in' },
    { k: 'unit', l: 'con.add.f.unit', type: 'in' },
    ...(a
      ? []
      : ([
          {
            k: 'billing',
            l: 'con.add.f.billing',
            type: 'sel',
            opts: [
              { v: 'monthly', l: t('con.add.billing.monthly') },
              { v: 'one_time', l: t('con.add.billing.one_time') },
            ],
          },
          {
            k: 'featureKey',
            l: 'con.add.f.feature',
            type: 'sel',
            opts: [
              { v: '', l: t('con.add.f.featureNone') },
              // P1-ST5-T06 (migration 0216): connector โปรแกรมบัญชี = `conn_acct` · `conn` = การเชื่อมต่อระบบภายนอก (ERP)
              { v: 'conn_acct', l: t('con.add.f.featureConnAcct') },
              { v: 'conn', l: t('con.add.f.featureConn') },
            ],
          },
        ] as Field[])),
    {
      k: 'price',
      l: 'con.add.f.price',
      type: 'in',
      im: 'numeric',
      hint: a ? t('con.add.f.priceHint') : undefined,
    },
    { k: 'plans', l: 'con.add.f.plans', type: 'sel', opts: planOpts },
    ...(a
      ? ([
          {
            k: 'status',
            l: 'con.add.f.status',
            type: 'sel',
            opts: [
              { v: 'active', l: t('con.add.st.active') },
              { v: 'retired', l: t('con.add.st.retired') },
            ],
          },
        ] as Field[])
      : []),
  ];
  const initPlan = a?.planCodes.length ? (ORDER.find((p) => a.planCodes.includes(p)) ?? '') : '';
  return (
    <ActionDialog
      title={a ? t('con.add.editT', { n: a.nameTh }) : t('con.add.create')}
      desc={a ? t('con.add.editD') : t('con.add.newD')}
      fields={fields}
      init={{
        code: '',
        nameTh: a?.nameTh ?? '',
        unit: a?.unit ?? '',
        billing: 'monthly',
        featureKey: '',
        price: a?.price ?? '',
        plans: initPlan,
        status: a?.status ?? 'active',
      }}
      okL={t('con.add.save')}
      check={(v) =>
        !v.nameTh?.trim() || !v.unit?.trim()
          ? t('con.add.f.required')
          : !MONEY.test(v.price ?? '')
            ? t('con.add.f.priceBad')
            : !a && !/^[a-z0-9_]{2,40}$/.test(v.code ?? '')
              ? t('con.add.f.codeBad')
              : ''
      }
      onClose={onClose}
      onOk={async (v, reason) => {
        const planCodes = plansFrom(v.plans ?? '');
        if (a)
          await cunwrap(
            consoleApi.PATCH('/v1/platform/add-ons/{id}', {
              params: { path: { id: a.id } },
              headers: { 'If-Match': `"${a.version}"` },
              body: {
                nameTh: v.nameTh!.trim(),
                unit: v.unit!.trim(),
                price: v.price!,
                ...(samePlans(planCodes, a.planCodes) ? {} : { planCodes }),
                status: v.status as 'active' | 'retired',
                reason,
              },
            }),
          );
        else
          await cunwrap(
            consoleApi.POST('/v1/platform/add-ons', {
              body: {
                code: v.code!,
                nameTh: v.nameTh!.trim(),
                unit: v.unit!.trim(),
                billing: v.billing as 'monthly' | 'one_time',
                price: v.price!,
                ...(v.featureKey ? { featureKey: v.featureKey } : {}),
                planCodes,
                reason,
              },
            }),
          );
        onDone(t(a ? 'con.add.toastSaved' : 'con.add.toastNew', { n: v.nameTh!.trim() }));
      }}
    />
  );
}

/** "31/12/2569" หรือ "2026-12-31" → ISO สิ้นวันเวลาไทย · ว่าง = null */
function parseUntil(s: string): string | null | 'bad' {
  const x = s.trim();
  if (!x) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(x);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(x);
    if (!m) return 'bad';
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y > 2400) y -= 543;
  }
  const dt = new Date(
    `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T23:59:59+07:00`,
  );
  return Number.isNaN(dt.getTime()) ? 'bad' : dt.toISOString();
}

/** ฟอร์มสร้าง/แก้คูปอง (owner) — แก้ได้: วันหมดอายุ จำนวนครั้งสูงสุด แพ็กเกจ + ปิดใช้ · ชนิด/ค่า/จำนวนรอบแก้ไม่ได้ */
function CouponDialog({
  c,
  onClose,
  onDone,
}: {
  c?: Coupon;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const planOpts = PLAN_OPTS.map((v) => ({
    v,
    l: v ? t('con.add.fromPlan', { p: planLabel(t, v) }) : t('con.add.allPlans'),
  }));
  const fields: Field[] = [
    ...(c
      ? []
      : ([
          { k: 'code', l: 'con.cp.f.code', type: 'in', hint: t('con.cp.f.codeHint') },
          {
            k: 'kind',
            l: 'con.cp.f.kind',
            type: 'sel',
            opts: [
              { v: 'percent', l: t('con.cp.kind.percent') },
              { v: 'amount', l: t('con.cp.kind.amount') },
            ],
          },
          { k: 'value', l: 'con.cp.f.value', type: 'in', im: 'numeric' },
          { k: 'cycles', l: 'con.cp.f.cycles', type: 'in', im: 'numeric' },
        ] as Field[])),
    { k: 'until', l: 'con.cp.f.until', type: 'in', hint: t('con.cp.f.untilHint') },
    { k: 'maxUses', l: 'con.cp.f.max', type: 'in', im: 'numeric', hint: t('con.cp.f.maxHint') },
    { k: 'plans', l: 'con.add.f.plans', type: 'sel', opts: planOpts },
    ...(c && c.status === 'active'
      ? ([
          {
            k: 'disable',
            l: 'con.cp.f.status',
            type: 'sel',
            opts: [
              { v: '', l: t('con.cp.st.active') },
              { v: '1', l: t('con.cp.disable') },
            ],
          },
        ] as Field[])
      : []),
  ];
  const initPlan = c?.planCodes.length ? (ORDER.find((p) => c.planCodes.includes(p)) ?? '') : '';
  const until = c?.expiresAt
    ? (() => {
        const d = new Date(c.expiresAt);
        const p = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Bangkok',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        }).format(d);
        const [dd, mm, yy] = p.split('/');
        return `${dd}/${mm}/${Number(yy) + (lang === 'th' ? 543 : 0)}`;
      })()
    : '';
  return (
    <ActionDialog
      title={c ? t('con.cp.editT', { c: c.code }) : t('con.cp.create')}
      desc={c ? t('con.cp.editD') : t('con.cp.newD', { p: 20 })}
      fields={fields}
      init={{
        code: '',
        kind: 'percent',
        value: '',
        cycles: '1',
        until,
        maxUses: c?.maxUses != null ? String(c.maxUses) : '',
        plans: initPlan,
        disable: '',
      }}
      okL={t('con.add.save')}
      check={(v) => {
        if (!c) {
          if (!/^[A-Za-z0-9_-]{3,32}$/.test(v.code?.trim() ?? '')) return t('con.cp.f.codeBad');
          if (
            !MONEY.test(v.value ?? '') ||
            Number(v.value) <= 0 ||
            (v.kind === 'percent' && Number(v.value) > 100)
          )
            return t('con.cp.f.valueBad');
          if (!/^\d{1,2}$/.test(v.cycles ?? '') || Number(v.cycles) < 1 || Number(v.cycles) > 36)
            return t('con.cp.f.cyclesBad');
        }
        if (parseUntil(v.until ?? '') === 'bad') return t('con.cp.f.untilBad');
        if (v.maxUses && !/^\d{1,6}$/.test(v.maxUses)) return t('con.cp.f.maxBad');
        return '';
      }}
      onClose={onClose}
      onOk={async (v, reason) => {
        const expiresAt = parseUntil(v.until ?? '');
        if (expiresAt === 'bad') throw new UserFacingError(t('con.cp.f.untilBad'));
        const planCodes = plansFrom(v.plans ?? '');
        const maxUses = v.maxUses ? Number(v.maxUses) : null;
        if (c) {
          // ส่งเฉพาะช่องที่เปลี่ยน · แก้ก่อนแล้วค่อยปิดใช้ (disable ไม่ใช้ If-Match — ไม่ชน version ที่เพิ่งเพิ่ม)
          const body: {
            reason: string;
            expiresAt?: string | null;
            maxUses?: number | null;
            planCodes?: PlanCode[];
          } = { reason };
          if (expiresAt !== parseUntil(until)) body.expiresAt = expiresAt;
          if (maxUses !== c.maxUses) body.maxUses = maxUses;
          if (!samePlans(planCodes, c.planCodes)) body.planCodes = planCodes;
          const off = v.disable === '1';
          if (Object.keys(body).length === 1 && !off)
            throw new UserFacingError(t('field.nothing_to_change'));
          if (Object.keys(body).length > 1)
            await cunwrap(
              consoleApi.PATCH('/v1/platform/coupons/{id}', {
                params: { path: { id: c.id } },
                headers: { 'If-Match': `"${c.version}"` },
                body,
              }),
            );
          if (off)
            await cunwrap(
              consoleApi.POST('/v1/platform/coupons/{id}/disable', {
                params: { path: { id: c.id } },
                body: { reason },
              }),
            );
          return onDone(t(off ? 'con.cp.toastOff' : 'con.cp.toastSaved', { c: c.code }));
        }
        await cunwrap(
          consoleApi.POST('/v1/platform/coupons', {
            body: {
              code: v.code!.trim().toUpperCase(),
              kind: v.kind as 'percent' | 'amount',
              value: v.value!,
              cycles: Number(v.cycles),
              ...(expiresAt ? { expiresAt } : {}),
              ...(maxUses ? { maxUses } : {}),
              planCodes,
              reason,
            },
          }),
        );
        onDone(t('con.cp.toastNew', { c: v.code!.trim().toUpperCase() }));
      }}
    />
  );
}
