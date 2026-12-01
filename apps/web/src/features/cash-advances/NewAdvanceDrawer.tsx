import { FormDrawer, FormField, FormSection, TextInput } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, unwrap } from '../../api';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { fieldErrors, problemText } from '../master/problems';
import { bangkokToday } from '../rate-cards/rateFormat';
import { toSatang } from './adv';
import { useCreateCashAdvance } from './useCashAdvances';

const METHODS = ['CASH', 'TRANSFER'] as const;
const NUM = { fontVariantNumeric: 'tabular-nums', textAlign: 'right' } as const;

/**
 * "บันทึกเบิกเงิน" (P2D-ST5-T04) — ต้นแบบ v4 `adv` ปุ่มหัวหน้าสร้างข้อมูลตัวอย่างทันที (ไม่มีฟอร์ม) → ประกอบฟอร์มจาก FormDrawer
 * ของต้นแบบ (cfOpen) [DECISION — lead 30 พ.ย. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T04 · PO 24 พ.ย. ประกอบจากรูปแบบต้นแบบ]
 * ช่อง: คนขับ (เฉพาะคนขับบริษัทที่ใช้งาน/ลา) · เที่ยว (ไม่บังคับ — เบิกต่อวัน) · วันที่เบิก · ยอดเบิก · วิธีจ่าย · เลขอ้างอิง · วัตถุประสงค์
 */
export function NewAdvanceDrawer({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string, no: string, amount: string) => void;
}) {
  const { t } = useI18n();
  const create = useCreateCashAdvance();
  const [driverId, setDriverId] = useState('');
  const [tripId, setTripId] = useState('');
  const [date, setDate] = useState(bangkokToday());
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('CASH');
  const [ref, setRef] = useState('');
  const [purpose, setPurpose] = useState('');
  const [tried, setTried] = useState(false);
  // คีย์กันส่งซ้ำ — เปลี่ยนเมื่อข้อมูลเปลี่ยน (ส่งซ้ำข้อมูลเดิม = ได้รายการเดิม)
  const idem = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- คีย์ใหม่ต่อชุดข้อมูล
    [driverId, tripId, date, amount, method, ref, purpose],
  );
  const drivers = useQuery({
    queryKey: ['cash-advances', 'drivers'],
    queryFn: () =>
      unwrap(
        api.GET('/v1/drivers', {
          params: { query: { limit: 200, status: 'active,on_leave' } as never },
        }),
      ),
  });
  const own = (drivers.data?.data ?? []).filter((d) => d.employmentType !== 'CARRIER_DRIVER');
  const trips = useQuery({
    queryKey: ['cash-advances', 'trips', driverId],
    enabled: !!driverId,
    queryFn: () =>
      unwrap(
        api.GET('/v1/trips', {
          params: {
            query: {
              limit: 50,
              sort: '-updatedAt',
              driverId,
              status: 'PLANNING,OFFERED,ASSIGNED,DISPATCHED,IN_PROGRESS,COMPLETED',
            } as never,
          },
        }),
      ),
  });
  const sat = toSatang(amount);
  const local: Record<string, string> = {};
  if (!driverId) local.driverId = t('field.required');
  if (!date) local.advanceDate = t('field.required');
  if (sat === null || sat <= 0n) local.amount = t('adv.err.amount');
  const api422 = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...api422 };
  const topErr = create.error && !Object.keys(api422).length ? problemText(create.error, t) : null;
  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || create.isPending) return;
    const norm = `${sat! / 100n}.${String(sat! % 100n).padStart(2, '0')}`;
    create.mutate(
      {
        idempotencyKey: idem,
        body: {
          driverId,
          ...(tripId ? { tripId } : {}),
          advanceDate: date,
          amount: norm,
          method,
          ...(ref.trim() ? { reference: ref.trim() } : {}),
          ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
        },
      },
      { onSuccess: (r) => onCreated(r.id, r.advanceNo, r.amounts.received) },
    );
  };
  return (
    <FormDrawer
      open
      title={t('adv.new.title')}
      subtitle={t('adv.new.sub')}
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && Object.keys(local).length
        ? { alert: t('form.incomplete', { n: Object.keys(local).length }) }
        : {})}
      onSubmit={submit}
      footer={
        <>
          <button type="button" className="tms-fdrawer__cancel" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="tms-drawer__pri"
            style={{ height: 40, padding: '0 18px' }}
            disabled={create.isPending}
          >
            {t('adv.new.ok')}
          </button>
        </>
      }
    >
      {topErr && <div className="tms-alert">{topErr}</div>}
      <FormSection title={t('adv.new.sec')}>
        <FormField label={t('adv.f.driver')} required span={2} error={errs.driverId}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={driverId}
              onChange={(e) => {
                setDriverId(e.target.value);
                setTripId('');
              }}
            >
              <option value="">{t('adv.f.driverPh')}</option>
              {own.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('adv.f.trip')} span={2} error={errs.tripId} hint={t('adv.f.tripHint')}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={tripId}
              disabled={!driverId}
              onChange={(e) => setTripId(e.target.value)}
            >
              <option value="">{t('adv.f.tripNone')}</option>
              {(trips.data?.data ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.tripNo ?? x.id}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('adv.f.date')} required error={errs.advanceDate}>
          {(p) => (
            <TextInput {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          )}
        </FormField>
        <FormField label={t('adv.f.amount')} required error={errs.amount}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              style={NUM}
              onChange={(e) => setAmount(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('adv.f.method')} error={errs.method}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={method}
              onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])}
            >
              {METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`adv.m.${m}` as MessageKey)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('adv.f.ref')} error={errs.reference}>
          {(p) => (
            <TextInput
              {...p}
              maxLength={100}
              value={ref}
              placeholder={t('settle.pay.refPh')}
              onChange={(e) => setRef(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('adv.f.purpose')} span={2} error={errs.purpose}>
          {(p) => (
            <TextInput
              {...p}
              maxLength={200}
              value={purpose}
              placeholder={t('adv.f.purposePh')}
              onChange={(e) => setPurpose(e.target.value)}
            />
          )}
        </FormField>
      </FormSection>
    </FormDrawer>
  );
}
