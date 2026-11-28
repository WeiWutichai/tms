import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState } from 'react';
import { formatMoney, formatMonth, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/th';
import { consoleApi, cunwrap, useStaff } from './session';
import { months } from './TenantUsage';

/**
 * หน้า "การเงิน" (pg === 'fin' ในต้นแบบ Platform Console) — P1-ST3-T01: ประมาณการค่าบริการ + ส่งออก usage CSV ต่อเดือน
 * plan/13 R-03 (docs ชนะต้นแบบ): TMS ไม่ออกใบกำกับภาษีค่าบริการ → ปุ่มหัวหน้า "ส่งออกรายงานภาษีขาย" ของต้นแบบเป็น "ส่งออก usage CSV"
 * แท็บของต้นแบบ (ใบกำกับ/การชำระ/สลิป/ค้างชำระ) = P1-ST3-T02/T04 ·
 * [DECISION — lead 2026-11-28, ย้อนได้] spec/12 §3: ต้นแบบไม่มีที่แสดงประมาณการรายลูกค้า — ประกอบเป็นแท็บ "ประมาณการค่าบริการ"
 * ใช้ con-tabs + con-tbl ของต้นแบบ · ทำได้เฉพาะ owner/finance (ต้นแบบ `can('fin')`)
 */
export function FinancePage() {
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
      <div className="con-tabs" role="tablist">
        <button type="button" role="tab" className="con-tab" aria-selected>
          {t('con.fin.tab.est')}
        </button>
      </div>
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
              <span style={{ alignSelf: 'flex-end', paddingBottom: 8, color: '#3B424C' }}>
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
          <p style={{ color: '#59606B', fontSize: 12.5, marginTop: 10 }}>{t('con.fin.note')}</p>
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
