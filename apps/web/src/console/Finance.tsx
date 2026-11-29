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
} from './PlatformInvoices';
import { can, consoleApi, cunwrap, useStaff } from './session';
import { months } from './TenantUsage';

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
 * แท็บ การชำระ/ตรวจสลิปโอน/ค้างชำระ ของต้นแบบ = P1-ST3-T04/T06 (ยังไม่เปิด — แบบเมนู "ยังไม่เปิดใช้ในเฟสนี้")
 */
export function FinancePage() {
  const [params] = useSearchParams();
  return params.get('tab') === 'est' ? <EstimatesPanel /> : <InvoicesPanel />;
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
  return (
    <div className="con-tabs" role="tablist">
      {TABS.map(([k, l]) => {
        const live = k === 'inv' || k === 'est';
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
            onClick={() => live && k !== tab && setParams(k === 'est' ? { tab: 'est' } : {})}
          >
            {t(l)}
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
