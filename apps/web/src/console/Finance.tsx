import type { components } from '@tms/contracts';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatMoney, formatMonth, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/th';
import {
  ImportInvoicesDialog,
  InvoiceBadge,
  InvoiceDrawer,
  itemText,
  RecordInvoiceDialog,
  RemindDialog,
} from './PlatformInvoices';
import { can, consoleApi, cunwrap, useStaff } from './session';
import { TENANT_STATUS, TenantDrawer } from './Tenants';
import { months } from './TenantUsage';
import './overview.css';

/**
 * หน้า "การเงิน" (pg === 'fin' ในต้นแบบ Platform Console) — แท็บ `?tab=` (ไม่ระบุ = ใบแจ้งหนี้/ใบกำกับ แท็บแรกของต้นแบบ)
 *
 * P1-ST3-T02 แท็บ "ใบแจ้งหนี้/ใบกำกับ":
 * plan/13 R-03 (docs ชนะต้นแบบ): TMS ไม่ออกใบกำกับภาษีค่าบริการเอง — บันทึกเอกสารที่ออกจากระบบบัญชีของ Innovera
 * → คำอธิบายหน้า/ชื่อแท็บ "ใบกำกับภาษีที่ออก" ของต้นแบบเปลี่ยนเป็น "ใบแจ้งหนี้/ใบกำกับ" (spec/01 §10.6) · ปุ่มหัวหน้า (acts ของ `fin`)
 * เป็น "นำเข้า CSV" + "บันทึกใบแจ้งหนี้" · ตารางคอลัมน์ตามต้นแบบ (เลขที่ · ลูกค้า · รายการ · ก่อน VAT · VAT 7% · รวม · สถานะ) — ยอดตามเอกสาร
 * ดูได้ทุก role (spec/01 §10.6 sales ดู) · บันทึก/นำเข้า owner + finance (ต้นแบบ `can('fin')`)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] spec/12 §3
 *
 * P1-ST3-T01 แท็บ "ประมาณการค่าบริการ" (`?tab=est`): ประมาณการรายลูกค้า + ส่งออก usage CSV ต่อเดือน
 * ปุ่มหัวหน้า "ส่งออกรายงานภาษีขาย" ของต้นแบบเป็น "ส่งออก usage CSV" (R-03) · ทำได้เฉพาะ owner/finance
 * [DECISION — lead 2026-11-28, ย้อนได้] spec/12 §3: ต้นแบบไม่มีที่แสดงประมาณการรายลูกค้า — ประกอบเป็นแท็บเพิ่ม
 * วางต่อจากแท็บใบแจ้งหนี้ (ก่อนแท็บที่ยังไม่เปิด) ใช้ con-tabs + con-tbl ของต้นแบบ
 *
 * P1-ST3-T06 แท็บ "ค้างชำระ" (`?tab=aging`): ตารางตามต้นแบบ (ลูกค้า · ค้าง (วัน) · ยอดค้าง · สถานะ · เตือนแล้ว · ปุ่ม "ส่งเตือน")
 * + การ์ดยอดตามช่วง 0–7 / 8–21 / 22–60 / > 60 วัน (spec/01 §10.6 — ต้นแบบไม่มี: ประกอบจากการ์ด KPI ของต้นแบบ `K()` วางใต้แท็บ)
 * ปุ่มส่งเตือนต้องมีเหตุผล (dialog `ask` ของต้นแบบ) · ส่งอีเมล + ในแอป (ต้นแบบ "อีเมลและ LINE" — LINE ไม่อยู่ในขอบเขต)
 * คลิกแถว → drawer ลูกค้าแท็บใบแจ้งหนี้ซ้อนบนหน้าการเงิน (`?tab=aging&ten=`) ปิดแล้วกลับแท็บค้างชำระ (ต้นแบบ `drawer: ten, dtab: inv`)
 * [DECISION — lead 29 พ.ย. 2569, ย้อนได้] spec/12 §3
 *
 * แท็บ การชำระ/ตรวจสลิปโอน ของต้นแบบ = P1-ST3-T04 (ยังไม่เปิด — แบบเมนู "ยังไม่เปิดใช้ในเฟสนี้")
 */
export function FinancePage() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  return tab === 'est' ? <EstimatesPanel /> : tab === 'aging' ? <AgingPanel /> : <InvoicesPanel />;
}

type FinTab = 'inv' | 'est' | 'pay' | 'slip' | 'aging';
const TABS: [FinTab, MessageKey][] = [
  ['inv', 'con.finv.tab.inv'],
  ['est', 'con.fin.tab.est'],
  ['pay', 'con.finv.tab.pay'],
  ['slip', 'con.finv.tab.slip'],
  ['aging', 'con.finv.tab.aging'],
];

function FinTabs({ tab }: { tab: FinTab }) {
  const { t } = useI18n();
  const [, setParams] = useSearchParams();
  // ตัวเลขบนแท็บ "ค้างชำระ" ทุกแท็บของหน้าการเงิน (ต้นแบบ `tabs('fin', …)` — QA 7)
  const aging = useAging();
  const agingN = aging.data?.data?.length ?? 0;
  return (
    <div className="con-tabs" role="tablist">
      {TABS.map(([k, l]) => {
        const live = k === 'inv' || k === 'est' || k === 'aging';
        return (
          <button
            key={k}
            type="button"
            role="tab"
            className="con-tab"
            aria-selected={k === tab}
            disabled={!live}
            title={live ? undefined : t('con.nav.soon')}
            style={live ? undefined : { opacity: 0.5, cursor: 'default' }}
            onClick={() => live && k !== tab && setParams(k === 'inv' ? {} : { tab: k })}
          >
            {t(l)}
            {k === 'aging' && agingN ? <span className="con-tab__n">{agingN}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function InvoicesPanel() {
  const { t, lang } = useI18n();
  const role = useStaff().data?.role;
  const edit = can.finance(role);
  const [params, setParams] = useSearchParams();
  const open = params.get('inv');
  const [dlg, setDlg] = useState<'record' | 'import' | null>(null);
  const [toast, setToast] = useState('');
  const q = useQuery({
    queryKey: ['console', 'invoices', 'list'],
    queryFn: () =>
      cunwrap(consoleApi.GET('/v1/platform/invoices', { params: { query: { limit: 500 } } })),
  });
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);
  const show = (id: string | null) => setParams(id ? { inv: id } : {});
  const rows = q.data?.data ?? [];
  const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;

  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.nav.fin')}</h1>
          <p>{t('con.finv.sub')}</p>
        </div>
        {edit && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="con-act" onClick={() => setDlg('import')}>
              <Icon n="upload" s={16} strokeWidth={1.8} />
              {t('con.finv.import')}
            </button>
            <button type="button" className="con-act" onClick={() => setDlg('record')}>
              <Icon n="plus" s={16} strokeWidth={1.8} />
              {t('con.finv.record')}
            </button>
          </div>
        )}
      </div>
      <FinTabs tab="inv" />
      <section className="con-card">
        <table className="con-tbl">
          <thead>
            <tr>
              <th>{t('con.finv.col.no')}</th>
              <th>{t('con.finv.col.co')}</th>
              <th>{t('con.finv.col.item')}</th>
              <th style={{ textAlign: 'right' }}>{t('con.finv.col.sub')}</th>
              <th style={{ textAlign: 'right' }}>{t('con.finv.col.vat')}</th>
              <th style={{ textAlign: 'right' }}>{t('con.finv.col.total')}</th>
              <th>{t('con.finv.col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {q.isLoading
              ? Array.from({ length: 5 }, (_, i) => (
                  <tr key={i} aria-hidden="true">
                    {[110, 160, 200, 70, 60, 80, 70].map((w, j) => (
                      <td key={j}>
                        <span className="con-skel" style={{ width: w }} />
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((x) => (
                  <tr key={x.id} aria-selected={x.id === open} onClick={() => show(x.id)}>
                    <td style={{ color: '#2257C4', fontWeight: 500, whiteSpace: 'nowrap' }}>
                      {x.number}
                    </td>
                    <td>{x.tenantName}</td>
                    <td>{itemText(x, t, lang)}</td>
                    <td style={num}>{formatMoney(x.subtotal)}</td>
                    <td style={num}>{formatMoney(x.vatAmount)}</td>
                    <td style={{ ...num, fontWeight: 600 }}>{formatMoney(x.total)}</td>
                    <td>
                      <InvoiceBadge x={x} />
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
        {q.isError && <div className="con-empty">{t('con.loadFailed')}</div>}
        {!q.isLoading && !q.isError && !rows.length && (
          <div className="con-empty">{t('con.finv.empty')}</div>
        )}
      </section>
      {open && <InvoiceDrawer id={open} onClose={() => show(null)} onToast={setToast} />}
      {dlg === 'record' && (
        <RecordInvoiceDialog
          onClose={() => setDlg(null)}
          onDone={(x) => {
            setDlg(null);
            setToast(t('con.finv.toast.recorded', { no: x.number }));
          }}
        />
      )}
      {dlg === 'import' && (
        <ImportInvoicesDialog
          onClose={() => setDlg(null)}
          onDone={(n) => {
            setDlg(null);
            setToast(t('con.finv.toast.imported', { n }));
          }}
        />
      )}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

function EstimatesPanel() {
  const { t, lang } = useI18n();
  const money = (v: string | null) => (v === null ? '—' : t('con.fin.baht', { n: formatMoney(v) }));
  const role = useStaff().data?.role;
  const allowed = role === 'SUPER_ADMIN' || role === 'BILLING';
  const opts = months(13);
  const [period, setPeriod] = useState(opts[0]!);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['console', 'billing', 'estimates', period],
    enabled: allowed,
    queryFn: () =>
      cunwrap(consoleApi.GET('/v1/platform/billing/estimates', { params: { query: { period } } })),
  });

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);

  async function exportCsv() {
    setBusy(true);
    try {
      const r = await consoleApi.GET('/v1/platform/billing/usage-export', {
        params: { query: { period } },
        parseAs: 'blob',
      });
      if (!r.response.ok || !r.data) throw new Error(String(r.response.status));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(r.data as Blob);
      a.download = `tms-usage-${period}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setToast(t('con.fin.exported', { m: formatMonth(period, lang) }));
    } catch {
      setToast(t('con.fin.exportFailed'));
    } finally {
      setBusy(false);
    }
  }

  const rows = q.data?.data ?? [];
  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.fin.title')}</h1>
          <p>{t('con.fin.sub')}</p>
        </div>
        <button
          type="button"
          className="con-act"
          disabled={!allowed || busy}
          onClick={() => void exportCsv()}
        >
          <Icon n="download" s={16} strokeWidth={1.8} />
          {t('con.fin.export')}
        </button>
      </div>
      <FinTabs tab="est" />
      {!allowed ? (
        <section className="con-card">
          <div className="con-empty">{t('con.fin.noAccess')}</div>
        </section>
      ) : (
        <>
          <div className="con-filters">
            <label className="con-field">
              <span className="con-field__l">{t('con.use.month')}</span>
              <select value={period} onChange={(e) => setPeriod(e.target.value)}>
                {opts.map((p) => (
                  <option key={p} value={p}>
                    {formatMonth(p, lang)}
                  </option>
                ))}
              </select>
            </label>
            {q.data && (
              <span className="con-fin-total">
                {t('con.fin.total', { n: rows.length, v: money(q.data.subtotal) })}
              </span>
            )}
          </div>
          <section className="con-card">
            <table className="con-tbl">
              <thead>
                <tr>
                  <th>{t('con.fin.col.co')}</th>
                  <th>{t('con.fin.col.plan')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.veh')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.min')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.add')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.disc')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.sub')}</th>
                  <th style={{ textAlign: 'right' }}>{t('con.fin.col.vat')}</th>
                </tr>
              </thead>
              <tbody>
                {q.isLoading
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} aria-hidden="true">
                        {[160, 120, 60, 80, 60, 60, 90, 80].map((w, j) => (
                          <td key={j}>
                            <span className="con-skel" style={{ width: w }} />
                          </td>
                        ))}
                      </tr>
                    ))
                  : rows.map((r) => (
                      <tr key={r.tenantId}>
                        <td style={{ fontWeight: 500 }}>{r.tenantName}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {t('con.fin.plan', { p: r.planName, v: r.planVersion })}
                          {' · '}
                          {t(`con.fin.cycle.${r.billingCycle}` as MessageKey)}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {r.billableVehicles.replace(/\.00$/, '')}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {money(r.minimumMonthly)}
                          {r.minimumApplied ? ` ${t('con.fin.minUsed')}` : ''}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {money(r.addons)}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {money(r.discounts)}
                        </td>
                        <td
                          style={{
                            textAlign: 'right',
                            fontWeight: 600,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {r.subtotal === null ? t('con.fin.contact') : money(r.subtotal)}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {money(r.vatEstimate)}
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
            {q.isError && <div className="con-empty">{t('con.loadFailed')}</div>}
            {!q.isLoading && !q.isError && !rows.length && (
              <div className="con-empty">{t('con.fin.empty')}</div>
            )}
          </section>
          <p className="con-fin-note">{t('con.fin.note')}</p>
        </>
      )}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

const useAging = () =>
  useQuery({
    queryKey: ['console', 'dunning', 'aging'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/dunning/aging')),
  });

type AgingRow = components['schemas']['DunningAgingTenantDto'];
/** แถบสีการ์ดตามช่วง — โทนเตือน/อันตรายของต้นแบบ (soft warn #8F5500 · ยอดค้าง #B3322A) */
const BUCKET_BAR = ['#8F5500', '#8F5500', '#B3322A', '#B3322A'];

function AgingPanel() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const open = params.get('ten');
  const role = useStaff().data?.role;
  const edit = can.finance(role);
  const q = useAging();
  const [ask, setAsk] = useState<AgingRow | null>(null);
  const [toast, setToast] = useState('');
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);
  const rows = q.data?.data ?? [];
  const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;
  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.nav.fin')}</h1>
          <p>{t('con.finv.sub')}</p>
        </div>
      </div>
      <FinTabs tab="aging" />
      <div className="con-kpis">
        {/* โหลด/ผิดพลาด: คงพื้นที่การ์ด 4 ใบ (skeleton) ไม่ให้หน้ากระโดด */}
        {!q.data &&
          BUCKET_BAR.map((c, i) => (
            <div key={i} className="con-kpi" aria-hidden="true">
              <span className="con-kpi__bar" style={{ background: c }} />
              <span className="con-kpi__l">
                <span className="con-skel" style={{ width: 90 }} />
              </span>
              <span className="con-kpi__v">
                <span className="con-skel" style={{ width: 140, height: 28 }} />
              </span>
              <span className="con-kpi__s">
                <span className="con-skel" style={{ width: 40 }} />
              </span>
            </div>
          ))}
        {(q.data?.buckets ?? []).map((b, i) => (
          <div key={b.key} className="con-kpi">
            <span className="con-kpi__bar" style={{ background: BUCKET_BAR[i] }} />
            <span className="con-kpi__l">
              {b.toDay === null
                ? t('con.dun.bucketOver', { a: b.fromDay - 1 })
                : t('con.dun.bucket', { a: b.fromDay, b: b.toDay })}
            </span>
            <span className="con-kpi__v" style={{ color: b.count ? '#B3322A' : '#101418' }}>
              {t('con.finv.baht', { n: formatMoney(b.amount) })}
            </span>
            <span className="con-kpi__s">{t('con.dun.bucketSub', { n: b.count })}</span>
          </div>
        ))}
      </div>
      {q.data && (
        <span className="con-fin-total">
          {t('con.dun.total', { v: formatMoney(q.data.total), n: rows.length })}
        </span>
      )}
      <section className="con-card">
        <table className="con-tbl">
          <thead>
            <tr>
              <th>{t('con.finv.col.co')}</th>
              <th style={{ textAlign: 'right' }}>{t('con.dun.col.days')}</th>
              <th style={{ textAlign: 'right' }}>{t('con.dun.col.amount')}</th>
              <th>{t('con.finv.col.status')}</th>
              <th>{t('con.dun.col.sent')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.isLoading
              ? Array.from({ length: 4 }, (_, i) => (
                  <tr key={i} aria-hidden="true">
                    {[180, 40, 90, 80, 60, 70].map((w, j) => (
                      <td key={j}>
                        <span className="con-skel" style={{ width: w }} />
                      </td>
                    ))}
                  </tr>
                ))
              : rows.map((r) => {
                  const st = TENANT_STATUS[r.status] ?? TENANT_STATUS.cancelled!;
                  return (
                    <tr
                      key={r.tenantId}
                      aria-selected={r.tenantId === open}
                      onClick={() => setParams({ tab: 'aging', ten: r.tenantId })}
                    >
                      <td style={{ fontWeight: 500 }}>{r.tenantName}</td>
                      <td style={num}>{r.daysOverdue}</td>
                      <td style={{ ...num, color: '#B3322A', fontWeight: 600 }}>
                        {formatMoney(r.outstanding)}
                      </td>
                      <td>
                        <span className="con-badge" style={{ background: st.bg, color: st.c }}>
                          <Icon n={st.i} s={12} strokeWidth={1.8} />
                          {t(st.k)}
                        </span>
                      </td>
                      <td>{r.remindersSent ? t('con.dun.times', { n: r.remindersSent }) : '—'}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="con-rowbtn"
                          style={edit ? undefined : { opacity: 0.5 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (edit) setAsk(r);
                            else setToast(t('con.dun.noPerm'));
                          }}
                        >
                          {t('con.dun.remind')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
          </tbody>
        </table>
        {q.isError && <div className="con-empty">{t('con.loadFailed')}</div>}
        {!q.isLoading && !q.isError && !rows.length && (
          <div className="con-empty">{t('con.dun.empty')}</div>
        )}
      </section>
      {ask && (
        <RemindDialog
          tenantId={ask.tenantId}
          tenantName={ask.tenantName}
          outstanding={ask.outstanding}
          onClose={() => setAsk(null)}
          onToast={setToast}
        />
      )}
      {open && (
        <TenantDrawer
          id={open}
          initialTab="inv"
          onClose={() => setParams({ tab: 'aging' })}
          onToast={setToast}
        />
      )}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}
