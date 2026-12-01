import {
  ActivityTimeline,
  Badge,
  Drawer,
  DrawerFooterButtons,
  EmptyState,
  Icon,
  KeyValues,
  ReasonDialog,
  statusOf,
  type TimelineItem,
} from '@tms/ui';
import { useRef, useState, type CSSProperties } from 'react';
import { formatDateTime, useI18n } from '../../i18n';
import { problemText } from '../master/problems';
import { money, useDateText } from '../rate-cards/rateFormat';
import { uploadReceipt } from '../trips/useFieldCharges';
import {
  abs,
  advErrorText,
  categoryLabel,
  CATEGORIES,
  isNeg,
  isOpen,
  previewDiff,
  statusLabel,
  toSatang,
  type Category,
} from './adv';
import { MovementDialog } from './MovementDialog';
import {
  useCashAdvance,
  useCashAdvanceDecision,
  useSubmitCashAdvance,
  type CashAdvance,
} from './useCashAdvances';

const SEC: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  paddingBottom: 20,
  borderBottom: '1px solid #E4E6E0',
};
const SEC_T: CSSProperties = { fontSize: 12.5, fontWeight: 600, color: '#3B424C' };
const LINE: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0,1fr) 130px auto',
  gap: 8,
  alignItems: 'center',
  padding: '8px 10px',
  background: '#F4F5F2',
  border: '1px solid #E4E6E0',
  borderRadius: 12,
};
const AMT_INPUT: CSSProperties = {
  height: 36,
  padding: '0 10px',
  border: '1px solid #C9CDC3',
  borderRadius: 8,
  background: '#FFFFFF',
  color: '#101418',
  fontVariantNumeric: 'tabular-nums',
  fontSize: 13,
  textAlign: 'right',
  width: '100%',
  boxSizing: 'border-box',
};

interface Draft {
  key: string;
  id?: string;
  category: Category;
  amount: string;
  docId: string | null;
  docName: string | null;
}

/** รายการเริ่มต้นของการเคลียร์ (ต้นแบบ: ค่าทางด่วน + ค่าน้ำมันเติมระหว่างทาง ยอดว่าง) */
const TEMPLATE: Category[] = ['TOLL', 'FUEL'];

function initialDraft(a: CashAdvance): Draft[] {
  const manual = a.expenses.filter((e) => e.source === 'MANUAL' && e.status !== 'VOIDED');
  if (manual.length)
    return manual.map((e) => ({
      key: e.id,
      id: e.id,
      category: e.category as Category,
      amount: e.amount,
      docId: e.receipt?.id ?? null,
      docName: e.receipt?.filename ?? null,
    }));
  const hasLinked = a.expenses.some((e) => e.source !== 'MANUAL' && e.status !== 'VOIDED');
  return hasLinked
    ? []
    : TEMPLATE.map((c, i) => ({
        key: `n${i}`,
        category: c,
        amount: '',
        docId: null,
        docName: null,
      }));
}

/**
 * drawer เงินเบิก (ต้นแบบ TMS v4 vPanel 'adv'): แท็บ เคลียร์ค่าใช้จ่าย / เอกสาร / บันทึกระบบ ·
 * ข้อมูล (คนขับ เที่ยว วันที่เบิก) + ยอดเบิก + "ค่าใช้จ่ายระหว่างเที่ยว" (รายการ + ยอด + มี/ไม่มีใบเสร็จ) + ตารางสรุป + คำเตือนใบเสร็จ
 * ปุ่มท้าย: เบิกแล้ว/รอเคลียร์ = "เคลียร์ค่าใช้จ่าย" · รออนุมัติ = "ตีกลับ" + "อนุมัติเคลียร์" (เหตุผลบังคับ — ReasonDialog)
 * ส่วนที่ประกอบเพิ่ม [DECISION spec/12 §3 แถว P2D-ST5-T04]: ประเภทค่าใช้จ่ายเลือกได้ (ต้นแบบเป็นข้อความคงที่) ·
 * ปุ่ม "มี/ไม่มีใบเสร็จ" = แนบ/เอาไฟล์ใบเสร็จออก · เคลียร์แล้วยังมีส่วนต่าง = ปุ่ม "บันทึกรับคืน"/"บันทึกจ่ายเพิ่ม" ·
 * เมนู ⋯ บันทึกรับคืน (คืนเงินทอนก่อนเคลียร์) / ยกเลิกรายการเบิก · กล่องเหตุผลตีกลับล่าสุด · "พิมพ์ใบเบิก" ซ่อน
 */
export function CashAdvanceDrawer({
  id,
  canWrite,
  canApprove,
  onClose,
  onToast,
}: {
  id: string;
  canWrite: boolean;
  canApprove: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const dateText = useDateText();
  const q = useCashAdvance(id);
  const [tab, setTab] = useState('sum');
  const a = q.data;
  const labels = { close: t('drawer.close'), more: t('drawer.more') };
  const tabs = [
    { key: 'sum', label: t('adv.tab.sum') },
    { key: 'docs', label: t('adv.tab.docs') },
    { key: 'log', label: t('adv.tab.log') },
  ];
  if (!a)
    return (
      <Drawer
        open
        onClose={onClose}
        kind={t('adv.kind')}
        title={q.isError ? '—' : '…'}
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
      >
        {q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('adv.loadError')}
            description={problemText(q.error, t) ?? ''}
          />
        ) : (
          <EmptyState icon="loader" title={t('table.loading')} />
        )}
      </Drawer>
    );
  return (
    <Loaded
      key={`${a.id}:${a.version}`}
      a={a}
      tab={tab}
      setTab={setTab}
      tabs={tabs}
      labels={labels}
      canWrite={canWrite}
      canApprove={canApprove}
      onClose={onClose}
      onToast={onToast}
      refetch={() => void q.refetch()}
      dateText={dateText}
      lang={lang}
    />
  );
}

function Loaded({
  a,
  tab,
  setTab,
  tabs,
  labels,
  canWrite,
  canApprove,
  onClose,
  onToast,
  refetch,
  dateText,
  lang,
}: {
  a: CashAdvance;
  tab: string;
  setTab: (k: string) => void;
  tabs: { key: string; label: string }[];
  labels: { close: string; more: string };
  canWrite: boolean;
  canApprove: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
  refetch: () => void;
  dateText: (iso: string) => string;
  lang: ReturnType<typeof useI18n>['lang'];
}) {
  const { t } = useI18n();
  const open = isOpen(a.status);
  const editable = open && canWrite;
  const [draft, setDraft] = useState<Draft[]>(() => initialDraft(a));
  const [busyUp, setBusyUp] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<'approve' | 'return' | 'cancel' | null>(null);
  const [mv, setMv] = useState<'REFUND' | 'PAYOUT' | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const upFor = useRef<string | null>(null);
  const submit = useSubmitCashAdvance();
  const decide = useCashAdvanceDecision();

  // รายการที่ผูกจากแหล่งอื่น (บันทึกน้ำมัน/แอป) — ที่ถูกตีกลับแยกแสดง ไม่นับในยอด/คำเตือนใบเสร็จ (P2D-ST5-T06 QA)
  const linkedAll = a.expenses.filter((e) => e.source !== 'MANUAL' && e.status !== 'VOIDED');
  const linked = linkedAll.filter((e) => e.status !== 'REJECTED');
  const rejected = a.expenses.filter((e) => e.status === 'REJECTED');
  const live = a.expenses.filter((e) => e.status !== 'VOIDED' && e.status !== 'REJECTED');
  // ยอดระหว่างแก้ = พรีวิวจากรายการที่กรอก · นอกนั้นใช้ยอดจาก API
  const pv = editable
    ? previewDiff(
        a.amounts.received,
        a.amounts.refunded,
        draft.map((d) => d.amount),
        linked.map((e) => e.amount),
      )
    : { used: a.amounts.used, diff: a.amounts.diff };
  const diffLabel = t(isNeg(pv.diff) ? 'adv.sum.pay' : 'adv.sum.back');
  const noRc = editable
    ? draft.filter((d) => (toSatang(d.amount) ?? 0n) > 0n && !d.docId).length +
      linked.filter((e) => !e.receipt).length
    : live.filter((e) => !e.receipt).length;
  const lastReturn = [...a.reviews].reverse().find((r) => r.decision === 'RETURN');
  const b = statusOf(statusLabel(t, a.status));

  const setLine = (key: string, patch: Partial<Draft>) =>
    setDraft((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const pickFile = (key: string) => {
    upFor.current = key;
    fileRef.current?.click();
  };
  const upload = async (files: FileList | null) => {
    const f = files?.[0];
    const key = upFor.current;
    if (fileRef.current) fileRef.current.value = '';
    if (!f || !key) return;
    setBusyUp(key);
    try {
      const docId = await uploadReceipt(f, f.name);
      setLine(key, { docId, docName: f.name });
    } catch (e) {
      setErr(e instanceof Error && e.message === 'bad_file' ? t('adv.rc.bad') : problemText(e, t));
    } finally {
      setBusyUp(null);
    }
  };

  const doSubmit = () => {
    const lines = draft.filter((d) => (toSatang(d.amount) ?? 0n) > 0n);
    const bad = draft.some((d) => d.amount.trim() !== '' && toSatang(d.amount) === null);
    if (bad) return setErr(t('adv.err.amount'));
    if (!lines.length && !linked.length) return setErr(t('adv.err.none'));
    setErr(null);
    submit.mutate(
      {
        id: a.id,
        version: a.version,
        expenses: lines.map((d) => {
          const s = toSatang(d.amount)!;
          return {
            ...(d.id ? { id: d.id } : {}),
            category: d.category,
            amount: `${s / 100n}.${String(s % 100n).padStart(2, '0')}`,
            ...(d.docId ? { receiptDocumentId: d.docId } : {}),
          };
        }),
      },
      {
        onSuccess: () => onToast(t('adv.submit.done', { no: a.advanceNo })),
        onError: (e) => {
          setErr(advErrorText(e, t));
          refetch();
        },
      },
    );
  };

  const total = (label: string, value: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <span style={{ fontSize: 12.5, fontWeight: 500, color: '#59606B' }}>{label}</span>
      <span
        className="tms-num"
        style={{ fontSize: 20, fontWeight: 600, color: '#101418', whiteSpace: 'nowrap' }}
      >
        {t('adv.baht', { n: money(abs(value)) })}
      </span>
    </div>
  );
  const diffNonZero = pv.diff !== '0.00' && pv.diff !== '-0.00';
  let footer = null;
  if (open)
    footer = (
      <>
        {total(diffLabel, pv.diff)}
        <span style={{ flex: 1 }} />
        {editable && (
          <DrawerFooterButtons
            primary={{
              label: t('adv.act.clear'),
              icon: 'receipt',
              disabled: submit.isPending || !!busyUp,
              onClick: doSubmit,
            }}
          />
        )}
      </>
    );
  else if (a.status === 'SUBMITTED')
    footer = (
      <>
        {total(diffLabel, pv.diff)}
        <span style={{ flex: 1 }} />
        {canApprove && !a.submittedBySelf && (
          <DrawerFooterButtons
            secondary={[{ label: t('adv.act.return'), onClick: () => setAsk('return') }]}
            primary={{
              label: t('adv.act.approve'),
              icon: 'circle-check',
              onClick: () => setAsk('approve'),
            }}
          />
        )}
        {/* maker-checker: ผู้ส่งเคลียร์เห็นปุ่มอนุมัติแบบปิด + เหตุผล (API ตอบ 403 self_approval_forbidden อยู่แล้ว) */}
        {canApprove && a.submittedBySelf && (
          <DrawerFooterButtons
            primary={{
              label: t('adv.act.approve'),
              icon: 'circle-check',
              disabled: true,
              title: t('adv.selfSubmit'),
            }}
          />
        )}
      </>
    );
  else if (a.status === 'CLEARED' && diffNonZero)
    footer = (
      <>
        {total(diffLabel, pv.diff)}
        <span style={{ flex: 1 }} />
        {canWrite && (
          <DrawerFooterButtons
            primary={{
              label: t(isNeg(pv.diff) ? 'adv.act.payMore' : 'adv.act.refund'),
              icon: 'banknote',
              onClick: () => setMv(isNeg(pv.diff) ? 'PAYOUT' : 'REFUND'),
            }}
          />
        )}
      </>
    );

  // เมนู ⋯ แสดงเสมอ (ต้นแบบ) — ดูกิจกรรม + รับคืน (คืนเงินทอน) + ยกเลิกรายการบันทึกผิด (ท้ายสุด สีแดง)
  const menu = [
    { label: t('adv.menu.log'), icon: 'history', onClick: () => setTab('log') },
    ...(canWrite &&
    a.status !== 'CANCELLED' &&
    a.status !== 'CLEARED' &&
    a.amounts.refundDue !== '0.00'
      ? [{ label: t('adv.act.refund'), icon: 'undo-2', onClick: () => setMv('REFUND' as const) }]
      : []),
    ...(canWrite && open && live.length === 0 && a.movements.length === 1
      ? [
          {
            label: t('adv.act.cancel'),
            icon: 'ban',
            danger: true,
            onClick: () => setAsk('cancel' as const),
          },
        ]
      : []),
  ];

  const sumRows = [
    { k: t('adv.sum.amt'), v: money(a.amounts.received), strong: false },
    { k: t('adv.sum.used'), v: money(pv.used), strong: false },
    ...(a.amounts.refunded !== '0.00'
      ? [{ k: t('adv.sum.refunded'), v: money(a.amounts.refunded), strong: false }]
      : []),
    { k: diffLabel, v: money(abs(pv.diff)), strong: true },
  ];

  const log: TimelineItem[] = [
    ...a.movements.map((m) => ({
      key: m.id,
      at: m.createdAt,
      title: t(m.kind === 'REFUND' ? 'adv.log.refund' : 'adv.log.pay', { n: money(m.amount) }),
      sub: `${formatDateTime(m.paidAt, lang)} · ${t(`adv.m.${m.method}` as never)}${m.reference ? ` · ${m.reference}` : ''}${m.createdByName ? ` · ${m.createdByName}` : ''}`,
      badge: { label: t('bill.step.done'), tone: 'ok' as const, icon: 'banknote' },
    })),
    ...(a.submittedAt
      ? [
          {
            key: 'sub',
            at: a.submittedAt,
            title: t('adv.log.submit'),
            sub: `${formatDateTime(a.submittedAt, lang)}${a.submittedByName ? ` · ${a.submittedByName}` : ''}`,
            badge: { label: t('bill.step.done'), tone: 'ok' as const, icon: 'receipt' },
          },
        ]
      : []),
    ...a.reviews.map((r, i) => ({
      key: `rv${i}`,
      at: r.decidedAt,
      title: t(r.decision === 'APPROVE' ? 'adv.log.approve' : 'adv.log.return'),
      sub: `${formatDateTime(r.decidedAt, lang)}${r.decidedByName ? ` · ${r.decidedByName}` : ''} · ${r.reason}`,
      badge:
        r.decision === 'APPROVE'
          ? { label: t('bill.step.done'), tone: 'ok' as const, icon: 'circle-check' }
          : { label: t('adv.st.CLEARING'), tone: 'warn' as const, icon: 'undo-2' },
    })),
    ...(a.cancelledAt
      ? [
          {
            key: 'cx',
            at: a.cancelledAt,
            title: t('adv.log.cancel'),
            sub: `${formatDateTime(a.cancelledAt, lang)} · ${a.cancelReason ?? ''}`,
            badge: { label: t('adv.st.CANCELLED'), tone: 'err' as const, icon: 'ban' },
          },
        ]
      : []),
  ]
    .sort((x, y) => y.at.localeCompare(x.at))
    .map(({ at: _at, ...x }) => x);

  const receipts = live.filter((e) => e.receipt);

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        kind={t('adv.kind')}
        title={a.advanceNo}
        subtitle={[a.driverName, a.tripNo].filter(Boolean).join(' · ')}
        badge={<Badge label={statusLabel(t, a.status)} tone={b.tone} icon={b.icon} />}
        menu={menu}
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
        footer={footer}
      >
        {tab === 'sum' && (
          <>
            <KeyValues
              title={t('adv.kv.title')}
              items={[
                { k: t('adv.kv.d'), v: a.driverName },
                { k: t('adv.kv.trp'), v: <span className="tms-num">{a.tripNo ?? '—'}</span> },
                { k: t('adv.kv.date'), v: dateText(a.advanceDate) },
                ...(a.purpose ? [{ k: t('adv.kv.purpose'), v: a.purpose }] : []),
                ...(a.cancelReason ? [{ k: t('adv.kv.cancel'), v: a.cancelReason }] : []),
              ]}
            />
            <section style={SEC}>
              <span style={SEC_T}>{t('adv.kv.money')}</span>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '6px 0',
                }}
              >
                <span style={{ color: '#3B424C' }}>{t('adv.sum.amt')}</span>
                <span className="tms-num" style={{ whiteSpace: 'nowrap' }}>
                  {money(a.amounts.received)}
                </span>
              </div>
            </section>
            {lastReturn && open && (
              <div
                style={{
                  background: '#FCF0DC',
                  borderRadius: 8,
                  padding: '10px 14px',
                  display: 'flex',
                  gap: 8,
                }}
              >
                <Icon n="triangle-alert" s={16} style={{ color: '#8F5500', marginTop: 3 }} />
                <span>{t('adv.returned', { r: lastReturn.reason })}</span>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              >
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#13213F' }}>
                  {t('adv.lines.title')}
                </h3>
                {editable && (
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((xs) => [
                        ...xs,
                        {
                          key: `n${Date.now()}`,
                          category: 'PARKING',
                          amount: '',
                          docId: null,
                          docName: null,
                        },
                      ])
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      height: 32,
                      padding: '0 14px',
                      border: '1px solid #9DB6E3',
                      borderRadius: 999,
                      background: '#FFFFFF',
                      color: '#2257C4',
                      fontWeight: 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <Icon n="plus" s={16} />
                    {t('adv.lines.add')}
                  </button>
                )}
              </div>
              {editable &&
                draft.map((d) => (
                  <div key={d.key} style={LINE}>
                    <select
                      aria-label={t('adv.lines.cat')}
                      value={d.category}
                      onChange={(e) => setLine(d.key, { category: e.target.value as Category })}
                      style={{
                        border: 0,
                        appearance: 'none',
                        background: 'transparent',
                        font: 'inherit',
                        color: '#101418',
                        padding: 0,
                        minWidth: 0,
                        cursor: 'pointer',
                      }}
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {categoryLabel(t, c)}
                        </option>
                      ))}
                    </select>
                    <input
                      aria-label={t('adv.lines.amt', { c: categoryLabel(t, d.category) })}
                      value={d.amount}
                      inputMode="decimal"
                      placeholder="0.00"
                      onChange={(e) => setLine(d.key, { amount: e.target.value })}
                      style={AMT_INPUT}
                    />
                    <RcPill
                      on={!!d.docId}
                      busy={busyUp === d.key}
                      title={d.docName ?? undefined}
                      onClick={() =>
                        d.docId ? setLine(d.key, { docId: null, docName: null }) : pickFile(d.key)
                      }
                    />
                  </div>
                ))}
              {(editable ? linked : live).map((e) => (
                <div key={e.id} style={LINE}>
                  <span>{categoryLabel(t, e.category)}</span>
                  <span className="tms-num" style={{ fontSize: 13, textAlign: 'right' }}>
                    {money(e.amount)}
                  </span>
                  <RcPill on={!!e.receipt} />
                </div>
              ))}
              {rejected.map((e) => (
                <div key={e.id} style={{ ...LINE, background: '#FFFFFF', color: '#59606B' }}>
                  <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span style={{ textDecoration: 'line-through' }}>
                      {categoryLabel(t, e.category)}
                    </span>
                    {e.decisionReason && (
                      <span style={{ fontSize: 12.5 }}>
                        {t('adv.rejected.reason', { r: e.decisionReason })}
                      </span>
                    )}
                  </span>
                  <span
                    className="tms-num"
                    style={{ fontSize: 13, textAlign: 'right', textDecoration: 'line-through' }}
                  >
                    {money(e.amount)}
                  </span>
                  <span
                    style={{
                      height: 26,
                      padding: '0 10px',
                      borderRadius: 999,
                      background: '#FBE9E7',
                      color: '#B3322A',
                      fontSize: 12,
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {t('adv.rejected.pill')}
                  </span>
                </div>
              ))}
              <input
                ref={fileRef}
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp,application/pdf"
                onChange={(e) => void upload(e.target.files)}
              />
              <div style={{ border: '1px solid #D9DCD4', borderRadius: 12, overflow: 'hidden' }}>
                {sumRows.map((r) => (
                  <div
                    key={r.k}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      padding: '8px 12px',
                      borderBottom: '1px solid #E4E6E0',
                      background: r.strong ? '#F4F5F2' : '#FFFFFF',
                    }}
                  >
                    <span style={{ fontWeight: r.strong ? 600 : 400 }}>{r.k}</span>
                    <span
                      className="tms-num"
                      style={{ fontSize: 13, fontWeight: r.strong ? 600 : 400 }}
                    >
                      {r.v}
                    </span>
                  </div>
                ))}
              </div>
              {a.warnings.includes('possible_duplicate_fuel') && (
                <span style={{ color: '#8F5500', fontWeight: 500 }}>{t('adv.warn.dupFuel')}</span>
              )}
              {noRc > 0 && (
                <span style={{ color: '#8F5500', fontWeight: 500 }}>
                  {t('adv.warn.noRc', { n: noRc })}
                </span>
              )}
              {err && (
                <span className="tms-field-error" role="alert">
                  {err}
                </span>
              )}
            </div>
          </>
        )}
        {tab === 'docs' &&
          (receipts.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {receipts.map((e) => (
                <a
                  key={e.id}
                  href={e.receipt!.downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    border: '1px solid #D9DCD4',
                    borderRadius: 8,
                    background: '#FFFFFF',
                    color: '#101418',
                    textDecoration: 'none',
                  }}
                >
                  <Icon n="image" s={18} style={{ color: '#2257C4' }} />
                  <span style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontWeight: 500 }}>
                      {t('adv.doc.name', { c: categoryLabel(t, e.category) })}
                    </span>
                    <span style={{ fontSize: 12.5, color: '#59606B' }}>
                      {e.receipt!.filename ?? e.receipt!.mime}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <EmptyState icon="paperclip" title={t('adv.doc.none')} />
          ))}
        {tab === 'log' && <ActivityTimeline items={log} />}
      </Drawer>
      {ask && (
        <ReasonDialog
          open
          title={t(`adv.ask.${ask}.title`, { no: a.advanceNo })}
          description={t(`adv.ask.${ask}.desc`)}
          label={t('adv.ask.reason')}
          placeholder={t('adv.ask.ph')}
          okLabel={t(`adv.ask.${ask}.ok`)}
          okIcon={ask === 'approve' ? 'circle-check' : ask === 'return' ? 'undo-2' : 'ban'}
          cancelLabel={t('common.cancel')}
          closeLabel={t('drawer.close')}
          busy={decide.isPending}
          error={advErrorText(decide.error, t)}
          onClose={() => {
            decide.reset();
            setAsk(null);
          }}
          onOk={(reason) =>
            decide.mutate(
              { id: a.id, version: a.version, action: ask, reason },
              {
                onSuccess: () => {
                  setAsk(null);
                  onToast(
                    ask === 'approve'
                      ? t(isNeg(a.amounts.diff) ? 'adv.approve.donePay' : 'adv.approve.doneBack', {
                          no: a.advanceNo,
                          n: money(abs(a.amounts.diff)),
                        })
                      : t(`adv.${ask}.done`, { no: a.advanceNo }),
                  );
                },
                onError: () => refetch(),
              },
            )
          }
        />
      )}
      {mv && (
        <MovementDialog
          advance={a}
          kind={mv}
          onClose={() => setMv(null)}
          onDone={(n) => {
            setMv(null);
            onToast(
              t(mv === 'REFUND' ? 'adv.mv.doneBack' : 'adv.mv.donePay', {
                no: a.advanceNo,
                n: money(n),
              }),
            );
          }}
        />
      )}
    </>
  );
}

/** ป้าย "มีใบเสร็จ" (เขียว) / "ไม่มีใบเสร็จ" (ส้ม) ของต้นแบบ — ในโหมดแก้ กด = แนบ/เอาไฟล์ออก */
function RcPill({
  on,
  busy,
  title,
  onClick,
}: {
  on: boolean;
  busy?: boolean;
  title?: string | undefined;
  onClick?: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick || busy}
      title={title}
      style={{
        height: 26,
        padding: '0 10px',
        border: 0,
        borderRadius: 999,
        background: on ? '#E6F4EC' : '#FCF0DC',
        color: on ? '#17733F' : '#8F5500',
        fontSize: 12,
        fontWeight: 600,
        cursor: onClick ? 'pointer' : 'default',
        whiteSpace: 'nowrap',
      }}
    >
      {busy ? t('fc.uploading') : t(on ? 'adv.rc.yes' : 'adv.rc.no')}
    </button>
  );
}
