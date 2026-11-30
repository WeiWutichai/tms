import { FormDrawer, FormField, FormSection, TextInput } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { api, unwrap } from '../../api';
import { useI18n } from '../../i18n';
import { fieldErrors, problemText } from '../master/problems';
import { uploadReceipt } from '../trips/useFieldCharges';
import { vehPlate } from '../vehicles/useVehicles';
import { calcAmount, normMoney, typeLabel } from './fuel';
import { useCreateFuelLog, type FuelLog } from './useFuelLogs';

const TYPES = ['FUEL', 'TOLL', 'PARKING', 'FINE', 'OTHER'] as const;
const NUM = { fontVariantNumeric: 'tabular-nums', textAlign: 'right' } as const;
/** วันเวลาไทยตอนนี้ "YYYY-MM-DDTHH:mm" (ค่าเริ่มของช่อง datetime-local) */
const nowLocal = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 16);

/**
 * "บันทึกเติมน้ำมัน" (P2D-ST5-T06) — ต้นแบบ v4 `fuel` ปุ่มหัวหน้าสร้างข้อมูลตัวอย่างทันที (ไม่มีฟอร์ม) → ประกอบฟอร์มจาก FormDrawer
 * ของต้นแบบ [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3 แถว P2D-ST5-T06 · PO 24 พ.ย. ประกอบจากรูปแบบต้นแบบ]
 * ช่องตาม docs/04 B2 ส่วน 6 + E2 M8: ประเภท · รถ · คนขับ · วันเวลา · ปั๊ม/ผู้ขาย · ลิตร + บาท/ลิตร + เต็มถัง (น้ำมัน) ·
 * รวม (ค่าเริ่ม = ลิตร × ราคา) · เลขไมล์ · เงินเบิก (ไม่บังคับ) · รูปใบเสร็จ · หมายเหตุ
 */
export function NewFuelDrawer({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (x: FuelLog) => void;
}) {
  const { t } = useI18n();
  const create = useCreateFuelLog();
  const [type, setType] = useState<(typeof TYPES)[number]>('FUEL');
  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [at, setAt] = useState(nowLocal());
  const [station, setStation] = useState('');
  const [liters, setLiters] = useState('');
  const [ppl, setPpl] = useState('');
  const [full, setFull] = useState(false);
  const [amount, setAmount] = useState('');
  const [amountTouched, setAmountTouched] = useState(false);
  const [odo, setOdo] = useState('');
  const [advId, setAdvId] = useState('');
  const [doc, setDoc] = useState<{ id: string; name: string } | null>(null);
  const [upErr, setUpErr] = useState<string | null>(null);
  const [busyUp, setBusyUp] = useState(false);
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const isFuel = type === 'FUEL';
  const idem = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- คีย์ใหม่ต่อชุดข้อมูล
    [type, vehicleId, driverId, at, station, liters, ppl, full, amount, odo, advId, doc, note],
  );
  const vehicles = useQuery({
    queryKey: ['fuel-logs', 'vehicles'],
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicles', {
          params: { query: { limit: 200, status: 'ready,maintenance,parked' } as never },
        }),
      ),
  });
  const drivers = useQuery({
    queryKey: ['fuel-logs', 'drivers'],
    queryFn: () =>
      unwrap(
        api.GET('/v1/drivers', {
          params: { query: { limit: 200, status: 'active,on_leave' } as never },
        }),
      ),
  });
  const advances = useQuery({
    queryKey: ['fuel-logs', 'advances', driverId],
    enabled: !!driverId,
    queryFn: () =>
      unwrap(
        api.GET('/v1/cash-advances', {
          params: { query: { limit: 50, driverId, status: 'PAID,CLEARING,SUBMITTED' } as never },
        }),
      ),
  });
  const auto = isFuel && !amountTouched ? calcAmount(liters, ppl) : null;
  const amountShown = auto ?? amount;
  const amt = normMoney(amountShown);
  const local: Record<string, string> = {};
  if (!vehicleId) local.vehicleId = t('field.required');
  if (!at) local.filledAt = t('field.required');
  if (!amt || amt === '0.00') local.amount = t('fuel.err.amount');
  if (isFuel && liters.trim() && !normMoney(liters)) local.liters = t('fuel.err.num');
  if (isFuel && ppl.trim() && !normMoney(ppl)) local.pricePerLiter = t('fuel.err.num');
  if (isFuel && full && !liters.trim()) local.liters = t('fuel.err.fullTank');
  if (odo.trim() && !/^\d{1,8}(\.\d)?$/.test(odo.replace(/,/g, '').trim()))
    local.odometerKm = t('fuel.err.num');
  const api422 = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...api422 };
  const topErr = create.error && !Object.keys(api422).length ? problemText(create.error, t) : null;

  const pickFile = async (f: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!f) return;
    setBusyUp(true);
    setUpErr(null);
    try {
      setDoc({ id: await uploadReceipt(f, f.name), name: f.name });
    } catch (e) {
      setUpErr(
        e instanceof Error && e.message === 'bad_file' ? t('adv.rc.bad') : problemText(e, t),
      );
    } finally {
      setBusyUp(false);
    }
  };

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || create.isPending || busyUp) return;
    create.mutate(
      {
        idempotencyKey: idem,
        body: {
          vehicleId,
          entryType: type,
          filledAt: new Date(`${at}:00+07:00`).toISOString(),
          amount: amt!,
          ...(driverId ? { driverId } : {}),
          ...(station.trim() ? { station: station.trim() } : {}),
          ...(isFuel && liters.trim() ? { liters: normMoney(liters)! } : {}),
          ...(isFuel && ppl.trim() ? { pricePerLiter: normMoney(ppl)! } : {}),
          isFullTank: isFuel && full,
          ...(odo.trim() ? { odometerKm: Number(odo.replace(/,/g, '')) } : {}),
          ...(advId ? { cashAdvanceId: advId } : {}),
          ...(doc ? { receiptDocumentId: doc.id } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      },
      { onSuccess: (r) => onCreated(r) },
    );
  };

  return (
    <FormDrawer
      open
      title={t('fuel.new.title')}
      subtitle={t('fuel.new.sub')}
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
            disabled={create.isPending || busyUp}
          >
            {t('fuel.new.ok')}
          </button>
        </>
      }
    >
      {topErr && <div className="tms-alert">{topErr}</div>}
      <FormSection title={t('fuel.new.sec')}>
        <FormField label={t('fuel.f.type')} required span={2} error={errs.entryType}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={type}
              onChange={(e) => setType(e.target.value as (typeof TYPES)[number])}
            >
              {TYPES.map((k) => (
                <option key={k} value={k}>
                  {typeLabel(t, k)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('fuel.f.vehicle')} required error={errs.vehicleId}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={vehicleId}
              onChange={(e) => setVehicleId(e.target.value)}
            >
              <option value="">{t('fuel.f.vehiclePh')}</option>
              {(vehicles.data?.data ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {vehPlate(t, v)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('fuel.f.driver')} error={errs.driverId ?? errs.cashAdvanceId}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={driverId}
              onChange={(e) => {
                setDriverId(e.target.value);
                setAdvId('');
              }}
            >
              <option value="">{t('fuel.f.none')}</option>
              {(drivers.data?.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('fuel.f.at')} required error={errs.filledAt}>
          {(p) => (
            <TextInput
              {...p}
              type="datetime-local"
              value={at}
              onChange={(e) => setAt(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('fuel.f.station')} error={errs.station}>
          {(p) => (
            <TextInput
              {...p}
              maxLength={200}
              value={station}
              placeholder={t('fuel.f.stationPh')}
              onChange={(e) => setStation(e.target.value)}
            />
          )}
        </FormField>
        {isFuel && (
          <>
            <FormField label={t('fuel.f.liters')} error={errs.liters}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={liters}
                  style={NUM}
                  onChange={(e) => setLiters(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('fuel.f.ppl')} error={errs.pricePerLiter}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  placeholder="0.00"
                  value={ppl}
                  style={NUM}
                  onChange={(e) => setPpl(e.target.value)}
                />
              )}
            </FormField>
          </>
        )}
        <FormField
          label={t('fuel.f.amount')}
          required
          error={errs.amount}
          {...(isFuel ? { hint: t('fuel.f.amountHint') } : {})}
        >
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              placeholder="0.00"
              value={amountShown}
              style={NUM}
              onChange={(e) => {
                setAmountTouched(true);
                setAmount(e.target.value);
              }}
            />
          )}
        </FormField>
        <FormField label={t('fuel.f.odo')} error={errs.odometerKm}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              placeholder="0"
              value={odo}
              style={NUM}
              onChange={(e) => setOdo(e.target.value)}
            />
          )}
        </FormField>
        {isFuel && (
          <FormField label={t('fuel.f.full')} span={2} error={errs.isFullTank}>
            {(p) => (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 36 }}>
                <input
                  id={p.id}
                  type="checkbox"
                  checked={full}
                  onChange={(e) => setFull(e.target.checked)}
                />
                <span>{t('fuel.f.fullHint')}</span>
              </label>
            )}
          </FormField>
        )}
        <FormField
          label={t('fuel.f.adv')}
          span={2}
          error={errs.cashAdvanceId}
          hint={t('fuel.f.advHint')}
        >
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={advId}
              disabled={!driverId}
              onChange={(e) => setAdvId(e.target.value)}
            >
              <option value="">{t('fuel.f.none')}</option>
              {(advances.data?.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.advanceNo}
                  {a.tripNo ? ` · ${a.tripNo}` : ''}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('fuel.f.rc')} span={2} error={upErr ?? errs.receiptDocumentId}>
          {(p) => (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 36 }}>
              <button
                id={p.id}
                type="button"
                className="tms-drawer__sec"
                disabled={busyUp}
                onClick={() => fileRef.current?.click()}
              >
                {busyUp ? t('fc.uploading') : doc ? t('fuel.f.rcChange') : t('fuel.f.rcPick')}
              </button>
              {doc && <span style={{ color: '#17733F', fontWeight: 500 }}>{doc.name}</span>}
              <input
                ref={fileRef}
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp,application/pdf"
                onChange={(e) => void pickFile(e.target.files?.[0])}
              />
            </div>
          )}
        </FormField>
        <FormField label={t('fuel.f.note')} span={2} error={errs.note}>
          {(p) => (
            <TextInput
              {...p}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </FormField>
      </FormSection>
    </FormDrawer>
  );
}
