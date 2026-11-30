import { Icon, useEscapeLayer, useModalFocus } from '@tms/ui';
import { useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { fieldErrors, problemText } from '../master/problems';
import { money } from '../rate-cards/rateFormat';
import { toSatang } from './adv';
import { useCashAdvanceMovement, type CashAdvance } from './useCashAdvances';

const METHODS = ['CASH', 'TRANSFER'] as const;
const LBL: CSSProperties = { fontSize: 12.5, fontWeight: 500, color: '#3B424C' };
const INPUT: CSSProperties = {
  height: 36,
  padding: '0 10px',
  border: '1px solid #C9CDC3',
  borderRadius: 8,
  background: '#FFFFFF',
  color: '#101418',
  font: 'inherit',
  boxSizing: 'border-box',
  width: '100%',
};

function F({ label, span, children }: { label: string; span?: boolean; children: ReactNode }) {
  return (
    <label
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        minWidth: 0,
        gridColumn: span ? 'span 2' : undefined,
      }}
    >
      <span style={LBL}>{label}</span>
      {children}
    </label>
  );
}

/**
 * dialog "บันทึกรับคืน / จ่ายเพิ่มให้คนขับ" (P2D-ST5-T04) — ต้นแบบ `adv` บันทึกส่วนต่างตอนอนุมัติเคลียร์ (toast "บันทึกรับคืน ฿…");
 * ระบบแยกเป็นการบันทึกเงินจริง (วิธีจ่าย/เลขอ้างอิง — คืนบางส่วนได้) ประกอบจากรูปแบบ dialog บันทึกจ่าย (vSp)
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T04] · ยอดเริ่มต้น = ยอดที่ต้องคืน/จ่ายเพิ่ม · เกิน → API 422
 */
export function MovementDialog({
  advance,
  kind,
  onClose,
  onDone,
}: {
  advance: CashAdvance;
  kind: 'REFUND' | 'PAYOUT';
  onClose: () => void;
  onDone: (amount: string) => void;
}) {
  const { t } = useI18n();
  const save = useCashAdvanceMovement();
  const due = kind === 'REFUND' ? advance.amounts.refundDue : advance.amounts.topUpDue;
  const [amount, setAmount] = useState(due === '0.00' ? '' : due);
  const [method, setMethod] = useState<(typeof METHODS)[number]>('CASH');
  const [ref, setRef] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const tid = useId();
  useEscapeLayer(true, onClose);
  useModalFocus(true, box);
  const sat = toSatang(amount);
  const bad = sat === null || sat <= 0n;
  const errs = fieldErrors(save.error, t);
  const err = save.error ? (errs.amount ?? problemText(save.error, t)) : null;
  const submit = () => {
    if (bad || save.isPending) return;
    const norm = `${sat! / 100n}.${String(sat! % 100n).padStart(2, '0')}`;
    save.mutate(
      {
        id: advance.id,
        version: advance.version,
        body: { kind, amount: norm, method, ...(ref.trim() ? { reference: ref.trim() } : {}) },
      },
      { onSuccess: () => onDone(norm) },
    );
  };
  return (
    <div className="tms-dialog__scrim" onClick={onClose}>
      <div
        ref={box}
        className="tms-dialog"
        style={{ width: 520 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={tid}
        tabIndex={-1}
        data-modal-focus=""
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tms-dialog__head">
          <div style={{ flex: 1 }}>
            <h2 id={tid} className="tms-dialog__title">
              {t(kind === 'REFUND' ? 'adv.mv.refundTitle' : 'adv.mv.payTitle')}{' '}
              <span className="tms-num" style={{ color: '#2257C4' }}>
                {advance.advanceNo}
              </span>
            </h2>
            <p className="tms-dialog__desc">{advance.driverName}</p>
          </div>
          <button
            type="button"
            className="tms-drawer__iconbtn"
            aria-label={t('drawer.close')}
            title={t('drawer.close')}
            onClick={onClose}
          >
            <Icon n="x" s={18} />
          </button>
        </div>
        <div className="tms-dialog__body">
          <div style={{ border: '1px solid #D9DCD4', borderRadius: 8, overflow: 'hidden' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '10px 12px',
                background: '#EEF0EC',
              }}
            >
              <span style={{ fontWeight: 600 }}>
                {t(kind === 'REFUND' ? 'adv.sum.back' : 'adv.sum.pay')}
              </span>
              <span className="tms-num" style={{ fontSize: 13, fontWeight: 600 }}>
                {t('ord.baht', { n: money(due) })}
              </span>
            </div>
          </div>
          <div
            style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12 }}
          >
            <F label={t('adv.mv.amount')}>
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                placeholder="0.00"
                className="tms-num"
                style={{ ...INPUT, fontSize: 13, textAlign: 'right' }}
              />
            </F>
            <F label={t('adv.mv.method')}>
              <select
                value={method}
                onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])}
                style={INPUT}
              >
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`adv.m.${m}` as MessageKey)}
                  </option>
                ))}
              </select>
            </F>
            <F label={t('adv.mv.ref')} span>
              <input
                value={ref}
                onChange={(e) => setRef(e.target.value)}
                placeholder={t('settle.pay.refPh')}
                maxLength={100}
                className="tms-num"
                style={{ ...INPUT, fontSize: 13 }}
              />
            </F>
          </div>
          {err && (
            <span className="tms-field-error" role="alert">
              {err}
            </span>
          )}
        </div>
        <div className="tms-dialog__foot">
          <button type="button" className="tms-dialog__cancel" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="tms-drawer__pri"
            style={{ height: 36, padding: '0 16px' }}
            disabled={bad || save.isPending}
            aria-busy={save.isPending}
            onClick={submit}
          >
            <Icon n="banknote" s={16} />
            {t('adv.mv.ok')}
          </button>
        </div>
      </div>
    </div>
  );
}
