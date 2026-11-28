import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatMoney, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/th';
import {
  ImportInvoicesDialog,
  InvoiceBadge,
  InvoiceDrawer,
  itemText,
  RecordInvoiceDialog,
} from './PlatformInvoices';
import { can, consoleApi, cunwrap, useStaff } from './session';

/**
 * หน้า "การเงิน" (pg === 'fin' ในต้นแบบ Platform Console) — P1-ST3-T02 แท็บ "ใบแจ้งหนี้/ใบกำกับ"
 * plan/13 R-03 (docs ชนะต้นแบบ): TMS ไม่ออกใบกำกับภาษีค่าบริการเอง — บันทึกเอกสารที่ออกจากระบบบัญชีของ Innovera
 * → คำอธิบายหน้า/ชื่อแท็บ "ใบกำกับภาษีที่ออก" ของต้นแบบเปลี่ยนเป็น "ใบแจ้งหนี้/ใบกำกับ" (spec/01 §10.6) · ปุ่มหัวหน้า (acts ของ `fin`)
 * เป็น "นำเข้า CSV" + "บันทึกใบแจ้งหนี้" · ตารางคอลัมน์ตามต้นแบบ (เลขที่ · ลูกค้า · รายการ · ก่อน VAT · VAT 7% · รวม · สถานะ) — ยอดตามเอกสาร
 * แท็บ การชำระ/ตรวจสลิปโอน/ค้างชำระ ของต้นแบบ = P1-ST3-T04/T06 (ยังไม่เปิด — แบบเมนู "ยังไม่เปิดใช้ในเฟสนี้")
 * ดูได้ทุก role (spec/01 §10.6 sales ดู) · บันทึก/นำเข้า owner + finance (ต้นแบบ `can('fin')`)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] spec/12 §3
 */
export function FinancePage() {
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
  const TABS: [string, MessageKey][] = [
    ['inv', 'con.finv.tab.inv'],
    ['pay', 'con.finv.tab.pay'],
    ['slip', 'con.finv.tab.slip'],
    ['aging', 'con.finv.tab.aging'],
  ];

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
      <div className="con-tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="con-tab"
            aria-selected={k === 'inv'}
            disabled={k !== 'inv'}
            title={k === 'inv' ? undefined : t('con.nav.soon')}
            style={k === 'inv' ? undefined : { opacity: 0.5, cursor: 'default' }}
          >
            {t(l)}
          </button>
        ))}
      </div>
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
      <p style={{ color: '#59606B', fontSize: 12.5, marginTop: 10 }}>{t('con.finv.note')}</p>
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
