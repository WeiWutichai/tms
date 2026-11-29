import type { components } from '@tms/contracts';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@tms/ui';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, queryClient } from '../api';
import { formatDate, formatDateTime, formatMoney, formatMonth, useI18n } from '../i18n';
import { th as FIELD_TEXT, type MessageKey } from '../i18n/th';
import { useTenantList } from './ConsoleShell';
import { can, consoleApi, cunwrap, useStaff } from './session';
import { ActionDialog, type Field } from './Tenants';

export type Invoice = components['schemas']['PlatformInvoiceDto'];

/** ป้ายสถานะ — โทน `soft()` ของต้นแบบ Console (ok/warn/info/off) · ค้างชำระ = ยังไม่ครบและเลยวันครบกำหนด */
export function invoiceTone(x: Pick<Invoice, 'status' | 'overdue'>): {
  k: MessageKey;
  c: string;
  bg: string;
  i: string;
} {
  if (x.status === 'paid')
    return { k: 'con.finv.st.paid', c: '#17733F', bg: '#E7F3EC', i: 'circle-check' };
  if (x.status === 'void')
    return { k: 'con.finv.st.void', c: '#59606B', bg: '#EEF0EC', i: 'circle' };
  if (x.overdue)
    return { k: 'con.finv.st.overdue', c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' };
  if (x.status === 'partially_paid')
    return { k: 'con.finv.st.partially_paid', c: '#2257C4', bg: '#E9F0FA', i: 'info' };
  return { k: 'con.finv.st.open', c: '#2257C4', bg: '#E9F0FA', i: 'info' };
}

export function InvoiceBadge({ x }: { x: Pick<Invoice, 'status' | 'overdue'> }) {
  const { t } = useI18n();
  const b = invoiceTone(x);
  return (
    <span className="con-badge" style={{ background: b.bg, color: b.c }}>
      <Icon n={b.i} s={12} strokeWidth={1.8} />
      {t(b.k)}
    </span>
  );
}

/** "YYYY-MM-DD" → "8 พ.ย. 2569" */
export const ymdText = (s: string, lang: Parameters<typeof formatDate>[1]) =>
  formatDate(new Date(`${s}T00:00:00`), lang);

/** ข้อความคอลัมน์ "รายการ" — รายการตามเอกสาร หรือ "ค่าบริการ TMS {งวด}" */
export function itemText(x: Invoice, t: ReturnType<typeof useI18n>['t'], lang: string) {
  return (
    x.description ??
    t('con.finv.item', { m: formatMonth(x.period, lang as Parameters<typeof formatMonth>[1]) })
  );
}

/** ลิงก์ข้อความสีหลักของต้นแบบ (#2257C4) */
const LINK = {
  border: 0,
  padding: 0,
  background: 'transparent',
  color: '#2257C4',
  font: 'inherit',
  fontWeight: 500,
  textAlign: 'left',
  cursor: 'pointer',
  alignSelf: 'flex-start',
} as const;

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const satang = (s: string) => {
  const [w, f = ''] = s.split('.');
  return BigInt(w || '0') * 100n + BigInt((f + '00').slice(0, 2));
};
const clean = (s?: string) => (s ?? '').replace(/[,\s]/g, '');

export const invalidateInvoices = () =>
  queryClient.invalidateQueries({ queryKey: ['console', 'invoices'] });

/** ไฟล์ blob จาก API → ดาวน์โหลด */
async function downloadPdf(x: Invoice) {
  const r = await consoleApi.GET('/v1/platform/invoices/{id}/pdf', {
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

/**
 * dialog บันทึกใบ (ActionDialog = vAct ของต้นแบบ: ช่องกรอก + เหตุผล ≥ 10 ตัว)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] ต้นแบบไม่มีหน้าบันทึกใบ (ต้นแบบออกใบเองใน TMS — ขัด R-03) → ประกอบจาก ActionDialog
 */
export function RecordInvoiceDialog({
  replaces,
  onClose,
  onDone,
}: {
  replaces?: Invoice;
  onClose: () => void;
  onDone: (x: Invoice) => void;
}) {
  const { t } = useI18n();
  const tenants = useTenantList('');
  const opts = (tenants.data ?? []).map((x) => ({ v: x.id, l: x.name }));
  const fields: Field[] = [
    ...(replaces
      ? []
      : [
          {
            k: 'tenantId',
            l: 'con.finv.f.tenant' as MessageKey,
            type: 'sel' as const,
            opts: [{ v: '', l: '—' }, ...opts],
          },
        ]),
    { k: 'number', l: 'con.finv.f.number', type: 'in' },
    { k: 'period', l: 'con.finv.f.period', type: 'in', im: 'numeric' },
    { k: 'description', l: 'con.finv.f.desc', type: 'in' },
    { k: 'issueDate', l: 'con.finv.f.issue', type: 'in', im: 'numeric' },
    { k: 'dueDate', l: 'con.finv.f.due', type: 'in', im: 'numeric' },
    { k: 'subtotal', l: 'con.finv.f.sub', type: 'in', im: 'numeric' },
    { k: 'vatAmount', l: 'con.finv.f.vat', type: 'in', im: 'numeric' },
    { k: 'total', l: 'con.finv.f.total', type: 'in', im: 'numeric' },
  ];
  const init: Record<string, string> = replaces
    ? {
        tenantId: replaces.tenantId,
        number: replaces.number,
        period: replaces.period,
        description: replaces.description ?? '',
        issueDate: replaces.issueDate,
        dueDate: replaces.dueDate,
        subtotal: replaces.subtotal,
        vatAmount: replaces.vatAmount,
        total: replaces.total,
      }
    : {};
  return (
    <ActionDialog
      title={
        replaces ? t('con.finv.dlg.rerecordT', { no: replaces.number }) : t('con.finv.dlg.recordT')
      }
      desc={t('con.finv.dlg.recordD')}
      fields={fields}
      init={init}
      okL={t('con.finv.record')}
      check={(v) => {
        const need = ['tenantId', 'number', 'period', 'issueDate', 'dueDate'];
        if (need.some((k) => !(v[k] ?? '').trim())) return t('con.finv.chk.required');
        const m = ['subtotal', 'vatAmount', 'total'].map((k) => clean(v[k]));
        if (m.some((x) => !MONEY.test(x))) return t('con.finv.chk.required');
        if (satang(m[0]!) + satang(m[1]!) !== satang(m[2]!)) return t('con.finv.chk.sum');
        return '';
      }}
      onClose={onClose}
      onOk={async (v, reason) => {
        const x = await cunwrap(
          consoleApi.POST('/v1/platform/invoices', {
            body: {
              tenantId: v.tenantId!,
              number: (v.number ?? '').trim(),
              period: (v.period ?? '').trim(),
              description: (v.description ?? '').trim() || null,
              issueDate: (v.issueDate ?? '').trim(),
              dueDate: (v.dueDate ?? '').trim(),
              subtotal: clean(v.subtotal),
              vatAmount: clean(v.vatAmount),
              total: clean(v.total),
              ...(replaces ? { replacesInvoiceId: replaces.id } : {}),
              reason,
            },
          }),
        );
        void invalidateInvoices();
        onDone(x);
      }}
    />
  );
}

/** ช่องเลือกไฟล์ภาษาไทย — ปุ่ม "เลือกไฟล์" แบบหน้านำเข้าข้อมูล (ImportWizard) ไม่ใช้ native file input ที่ขึ้น "Choose File" */
function FilePick({
  label,
  accept,
  name,
  onPick,
}: {
  label: string;
  accept: string;
  name: string;
  onPick: (f: File) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="con-field">
      <span className="con-field__l">{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => input.current?.click()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 32,
            padding: '0 12px',
            border: '1px solid #9DB6E3',
            borderRadius: 999,
            background: '#FFFFFF',
            color: '#2257C4',
            fontWeight: 500,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          <Icon n="folder-open" s={16} />
          {t('imp.pick')}
        </button>
        {name && <span style={{ color: '#3B424C', overflowWrap: 'anywhere' }}>{name}</span>}
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-label={label}
        data-testid="file-pick"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void onPick(f);
        }}
      />
    </div>
  );
}

/** dialog แนบ PDF จากระบบบัญชี — ไฟล์ + เหตุผล ≥ 10 ตัว (PLT-101) · แนบได้ครั้งเดียว */
function PdfDialog({
  x,
  onClose,
  onDone,
}: {
  x: Invoice;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  return (
    <ActionDialog
      title={t('con.finv.dlg.pdfT', { no: x.number })}
      desc={t('con.finv.dlg.pdfD')}
      okL={t('con.finv.act.pdf')}
      check={() => (file ? '' : ' ')}
      top={
        <FilePick
          label={t('con.finv.f.pdf')}
          accept="application/pdf,.pdf"
          name={file?.name ?? ''}
          onPick={(f) => setFile(f)}
        />
      }
      onClose={onClose}
      onOk={async (_v, reason) => {
        await cunwrap(
          consoleApi.PUT('/v1/platform/invoices/{id}/pdf', {
            params: { path: { id: x.id }, query: { reason } },
            body: file as unknown as string,
            bodySerializer: (b: unknown) => b as Blob,
            headers: { 'Content-Type': 'application/pdf' },
          }),
        );
        onDone();
      }}
    />
  );
}

/** dialog นำเข้า CSV — ผิดแม้แถวเดียวไม่บันทึกเลย · แสดงรายการแถวที่ผิด */
export function ImportInvoicesDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (n: number) => void;
}) {
  const { t } = useI18n();
  const [csv, setCsv] = useState('');
  const [name, setName] = useState('');
  const [rows, setRows] = useState<string[]>([]);
  return (
    <ActionDialog
      title={t('con.finv.dlg.importT')}
      desc={t('con.finv.dlg.importD')}
      okL={t('con.finv.import')}
      // ยังไม่เลือกไฟล์ = ปุ่มยืนยันปิดเฉย ๆ ไม่ขึ้นข้อความแดงก่อนผู้ใช้ทำอะไร (QA-1)
      check={() => (csv ? '' : ' ')}
      top={
        <FilePick
          label={t('con.finv.f.file')}
          accept=".csv,text/csv"
          name={name}
          onPick={async (f) => {
            setRows([]);
            setName(f.name);
            setCsv(await f.text());
          }}
        />
      }
      extra={
        rows.length > 0 && (
          <ul
            data-testid="import-errors"
            style={{ margin: 0, paddingLeft: 18, color: '#B3322A', fontSize: 12.5 }}
          >
            {rows.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )
      }
      onClose={onClose}
      onOk={async (_v, reason) => {
        try {
          const r = await cunwrap(
            consoleApi.POST('/v1/platform/invoices/import', { body: { csv, reason } }),
          );
          void invalidateInvoices();
          onDone(r.data.length);
        } catch (e) {
          if (e instanceof ApiError)
            setRows(
              (e.problem.errors ?? []).slice(0, 20).map((x) => {
                const m = /^rows\[(\d+)\]\.(.+)$/.exec(x.field);
                const k = `field.${x.code}`;
                const msg = k in FIELD_TEXT ? t(k as MessageKey) : x.message;
                return m ? t('con.finv.dlg.importErr', { row: m[1]!, f: m[2]!, m: msg }) : msg;
              }),
            );
          throw e;
        }
      }}
    />
  );
}
/**
 * drawer ใบแจ้งหนี้ (โครง con-drawer + con-kv + con-sec ของต้นแบบ Console)
 * [DECISION — lead 28 พ.ย. 2569, ย้อนได้] spec/12 §3: ต้นแบบคลิกแถวแล้วเปิด drawer ลูกค้าแท็บใบแจ้งหนี้ และไม่มีปุ่ม void/รับชำระ/PDF
 * (spec/01 §10.6 ต้องมี) → drawer ของใบ + ปุ่มแบบ btns ของต้นแบบ · ลิงก์ไปลูกค้า
 */
export function InvoiceDrawer({
  id,
  onClose,
  onToast,
}: {
  id: string;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const role = useStaff().data?.role;
  const edit = can.finance(role);
  const [dlg, setDlg] = useState<'pay' | 'void' | 'rerecord' | 'pdf' | null>(null);
  const q = useQuery({
    queryKey: ['console', 'invoices', 'one', id],
    queryFn: () =>
      cunwrap(consoleApi.GET('/v1/platform/invoices/{id}', { params: { path: { id } } })),
  });
  const x = q.data;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !dlg && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dlg, onClose]);
  const refresh = () => {
    void invalidateInvoices();
    void queryClient.invalidateQueries({ queryKey: ['console', 'tenant'] });
    void queryClient.invalidateQueries({ queryKey: ['console', 'tenants'] });
  };
  const baht = (v: string) => t('con.finv.baht', { n: formatMoney(v) });

  const unpaid = x && (x.status === 'open' || x.status === 'partially_paid');
  const acts: { l: MessageKey; i: string; fn: () => void; danger?: boolean }[] = [];
  if (x && edit && unpaid)
    acts.push({ l: 'con.finv.act.pay', i: 'banknote', fn: () => setDlg('pay') });
  if (x && edit && !x.hasPdf && x.status !== 'void')
    acts.push({ l: 'con.finv.act.pdf', i: 'paperclip', fn: () => setDlg('pdf') });
  if (x && edit && x.status === 'void' && !x.replacedById)
    acts.push({ l: 'con.finv.act.rerecord', i: 'file-plus', fn: () => setDlg('rerecord') });
  if (x && edit && x.status === 'open')
    acts.push({ l: 'con.finv.act.void', i: 'ban', fn: () => setDlg('void'), danger: true });

  return (
    <>
      <div className="con-scrim" onClick={onClose} />
      <aside className="con-drawer" role="dialog" aria-modal="true" aria-label={x?.number}>
        <div className="con-drawer__head">
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span className="con-drawer__kind">
                {t('con.finv.kind', { no: x?.number ?? '' })}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="con-drawer__t">{x?.tenantName ?? '…'}</span>
                {x && <InvoiceBadge x={x} />}
              </div>
              {x && <span style={{ color: '#3B424C' }}>{itemText(x, t, lang)}</span>}
            </div>
            <button
              type="button"
              className="con-iconbtn"
              title={t('drawer.close')}
              aria-label={t('drawer.close')}
              onClick={onClose}
            >
              <Icon n="x" s={18} strokeWidth={1.8} />
            </button>
          </div>
        </div>
        <div className="con-drawer__body">
          {q.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
          {x && (
            <>
              <section className="con-sec">
                <span className="con-sec__t">{t('drawer.info')}</span>
                <div className="con-kv">
                  {(
                    [
                      ['con.finv.col.no', x.number],
                      ['con.finv.col.co', x.tenantName],
                      ['con.finv.kv.period', formatMonth(x.period, lang)],
                      ['con.finv.kv.source', t(`con.finv.src.${x.source}` as MessageKey)],
                      ['con.finv.kv.issue', ymdText(x.issueDate, lang)],
                      ['con.finv.kv.due', ymdText(x.dueDate, lang)],
                      ['con.finv.kv.sub', baht(x.subtotal)],
                      ['con.finv.kv.vat', baht(x.vatAmount)],
                      ['con.finv.kv.total', baht(x.total)],
                      ['con.finv.kv.paid', baht(x.paidAmount)],
                      ['con.finv.kv.out', baht(x.outstanding), x.overdue ? '#B3322A' : undefined],
                      ['con.finv.kv.by', x.createdByName ?? '—'],
                    ] as [MessageKey, string, string?][]
                  ).map(([k, v, c]) => (
                    <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span className="con-kv__k">{t(k)}</span>
                      <span className="con-kv__v" style={c ? { color: c } : undefined}>
                        {v}
                      </span>
                    </div>
                  ))}
                </div>
                {x.replacesInvoiceId && (
                  <button
                    type="button"
                    style={LINK}
                    onClick={() => nav(`/console/finance?inv=${x.replacesInvoiceId}`)}
                  >
                    {t('con.finv.replaces', { no: x.number })}
                  </button>
                )}
              </section>
              {x.status === 'void' && (
                <section className="con-sec">
                  <span className="con-sec__t">{t('con.finv.voidSec')}</span>
                  <span>{x.voidReason}</span>
                  <span style={{ fontSize: 12.5, color: '#59606B' }}>
                    {t('con.finv.voidBy', {
                      by: x.voidedByName ?? '—',
                      at: x.voidedAt ? formatDateTime(x.voidedAt, lang) : '—',
                    })}
                  </span>
                  {x.replacedById && (
                    <button
                      type="button"
                      style={LINK}
                      onClick={() => nav(`/console/finance?inv=${x.replacedById}`)}
                    >
                      {t('con.finv.replacedBy')}
                    </button>
                  )}
                </section>
              )}
              {acts.length > 0 && (
                <section className="con-sec">
                  <span className="con-sec__t">{t('con.sec.actions')}</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {acts.map((a) => (
                      <button
                        key={a.l}
                        type="button"
                        className={`con-sbtn${a.danger ? ' con-sbtn--danger' : ''}`}
                        onClick={a.fn}
                      >
                        <Icon n={a.i} s={16} strokeWidth={1.8} />
                        {t(a.l)}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
        {x && (
          <div className="con-drawer__foot">
            <button
              type="button"
              className="con-fbtn"
              onClick={() => nav(`/console/tenants/${x.tenantId}`)}
            >
              <Icon n="building-2" s={16} strokeWidth={1.8} />
              {t('con.finv.col.co')}
            </button>
            {x.hasPdf && (
              <button
                type="button"
                className="con-fbtn con-fbtn--pri"
                onClick={() => void downloadPdf(x).catch(() => onToast(t('con.finv.toast.failed')))}
              >
                <Icon n="download" s={16} strokeWidth={1.8} />
                {t('con.finv.act.download')}
              </button>
            )}
          </div>
        )}
      </aside>
      {x && dlg === 'void' && (
        <ActionDialog
          title={t('con.finv.dlg.voidT', { no: x.number })}
          desc={t('con.finv.dlg.voidD')}
          okL={t('con.finv.act.void')}
          danger
          stepUpFirst
          onClose={() => setDlg(null)}
          onOk={async (_v, reason) => {
            await cunwrap(
              consoleApi.POST('/v1/platform/invoices/{id}/void', {
                params: { path: { id: x.id } },
                body: { reason },
              }),
            );
            setDlg(null);
            refresh();
            onToast(t('con.finv.toast.voided', { no: x.number }));
          }}
        />
      )}
      {x && dlg === 'pay' && (
        <ActionDialog
          title={t('con.finv.dlg.payT', { no: x.number })}
          desc={t('con.finv.dlg.payD', { n: formatMoney(x.outstanding) })}
          fields={[{ k: 'amount', l: 'con.finv.f.amount', type: 'in', im: 'numeric' }]}
          init={{ amount: x.outstanding }}
          okL={t('con.finv.act.pay')}
          check={(v) => (MONEY.test(clean(v.amount)) ? '' : ' ')}
          onClose={() => setDlg(null)}
          onOk={async (v, reason) => {
            const r = await cunwrap(
              consoleApi.POST('/v1/platform/invoices/{id}/payments', {
                params: { path: { id: x.id } },
                body: { amount: clean(v.amount), reason },
              }),
            );
            setDlg(null);
            refresh();
            onToast(
              r.tenantActivated
                ? t('con.finv.toast.activated', { no: x.number, co: x.tenantName })
                : t('con.finv.toast.paid', { no: x.number }),
            );
          }}
        />
      )}
      {x && dlg === 'pdf' && (
        <PdfDialog
          x={x}
          onClose={() => setDlg(null)}
          onDone={() => {
            setDlg(null);
            refresh();
            onToast(t('con.finv.toast.pdf', { no: x.number }));
          }}
        />
      )}
      {x && dlg === 'rerecord' && (
        <RecordInvoiceDialog
          replaces={x}
          onClose={() => setDlg(null)}
          onDone={(n) => {
            setDlg(null);
            onToast(t('con.finv.toast.recorded', { no: n.number }));
            nav(`/console/finance?inv=${n.id}`);
          }}
        />
      )}
    </>
  );
}

/** ยอดค้างรวมของใบที่เลยกำหนด (สตริงทศนิยม 2 ตำแหน่ง — รวมเป็นสตางค์ ไม่ผ่าน float) */
export function overdueTotal(rows: Pick<Invoice, 'overdue' | 'outstanding'>[]): string {
  const c = rows
    .filter((x) => x.overdue)
    .reduce((a, x) => a + BigInt(x.outstanding.replace('.', '')), 0n);
  const s = c.toString().padStart(3, '0');
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

/**
 * P1-ST3-T06 dialog "ส่งเตือน" (ต้นแบบ `A.remind` + `ask` เหตุผล) — ใช้ทั้งแท็บค้างชำระและ drawer ลูกค้าแท็บใบแจ้งหนี้
 * Idempotency-Key ต่อการเปิด dialog (กดซ้ำ/เน็ตหลุดแล้วส่งใหม่ = ไม่ส่งซ้ำ) · ผิดพลาด → โหลดรายการค้างชำระใหม่
 */
export function RemindDialog({
  tenantId,
  tenantName,
  outstanding,
  onClose,
  onToast,
}: {
  tenantId: string;
  tenantName: string;
  outstanding: string;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const { t } = useI18n();
  const [key] = useState(() => crypto.randomUUID());
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['console', 'dunning', 'aging'] });
  };
  return (
    <ActionDialog
      title={t('con.dun.dlgT', { co: tenantName })}
      desc={t('con.dun.dlgD', { n: formatMoney(outstanding) })}
      okL={t('con.dun.remind')}
      onClose={onClose}
      onOk={async (_v, reason) => {
        try {
          const r = await cunwrap(
            consoleApi.POST('/v1/platform/dunning/reminders', {
              params: { header: { 'Idempotency-Key': key } },
              body: { tenantId, reason },
            }),
          );
          onClose();
          onToast(t(r.recipients ? 'con.dun.toast' : 'con.dun.toastNone', { co: tenantName }));
        } finally {
          refresh();
        }
      }}
    />
  );
}

/**
 * แท็บ "ใบแจ้งหนี้" ใน drawer ลูกค้า — ต้นแบบ Console `dtab inv`: rows('ใบแจ้งค่าบริการ / ใบกำกับภาษี', เลขที่ · วันที่ / ยอด + ป้าย)
 * + btns "ส่งเตือนชำระ" (ไอคอน mail, `can('fin')` — role อื่นทึบ .5 + toast) = P1-ST3-T06 · คลิกแถว → drawer ของใบในหน้าการเงิน
 */
export function TenantInvoices({
  tenantId,
  tenantName,
  onToast,
}: {
  tenantId: string;
  tenantName: string;
  onToast: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const edit = can.finance(useStaff().data?.role);
  const [ask, setAsk] = useState(false);
  const q = useQuery({
    queryKey: ['console', 'invoices', 'tenant', tenantId],
    queryFn: () =>
      cunwrap(consoleApi.GET('/v1/platform/invoices', { params: { query: { tenantId } } })),
  });
  const rows = q.data?.data ?? [];
  return (
    <section className="con-sec">
      <span className="con-sec__t">{t('con.finv.drawerT')}</span>
      {q.isError && <span style={{ color: '#59606B' }}>{t('con.loadFailed')}</span>}
      <div style={{ display: 'flex', flexDirection: 'column' }} data-testid="tenant-invoices">
        {rows.map((x) => (
          <button
            key={x.id}
            type="button"
            onClick={() => nav(`/console/finance?inv=${x.id}`)}
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0,1fr) auto auto',
              gap: 12,
              alignItems: 'center',
              padding: '8px 0',
              border: 0,
              borderBottom: '1px solid #EBEDE8',
              background: 'transparent',
              textAlign: 'left',
              font: 'inherit',
              color: 'inherit',
              cursor: 'pointer',
            }}
          >
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontWeight: 500 }}>{x.number}</span>
              <span style={{ fontSize: 12.5, color: '#59606B' }}>{ymdText(x.issueDate, lang)}</span>
            </span>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: '#3B424C' }}>
              {t('con.finv.baht', { n: formatMoney(x.total) })}
            </span>
            <InvoiceBadge x={x} />
          </button>
        ))}
        {!q.isLoading && !rows.length && (
          <span style={{ color: '#59606B' }}>{t('con.finv.drawerEmpty')}</span>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button
          type="button"
          className="con-sbtn"
          style={edit ? undefined : { opacity: 0.5 }}
          onClick={() => (edit ? setAsk(true) : onToast(t('con.dun.noPerm')))}
        >
          <Icon n="mail" s={16} strokeWidth={1.8} />
          {t('con.dun.remindPay')}
        </button>
      </div>
      {ask && (
        <RemindDialog
          tenantId={tenantId}
          tenantName={tenantName}
          outstanding={overdueTotal(rows)}
          onClose={() => setAsk(false)}
          onToast={onToast}
        />
      )}
    </section>
  );
}
