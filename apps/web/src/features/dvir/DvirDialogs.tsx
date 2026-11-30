import { DVIR_OVERRIDE_REASON_MIN } from '@tms/domain';
import { FormDrawer, FormField, Icon } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, unwrap } from '../../api';
import { ProblemAlert } from '../../help/ProblemAlert';
import { type T, useI18n } from '../../i18n';
import { FilesField } from '../incidents/IncidentDialogs';
import { fieldErrors, problemText } from '../master/problems';
import { Dialog, Fld } from '../vehicles/VehicleDocsTab';
import { vehPlate } from '../vehicles/useVehicles';
import {
  useCreateDvir,
  useDvirTemplate,
  type DvirCreate,
  type DvirReport,
  type DvirRow,
} from './useDvir';

const ODO_RE = /^\d{1,7}(\.\d)?$/;
const NOTE_MIN = 3;
/** เกณฑ์เดียวกับ override อื่นของระบบ (RULE_REASON_MIN_LENGTH) */
const REASON_MIN = DVIR_OVERRIDE_REASON_MIN;

function Sec({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="tms-fsec">
      {title && <h3 className="tms-fsec__h">{title}</h3>}
      <div className="tms-fgrid tms-fgrid--create">{children}</div>
    </section>
  );
}

interface Form {
  vehicleId: string;
  driverId: string;
  odo: string;
  res: '' | 'PASS' | 'FAIL';
  fails: string[];
  defs: string;
  photos: { id: string; name: string }[];
}

function validate(f: Form, t: T): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.vehicleId) e.vehicleId = t('dvr.v.req');
  if (!f.driverId) e.driverId = t('dvr.v.req');
  if (!ODO_RE.test(f.odo.replace(/,/g, '').trim())) e.odometerKm = t('dvr.v.odo');
  if (!f.res) e.res = t('dvr.v.req');
  if (f.res === 'FAIL') {
    if (!f.fails.length) e.fails = t('dvr.v.fails');
    if (f.defs.trim().length < NOTE_MIN) e.defs = t('dvr.v.defs', { n: NOTE_MIN });
    if (f.photos.length < Math.max(1, f.fails.length))
      e.photos = t('dvr.v.photos', { n: Math.max(1, f.fails.length) });
  }
  return e;
}

/**
 * บันทึกผลตรวจแทนคนขับ (ต้นแบบ cfDvr): รถ · คนขับ · เลขไมล์เริ่ม · ผลตรวจ (ผ่าน/ไม่ผ่าน) → ไม่ผ่าน: ข้อบกพร่องที่พบ + รูป (≥ 1)
 * - ช่อง "ข้อวิกฤต (เบรก ยาง ไฟ)" ของต้นแบบ → เลือก "ข้อที่ไม่ผ่าน" จาก checklist ของรถ (ข้อวิกฤตกำหนดโดย checklist — docs/01 §3.9
 *   `is_critical`) · หมายเหตุ/รูปใช้กับทุกข้อที่เลือก (รูปกระจายข้อละ ≥ 1) [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 * - รายการรถ: รถที่ยังไม่ตรวจวันนี้ขึ้นก่อน (ต้นแบบ) · เลือกรถแล้วเติมคนขับประจำรถ + เลขไมล์ปัจจุบัน
 */
export function CreateDvirDrawer({
  open,
  rows,
  vehicleId,
  onClose,
  onSaved,
}: {
  open: boolean;
  rows: DvirRow[];
  vehicleId?: string | null;
  onClose: () => void;
  onSaved: (r: DvirReport) => void;
}) {
  const { t } = useI18n();
  const create = useCreateDvir();
  const empty: Form = {
    vehicleId: vehicleId ?? rows.find((r) => !r.report)?.vehicle.id ?? '',
    driverId: '',
    odo: '',
    res: '',
    fails: [],
    defs: '',
    photos: [],
  };
  const [f, setF] = useState<Form>(empty);
  const [tried, setTried] = useState(false);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  // clientEventId คงที่ต่อการเปิดฟอร์ม (ส่งซ้ำ/กดซ้ำ = ใบเดิม) · เตือนเลขไมล์ผิดลำดับแล้วกดยืนยัน
  const [clientEventId, setClientEventId] = useState(() => crypto.randomUUID());
  const [warned, setWarned] = useState('');
  const submitting = useRef(false);
  const [shown, setShown] = useState(false);
  if (open !== shown) {
    setShown(open);
    if (open) {
      setF(empty);
      setTried(false);
      setClientEventId(crypto.randomUUID());
      setWarned('');
    }
  }
  useEffect(() => {
    if (open) {
      setIdemKey(crypto.randomUUID());
      submitting.current = false;
      create.reset();
    }
  }, [open]);
  const drivers = useQuery({
    queryKey: ['drivers', 'dvr-options'],
    enabled: open,
    queryFn: () =>
      unwrap(
        api.GET('/v1/drivers', {
          params: { query: { status: 'active,on_leave', limit: 200 } as never },
        }),
      ),
  });
  const veh = useQuery({
    queryKey: ['vehicles', 'one', f.vehicleId],
    enabled: open && !!f.vehicleId,
    queryFn: () => unwrap(api.GET('/v1/vehicles/{id}', { params: { path: { id: f.vehicleId } } })),
  });
  const tpl = useDvirTemplate(open ? f.vehicleId : '');
  // เลือกรถแล้วเติมคนขับ (คนขับของแถว = ผู้ตรวจ/คนขับประจำรถ) + เลขไมล์ปัจจุบัน (แก้ได้)
  const filled = useRef('');
  useEffect(() => {
    if (!f.vehicleId || filled.current === f.vehicleId || !veh.data) return;
    filled.current = f.vehicleId;
    const row = rows.find((r) => r.vehicle.id === f.vehicleId);
    setF((x) => ({
      ...x,
      driverId: row?.driver?.id ?? x.driverId,
      odo: veh.data.odometerKm !== null ? String(veh.data.odometerKm) : x.odo,
      fails: [],
    }));
  }, [f.vehicleId, veh.data]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const local = validate(f, t);
  const server = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...server };
  const topErr = create.error && !Object.keys(server).length ? problemText(create.error, t) : null;
  const items = tpl.data?.items ?? [];
  const cur = veh.data?.odometerKm ?? null;
  const odoNum = Number(f.odo.replace(/,/g, '').trim());
  const odoLow = cur !== null && ODO_RE.test(f.odo.replace(/,/g, '').trim()) && odoNum < cur;

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || submitting.current || !items.length) return;
    // เลขไมล์ต่ำกว่าค่าปัจจุบันของรถ → เตือนก่อน (บันทึกได้ — ใบติดธง ไม่ลงประวัติเลขไมล์ · docs/01 §3.9)
    if (odoLow && warned !== f.odo) {
      setWarned(f.odo);
      return;
    }
    submitting.current = true;
    const fails = f.res === 'FAIL' ? f.fails : [];
    // รูปกระจายข้อละอย่างน้อย 1 (รูปหนึ่งผูกได้ข้อเดียว)
    const photosOf = (code: string) => {
      const i = fails.indexOf(code);
      return f.photos.filter((_, n) => n % fails.length === i).map((p) => p.id);
    };
    const body: DvirCreate = {
      clientEventId,
      vehicleId: f.vehicleId,
      driverId: f.driverId,
      inspectionType: 'PRE_TRIP',
      odometerKm: Number(f.odo.replace(/,/g, '').trim()),
      items: items.map((x) =>
        fails.includes(x.code)
          ? {
              itemCode: x.code,
              status: 'FAIL' as const,
              note: f.defs.trim(),
              photoDocumentIds: photosOf(x.code),
            }
          : { itemCode: x.code, status: 'PASS' as const },
      ),
    };
    create.mutate(
      { idempotencyKey: idemKey, body },
      {
        onSuccess: (x) => onSaved(x),
        // หมุน Idempotency-Key เฉพาะ 4xx (คำขอถูกปฏิเสธ — แก้แล้วส่งใหม่) · 5xx/เครือข่าย = ส่งซ้ำด้วย key เดิม
        onError: (e) => {
          if (e instanceof ApiError && e.problem.status >= 400 && e.problem.status < 500)
            setIdemKey(crypto.randomUUID());
        },
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };
  const n = Object.keys(local).length;
  const plates = [...rows].sort((a, b) => Number(!!a.report) - Number(!!b.report));
  const critPicked = items.some((x) => x.critical && f.fails.includes(x.code));

  return (
    <FormDrawer
      open={open}
      title={t('dvr.f.title')}
      subtitle={t('dvr.f.sub')}
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && n ? { alert: t('form.incomplete', { n }) } : {})}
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
            {t('dvr.f.save')}
          </button>
        </>
      }
    >
      <ProblemAlert err={create.error} text={topErr} />
      <Sec>
        <FormField label={t('dvr.f.car')} required error={errs.vehicleId}>
          {(p) => (
            <select
              {...p}
              name="vehicleId"
              className="tms-select"
              value={f.vehicleId}
              onChange={(e) => set('vehicleId', e.target.value)}
            >
              <option value="">{t('acc.f.pick')}</option>
              {plates.map((r) => (
                <option key={r.vehicle.id} value={r.vehicle.id}>
                  {vehPlate(t, r.vehicle)}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('dvr.f.drv')} required error={errs.driverId}>
          {(p) => (
            <select
              {...p}
              name="driverId"
              className="tms-select"
              value={f.driverId}
              onChange={(e) => set('driverId', e.target.value)}
            >
              <option value="">{t('acc.f.pick')}</option>
              {(drivers.data?.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField
          label={t('dvr.f.odo')}
          required
          error={errs.odometerKm}
          {...(odoLow
            ? { hint: t('dvr.w.odoLow', { n: (cur ?? 0).toLocaleString('th-TH') }) }
            : {})}
        >
          {(p) => (
            <input
              {...p}
              name="odometerKm"
              className="tms-input tms-num"
              inputMode="decimal"
              placeholder="0"
              style={{ textAlign: 'right' }}
              value={f.odo}
              onChange={(e) => set('odo', e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('dvr.f.res')} required error={errs.res}>
          {(p) => (
            <select
              {...p}
              name="res"
              className="tms-select"
              value={f.res}
              onChange={(e) => set('res', e.target.value as Form['res'])}
            >
              <option value="">{t('acc.f.pick')}</option>
              <option value="PASS">{t('dvr.res.PASS')}</option>
              <option value="FAIL">{t('dvr.res.FAIL')}</option>
            </select>
          )}
        </FormField>
        {f.res === 'FAIL' && (
          <>
            <FormField
              label={t('dvr.f.fails')}
              required
              span={2}
              error={errs.fails ?? errs.items}
              {...(critPicked ? { hint: t('dvr.f.critHint') } : {})}
            >
              {(p) => (
                <div
                  id={p.id}
                  role="group"
                  aria-invalid={p['aria-invalid']}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2,minmax(0,1fr))',
                    gap: 6,
                  }}
                >
                  {items.map((x) => (
                    <label
                      key={x.code}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 32 }}
                    >
                      <input
                        type="checkbox"
                        name={`fail-${x.code}`}
                        checked={f.fails.includes(x.code)}
                        onChange={(e) =>
                          set(
                            'fails',
                            e.target.checked
                              ? [...f.fails, x.code]
                              : f.fails.filter((c) => c !== x.code),
                          )
                        }
                      />
                      <span>{x.label}</span>
                      {x.critical && (
                        <span style={{ fontSize: 12, fontWeight: 500, color: '#B3322A' }}>
                          {t('dvr.crit')}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              )}
            </FormField>
            <FormField label={t('dvr.f.defs')} required span={2} error={errs.defs}>
              {(p) => (
                <textarea
                  {...p}
                  name="defs"
                  className="tms-textarea"
                  rows={3}
                  maxLength={500}
                  placeholder={t('dvr.f.defsPh')}
                  value={f.defs}
                  onChange={(e) => set('defs', e.target.value)}
                />
              )}
            </FormField>
            <FilesField
              label={t('dvr.f.ph')}
              required
              photo
              min={Math.max(1, f.fails.length)}
              error={errs.photos}
              value={f.photos}
              onChange={(v) => set('photos', v)}
              testId="dvr-photos"
            />
          </>
        )}
      </Sec>
    </FormDrawer>
  );
}

/**
 * อนุญาตออกรถทั้งที่ผลตรวจไม่ผ่าน (docs/04 E2 M7 "ไม่บล็อก เริ่มงาน (override + เหตุผล)" · DR-04)
 * ประกอบจากต้นแบบ vBp (ยกเว้นกฎ: เหตุผล + "บันทึกลง log") [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 */
export function OverrideDialog({
  r,
  busy,
  error,
  onClose,
  onOk,
}: {
  r: DvirReport;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (reason: string) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const n = reason.trim().length;
  const ok = n >= REASON_MIN && !busy;
  const err = error ? problemText(error, t) : null;
  const crit = r.items.filter((i) => i.status === 'FAIL' && i.isCritical).map((i) => i.label);
  return (
    <Dialog
      title={
        <>
          {t('dvr.ov.title')}{' '}
          <span className="tms-num" style={{ color: '#2257C4' }}>
            {vehPlate(t, r.vehicle)}
          </span>
        </>
      }
      sub={t('dvr.ov.sub', { d: crit.join(', ') })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="tms-dialog__cancel" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="tms-drawer__pri"
            style={{ height: 36, padding: '0 18px', opacity: ok ? 1 : 0.5 }}
            disabled={!ok}
            aria-busy={busy}
            onClick={() => onOk(reason.trim())}
          >
            <Icon n="shield-check" s={16} />
            {t('dvr.ov.ok')}
          </button>
        </>
      }
    >
      <Fld label={t('wo.reason')} req>
        {(id) => (
          <textarea
            id={id}
            className="tms-textarea"
            rows={3}
            value={reason}
            placeholder={t('dvr.ov.ph')}
            onChange={(e) => setReason(e.target.value)}
            autoFocus
          />
        )}
      </Fld>
      <span style={{ fontSize: 13, color: n >= REASON_MIN ? '#17733F' : '#3B424C' }}>
        {n >= REASON_MIN ? t('dvr.ov.hint') : t('dvr.ov.need', { n, m: REASON_MIN })}
      </span>
      {err && <span className="tms-field-error">{err}</span>}
    </Dialog>
  );
}
