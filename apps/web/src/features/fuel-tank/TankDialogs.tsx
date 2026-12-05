import { FormDrawer, FormField, FormSection, TextInput } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, unwrap } from '../../api';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { fieldErrors, problemText } from '../master/problems';
import { vehPlate } from '../vehicles/useVehicles';
import {
  litersNum,
  signedLiters,
  useCreateTank,
  useTankRecord,
  useUpdateTank,
  type FuelTank,
  type TankMove,
} from './useTank';

export type TankFormKind = 'in' | 'out' | 'meas';

const NUM = { fontVariantNumeric: 'tabular-nums', textAlign: 'right' } as const;
const LIT_RE = /^\d{1,8}(\.\d{1,2})?$/;
const PRICE_RE = /^\d{1,4}(\.\d{1,4})?$/;
const ODO_RE = /^\d{1,8}(\.\d)?$/;
const clean = (v: string) => v.replace(/,/g, '').trim();
/** ลิตร "1,234.5" → ลิตร × 100 (bigint) · ผิดรูป = null (ไม่ใช้ float) */
function cl(v: string): bigint | null {
  const s = clean(v);
  if (!LIT_RE.test(s)) return null;
  const [i = '0', f = ''] = s.split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}
const toL = (n: bigint) => {
  const neg = n < 0n;
  const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};

/**
 * ฟอร์ม cfTank ของต้นแบบ (cfOpen = FormDrawer): หัว = ชื่อฟอร์ม · ใต้หัว "คงเหลือตามระบบ N ลิตร" · ปุ่ม "บันทึก"
 * - in "รับน้ำมันเข้าถัง": ผู้ขาย · ลิตร | ฿ / ลิตร · เลขใบกำกับ (ทุกช่องบังคับ) — เกินความจุ = เตือนที่ช่องลิตร
 * - out "จ่ายน้ำมัน": รถ (รถบริษัท — เลือกแล้วเติมเลขไมล์ปัจจุบัน) | ลิตร · เลขไมล์ — เกินคงเหลือ = เตือนที่ช่องลิตร
 * - meas "บันทึกวัดยอดถัง": ปริมาณที่วัดได้ (ลิตร) + คำแนะนำ "ยอดตามระบบ N ลิตร" · หมายเหตุ
 * ต่างจากต้นแบบ [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03]: "ผู้ขาย" เป็นช่องพิมพ์ (ยังไม่มีทะเบียนผู้ขายประเภทปั๊ม —
 * แบบอู่ในใบสั่งซ่อม) · เกินความจุใช้เกณฑ์ spec "ความจุ + 2 %" · จ่ายออกบันทึกน้ำมันของรถให้อัตโนมัติ (ราคา = ต้นทุนเฉลี่ยถัง)
 */
export function TankFormDrawer({
  kind,
  tank,
  onClose,
  onDone,
}: {
  kind: TankFormKind;
  tank: FuelTank;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const { t } = useI18n();
  const rec = useTankRecord();
  const [vendor, setVendor] = useState('');
  const [liters, setLiters] = useState('');
  const [ppl, setPpl] = useState('');
  const [doc, setDoc] = useState('');
  const [vehicleId, setVehicleId] = useState('');
  const [odo, setOdo] = useState('');
  const [dip, setDip] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const idem = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- คีย์ใหม่ต่อชุดข้อมูล
    [kind, vendor, liters, ppl, doc, vehicleId, odo, dip, note],
  );
  const vehicles = useQuery({
    queryKey: ['fuel-tanks', 'vehicles'],
    enabled: kind === 'out',
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicles', {
          params: {
            query: { limit: 200, ownership: 'OWN', status: 'ready,maintenance,parked' } as never,
          },
        }),
      ),
  });
  // ต้นแบบ cfTank('in'): ผู้ขาย = รายการผู้ขายประเภทปั๊ม (ค่าเริ่ม = รายแรก)
  const vendors = useQuery({
    queryKey: ['vendors', 'fuel-stations'],
    enabled: kind === 'in',
    queryFn: () =>
      unwrap(
        api.GET('/v1/vendors', {
          params: { query: { kind: 'FUEL_STATION', status: 'active', limit: 200 } as never },
        }),
      ),
  });
  const vendorOpts = vendors.data?.data ?? [];
  const vendorSel = vendor || vendorOpts[0]?.id || '';
  const bal = cl(tank.bookLiters) ?? 0n;
  const cap = cl(tank.capacityL) ?? 0n;
  const balText = litersNum(tank.bookLiters);
  const L = cl(liters);
  const local: Record<string, string> = {};
  const req = t('field.required');
  if (kind === 'in') {
    if (!vendorSel) local.vendorId = req;
    if (!liters.trim()) local.liters = req;
    else if (!L || L <= 0n) local.liters = t('tank.err.num');
    else if (L > (cap * 102n) / 100n - bal)
      local.liters = t('tank.err.cap', { c: litersNum(tank.capacityL), b: balText });
    if (!ppl.trim()) local.pricePerLiter = req;
    else if (!PRICE_RE.test(clean(ppl)) || /^0*(\.0*)?$/.test(clean(ppl)))
      local.pricePerLiter = t('tank.err.num');
    if (!doc.trim()) local.docNo = req;
  } else if (kind === 'out') {
    if (!vehicleId) local.vehicleId = req;
    if (!liters.trim()) local.liters = req;
    else if (!L || L <= 0n) local.liters = t('tank.err.num');
    else if (L > bal) local.liters = t('tank.err.low', { b: balText });
    if (!odo.trim()) local.odometerKm = req;
    else if (!ODO_RE.test(clean(odo))) local.odometerKm = t('tank.err.num');
  } else {
    if (!dip.trim()) local.measuredLiters = req;
    else if (cl(dip) === null) local.measuredLiters = t('tank.err.num');
  }
  const api422 = fieldErrors(rec.error, t);
  const errs = { ...(tried ? local : {}), ...api422 };
  const topErr = rec.error && !Object.keys(api422).length ? problemText(rec.error, t) : null;
  const title = t(kind === 'in' ? 'tank.f.in' : kind === 'out' ? 'tank.f.out' : 'tank.f.meas');

  const done = (m: TankMove) => {
    if (kind === 'meas')
      return onDone(
        t(m.flagged ? 'tank.done.measBad' : 'tank.done.meas', {
          no: m.movementNo,
          d: signedLiters(m.varianceLiters),
        }),
      );
    if (kind === 'in')
      return onDone(t('tank.done.in', { l: litersNum(m.liters), no: m.movementNo }));
    onDone(
      t('tank.done.out', {
        p: m.vehicle ? vehPlate(t, m.vehicle) : '—',
        l: litersNum(m.liters),
        no: m.movementNo,
      }),
    );
  };

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || rec.isPending) return;
    const common = { tankId: tank.id, idempotencyKey: idem };
    const opts = { onSuccess: done };
    if (kind === 'in')
      rec.mutate(
        {
          ...common,
          kind,
          body: {
            vendorId: vendorSel,
            liters: toL(L!),
            pricePerLiter: clean(ppl),
            docNo: doc.trim(),
          },
        },
        opts,
      );
    else if (kind === 'out')
      rec.mutate(
        {
          ...common,
          kind,
          body: {
            vehicleId,
            liters: toL(L!),
            odometerKm: Number(clean(odo)),
            // ต้นแบบไม่มีช่อง "เต็มถัง" → ไม่ถือว่าเต็มถัง (ไม่คิด กม./ลิตร จากการจ่ายจากถัง) [DECISION spec/12 §3 แถว P2-FLEET-T03]
            isFullTank: false,
          },
        },
        opts,
      );
    else
      rec.mutate(
        {
          ...common,
          kind,
          body: { measuredLiters: toL(cl(dip)!), ...(note.trim() ? { note: note.trim() } : {}) },
        },
        opts,
      );
  };

  return (
    <FormDrawer
      open
      title={title}
      subtitle={t('tank.f.sub', { b: balText })}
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
            disabled={rec.isPending}
          >
            {t('tank.f.save')}
          </button>
        </>
      }
    >
      {topErr && <div className="tms-alert">{topErr}</div>}
      <FormSection title="">
        {kind === 'in' && (
          <>
            <FormField
              label={t('tank.f.vendor')}
              required
              span={2}
              error={errs.vendorId}
              {...(vendors.isSuccess && !vendorOpts.length ? { hint: t('tank.f.noVendor') } : {})}
            >
              {(p) => (
                <select
                  {...p}
                  className="tms-select"
                  value={vendorSel}
                  onChange={(e) => setVendor(e.target.value)}
                >
                  {vendorOpts.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField label={t('tank.f.L')} required error={errs.liters}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  style={NUM}
                  placeholder="0"
                  value={liters}
                  onChange={(e) => setLiters(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('tank.f.ppl')} required error={errs.pricePerLiter}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  style={NUM}
                  placeholder="0"
                  value={ppl}
                  onChange={(e) => setPpl(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('tank.f.doc')} required span={2} error={errs.docNo}>
              {(p) => (
                <TextInput
                  {...p}
                  value={doc}
                  maxLength={100}
                  onChange={(e) => setDoc(e.target.value)}
                />
              )}
            </FormField>
          </>
        )}
        {kind === 'out' && (
          <>
            <FormField label={t('tank.f.veh')} required error={errs.vehicleId}>
              {(p) => (
                <select
                  {...p}
                  className="tms-select"
                  value={vehicleId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setVehicleId(id);
                    // ต้นแบบ on: เลือกรถแล้วเติมเลขไมล์ปัจจุบัน
                    const v = (vehicles.data?.data ?? []).find((x) => x.id === id);
                    if (v?.odometerKm != null) setOdo(v.odometerKm.toLocaleString('en-US'));
                  }}
                >
                  <option value="">{t('acc.f.pick')}</option>
                  {(vehicles.data?.data ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {vehPlate(t, v)}
                    </option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField label={t('tank.f.L')} required error={errs.liters}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  style={NUM}
                  placeholder="0"
                  value={liters}
                  onChange={(e) => setLiters(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('tank.f.odo')} required span={2} error={errs.odometerKm}>
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  style={NUM}
                  placeholder="0"
                  value={odo}
                  onChange={(e) => setOdo(e.target.value)}
                />
              )}
            </FormField>
          </>
        )}
        {kind === 'meas' && (
          <>
            <FormField
              label={t('tank.f.dip')}
              required
              span={2}
              error={errs.measuredLiters}
              hint={t('tank.f.dipHint', { b: balText })}
            >
              {(p) => (
                <TextInput
                  {...p}
                  inputMode="decimal"
                  style={NUM}
                  placeholder="0"
                  value={dip}
                  onChange={(e) => setDip(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={t('tank.f.note')} span={2} error={errs.note}>
              {(p) => (
                <TextInput
                  {...p}
                  value={note}
                  maxLength={500}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
            </FormField>
          </>
        )}
      </FormSection>
    </FormDrawer>
  );
}

const FUEL_TYPES = ['DIESEL', 'GASOLINE', 'NGV', 'LPG'] as const;

/**
 * "ตั้งค่าถังน้ำมัน" — ต้นแบบไม่มี (ข้อมูลตัวอย่างมีถังเดียวความจุ 20,000 ลิตร) → ประกอบจาก cfOpen
 * [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03]: ชื่อถัง · ความจุ (ค่าเริ่ม 20,000) · ชนิดน้ำมัน (ค่าเริ่ม ดีเซล) ·
 * ยอดยกมา + ต้นทุน/ลิตร (ไม่บังคับ — ต้นแบบคิดคงเหลือจากยอดตั้งต้น) · ค่าเผื่อส่วนต่างใช้ค่าเริ่มของ spec (20 ลิตร / 0.5 %)
 */
export function SetupTankDrawer({
  defaultName,
  onClose,
  onDone,
}: {
  /** เพิ่มถังที่ 2+ — ชื่อเริ่มไม่ซ้ำถังเดิม */
  defaultName?: string;
  onClose: () => void;
  onDone: (name: string, id: string) => void;
}) {
  const { t } = useI18n();
  const create = useCreateTank();
  const [name, setName] = useState(defaultName ?? t('tank.defName'));
  const [cap, setCap] = useState('20,000');
  const [fuel, setFuel] = useState<string>('DIESEL');
  const [open, setOpen] = useState('');
  const [openP, setOpenP] = useState('');
  const [tried, setTried] = useState(false);
  const idem = useMemo(
    () => crypto.randomUUID(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- คีย์ใหม่ต่อชุดข้อมูล
    [name, cap, fuel, open, openP],
  );
  const local: Record<string, string> = {};
  if (!name.trim()) local.name = t('field.required');
  const c = cl(cap);
  if (!cap.trim()) local.capacityL = t('field.required');
  else if (!c || c <= 0n) local.capacityL = t('tank.err.num');
  if (open.trim() && cl(open) === null) local.openingLiters = t('tank.err.num');
  if (open.trim() && !openP.trim()) local.openingPricePerLiter = t('field.required');
  if (openP.trim() && !PRICE_RE.test(clean(openP))) local.openingPricePerLiter = t('tank.err.num');
  const api422 = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...api422 };
  const topErr = create.error && !Object.keys(api422).length ? problemText(create.error, t) : null;
  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || create.isPending) return;
    const o = open.trim() ? cl(open) : null;
    create.mutate(
      {
        idempotencyKey: idem,
        body: {
          name: name.trim(),
          capacityL: toL(c!),
          fuelType: fuel as (typeof FUEL_TYPES)[number],
          ...(o ? { openingLiters: toL(o), openingPricePerLiter: clean(openP) } : {}),
        },
      },
      { onSuccess: (x) => onDone(x.name, x.id) },
    );
  };
  return (
    <FormDrawer
      open
      title={t('tank.setup')}
      subtitle={t('tank.setupSub')}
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
            {t('tank.f.save')}
          </button>
        </>
      }
    >
      {topErr && <div className="tms-alert">{topErr}</div>}
      <FormSection title="">
        <FormField label={t('tank.f.name')} required span={2} error={errs.name}>
          {(p) => (
            <TextInput
              {...p}
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('tank.f.cap')} required error={errs.capacityL}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={cap}
              onChange={(e) => setCap(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('tank.f.fuel')} required error={errs.fuelType}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={fuel}
              onChange={(e) => setFuel(e.target.value)}
            >
              {FUEL_TYPES.map((k) => (
                <option key={k} value={k}>
                  {t(`tank.fuel.${k}` as MessageKey)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('tank.f.open')} error={errs.openingLiters}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={open}
              onChange={(e) => setOpen(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('tank.f.openP')} error={errs.openingPricePerLiter}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={openP}
              onChange={(e) => setOpenP(e.target.value)}
            />
          )}
        </FormField>
      </FormSection>
    </FormDrawer>
  );
}

const PCT_RE = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;
/** "20.00" → "20" · "0.50" → "0.5" (แสดงในช่อง) */
const trimDec = (v: string) => v.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

/**
 * ตั้งค่าถัง (แก้) — ต้นแบบมีถังเดียวและไม่มีหน้าตั้งค่า → ประกอบจาก FormDrawer เดียวกับ "ตั้งค่าถังน้ำมัน"
 * [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว "ถังน้ำมันบริษัท — หลายถัง/ตั้งค่า"]:
 * ชื่อ · ความจุ · ชนิดน้ำมัน · ค่าเผื่อส่วนต่าง ลิตร / % (spec/06 FLT-182 · FLT-Q "ค่าเผื่อถังน้ำมัน — หน้าถัง") — ยอดยกมาแก้ไม่ได้
 */
export function EditTankDrawer({
  tank,
  onClose,
  onDone,
}: {
  tank: FuelTank;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const { t } = useI18n();
  const upd = useUpdateTank();
  const [name, setName] = useState(tank.name);
  const [cap, setCap] = useState(litersNum(tank.capacityL));
  const [fuel, setFuel] = useState<string>(tank.fuelType ?? '');
  const [tolL, setTolL] = useState(trimDec(tank.toleranceL));
  const [tolP, setTolP] = useState(trimDec(tank.tolerancePct));
  const [tried, setTried] = useState(false);
  const local: Record<string, string> = {};
  if (!name.trim()) local.name = t('field.required');
  const c = cl(cap);
  if (!cap.trim()) local.capacityL = t('field.required');
  else if (!c || c <= 0n) local.capacityL = t('tank.err.num');
  const tl = cl(tolL);
  if (!tolL.trim()) local.toleranceL = t('field.required');
  else if (tl === null) local.toleranceL = t('tank.err.num');
  if (!tolP.trim()) local.tolerancePct = t('field.required');
  else if (!PCT_RE.test(clean(tolP))) local.tolerancePct = t('tank.err.pct');
  // ชนิดน้ำมันบังคับ (ช่องมีดอกจัน) — ถังเดิมที่ไม่มีชนิดต้องเลือกก่อนบันทึก
  if (!fuel) local.fuelType = t('field.required');
  const api422 = fieldErrors(upd.error, t);
  const errs = { ...(tried ? local : {}), ...api422 };
  const topErr = upd.error && !Object.keys(api422).length ? problemText(upd.error, t) : null;
  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || upd.isPending) return;
    // ส่งเฉพาะช่องที่เปลี่ยน
    const body: Record<string, string> = {};
    if (name.trim() !== tank.name) body.name = name.trim();
    if (toL(c!) !== tank.capacityL) body.capacityL = toL(c!);
    if (fuel !== (tank.fuelType ?? '')) body.fuelType = fuel;
    if (toL(tl!) !== tank.toleranceL) body.toleranceL = toL(tl!);
    const p = clean(tolP);
    if (cl(p) !== cl(tank.tolerancePct)) body.tolerancePct = p;
    if (!Object.keys(body).length) return onDone(tank.name);
    upd.mutate({ tank, body }, { onSuccess: (x) => onDone(x.name) });
  };
  return (
    <FormDrawer
      open
      title={t('tank.settings')}
      subtitle={t('tank.editSub')}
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
            disabled={upd.isPending}
          >
            {t('tank.f.save')}
          </button>
        </>
      }
    >
      {topErr && <div className="tms-alert">{topErr}</div>}
      <FormSection title="">
        <FormField label={t('tank.f.name')} required span={2} error={errs.name}>
          {(p) => (
            <TextInput
              {...p}
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('tank.f.cap')} required error={errs.capacityL}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={cap}
              onChange={(e) => setCap(e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('tank.f.fuel')} required error={errs.fuelType}>
          {(p) => (
            <select
              {...p}
              className="tms-select"
              value={fuel}
              onChange={(e) => setFuel(e.target.value)}
            >
              {!tank.fuelType && <option value="">—</option>}
              {FUEL_TYPES.map((k) => (
                <option key={k} value={k}>
                  {t(`tank.fuel.${k}` as MessageKey)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('tank.f.tolL')} required error={errs.toleranceL}>
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={tolL}
              onChange={(e) => setTolL(e.target.value)}
            />
          )}
        </FormField>
        <FormField
          label={t('tank.f.tolPct')}
          required
          error={errs.tolerancePct}
          hint={t('tank.f.tolHint')}
        >
          {(p) => (
            <TextInput
              {...p}
              inputMode="decimal"
              style={NUM}
              value={tolP}
              onChange={(e) => setTolP(e.target.value)}
            />
          )}
        </FormField>
      </FormSection>
    </FormDrawer>
  );
}
