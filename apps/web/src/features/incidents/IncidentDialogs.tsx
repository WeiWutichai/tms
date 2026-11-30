import { FormDrawer, FormField, Icon } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, unwrap } from '../../api';
import { ProblemAlert } from '../../help/ProblemAlert';
import { formatMoney, type T, useI18n } from '../../i18n';
import { fieldErrors, problemText } from '../master/problems';
import { DateBox } from '../orders/OrderFormDrawer';
import { DOC_FILE_MIME } from '../vehicles/useVehicleDocs';
import { vehPlate } from '../vehicles/useVehicles';
import { useAccDate } from './IncidentDrawer';
import {
  claimTypeKey,
  faultKey,
  sevKey,
  typeKey,
  uploadFile,
  useCreateIncident,
  useLinkableWorkOrders,
  type AccAction,
  type Incident,
  type IncidentClose,
  type IncidentFileClaim,
} from './useIncidents';

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
/** "1,234.50" → "1234.50" */
const moneyIn = (s: string) => s.replace(/,/g, '').trim();
/** ตรวจยอดเงิน: รูปแบบ (ทศนิยม ≤ 2) ก่อน แล้วจึง > 0 */
const moneyErr = (s: string, t: T): string | null =>
  !MONEY_RE.test(moneyIn(s))
    ? t(s.trim() ? 'acc.v.money' : 'acc.v.num')
    : Number(moneyIn(s)) > 0
      ? null
      : t('acc.v.num');
const TYPES = ['COLLISION', 'THEFT', 'CARGO_DAMAGE', 'BREAKDOWN', 'OTHER'] as const;
const SEVS = ['MINOR', 'MODERATE', 'SEVERE', 'INJURY'] as const;
const FAULTS = ['US', 'THIRD_PARTY', 'SHARED', 'UNKNOWN'] as const;
const CLAIM_TYPES = ['OWN_POLICY', 'THIRD_PARTY', 'CARGO'] as const;
/** วันนี้ (YYYY-MM-DD ตามเวลาเครื่อง) */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** ปุ่มปิด/ยกเลิก + ปุ่มของฟอร์ม (ต้นแบบ cf btns: ปุ่มสุดท้าย = หลัก) */
function Foot({
  onClose,
  busy,
  btns,
}: {
  onClose: () => void;
  busy: boolean;
  btns: { label: string; onClick?: () => void; submit?: boolean }[];
}) {
  const { t } = useI18n();
  return (
    <>
      <button type="button" className="tms-fdrawer__cancel" onClick={onClose}>
        {t('common.cancel')}
      </button>
      {btns.map((b, n) => (
        <button
          key={b.label}
          type={b.submit ? 'submit' : 'button'}
          className={n === btns.length - 1 ? 'tms-drawer__pri' : 'tms-drawer__sec'}
          style={{ height: 40, padding: '0 18px' }}
          disabled={busy}
          onClick={b.onClick}
        >
          {b.label}
        </button>
      ))}
    </>
  );
}

const pill = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 40,
  padding: '0 12px',
  border: '1px solid #9DB6E3',
  borderRadius: 999,
  background: '#FFFFFF',
  color: '#2257C4',
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
} as const;

/**
 * ช่องแนบรูป/ไฟล์ (ต้นแบบ cf type `photo`): ช่องสี่เหลี่ยมต่อไฟล์ (กด = ลบ) + ปุ่ม "ถ่าย / แนบรูป" | "แนบไฟล์" + "N ไฟล์ · ต้องมีอย่างน้อย M"
 * อัปโหลดจริงผ่าน `POST /v1/documents` ทีละไฟล์
 */
export function FilesField({
  label,
  required,
  photo,
  min,
  hint,
  error,
  value,
  onChange,
  testId,
}: {
  label: string;
  required?: boolean;
  photo?: boolean;
  min?: number;
  hint?: string;
  error?: string | undefined;
  value: { id: string; name: string }[];
  onChange: (v: { id: string; name: string }[]) => void;
  testId: string;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const pick = async (fs: FileList | null) => {
    if (!fs?.length) return;
    setFail(null);
    setBusy(true);
    const out = [...value];
    try {
      for (const f of Array.from(fs)) out.push({ id: await uploadFile(f, !!photo), name: f.name });
    } catch {
      setFail(t('acc.f.badFile'));
    } finally {
      onChange(out);
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <FormField label={label} required={!!required} span={2} error={fail ?? error} hint={hint}>
      {(p) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={ref}
            id={p.id}
            type="file"
            multiple
            hidden
            data-testid={testId}
            accept={(photo
              ? DOC_FILE_MIME.filter((m) => m !== 'application/pdf')
              : DOC_FILE_MIME
            ).join(',')}
            onChange={(e) => void pick(e.target.files)}
          />
          {value.map((f, n) => (
            <button
              key={f.id}
              type="button"
              title={`${f.name} · ${t('acc.f.remove')}`}
              onClick={() => onChange(value.filter((x) => x.id !== f.id))}
              style={{
                width: 56,
                height: 56,
                border: '1px solid #E4E6E0',
                borderRadius: 8,
                background: '#F4F5F2',
                color: '#59606B',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 2,
                fontSize: 12,
              }}
            >
              <Icon n="image" s={16} />
              {n + 1}
            </button>
          ))}
          <button
            type="button"
            style={pill}
            disabled={busy}
            aria-invalid={p['aria-invalid']}
            onClick={() => ref.current?.click()}
          >
            <Icon n="camera" s={16} />
            {busy ? t('acc.f.uploading') : t(photo ? 'acc.f.addPhoto' : 'acc.f.addFile')}
          </button>
          <span style={{ fontSize: 12.5, color: '#59606B' }}>
            {min
              ? t('acc.f.nFilesMin', { n: value.length, m: min })
              : t('acc.f.nFiles', { n: value.length })}
          </span>
        </div>
      )}
    </FormField>
  );
}

function Sec({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="tms-fsec">
      {title && <h3 className="tms-fsec__h">{title}</h3>}
      <div className="tms-fgrid tms-fgrid--create">{children}</div>
    </section>
  );
}

// ---------- แจ้งอุบัติเหตุ (ต้นแบบ openAcc) ----------

interface Party {
  name: string;
  phone: string;
  plate: string;
  insurer: string;
}
interface CreateForm {
  date: string;
  time: string;
  loc: string;
  type: string;
  sev: string;
  desc: string;
  vehicleId: string;
  driverId: string;
  tripId: string;
  party: Party | null;
  police: string;
  station: string;
  photos: { id: string; name: string }[];
  policeDoc: { id: string; name: string }[];
  claimDocs: { id: string; name: string }[];
}

function validateCreate(f: CreateForm, t: T): Record<string, string> {
  const e: Record<string, string> = {};
  const req = (k: string, v: string, l: string) => {
    if (!v.trim()) e[k] = t('acc.v.req', { l });
  };
  req('date', f.date, t('acc.f.date'));
  req('time', f.time, t('acc.f.time'));
  req('locationText', f.loc, t('acc.f.loc'));
  req('incidentType', f.type, t('acc.f.type'));
  req('severity', f.sev, t('acc.f.sev'));
  if (!f.desc.trim()) req('description', f.desc, t('acc.f.desc'));
  else if (f.desc.trim().length < 10) e.description = t('acc.v.desc');
  req('vehicleId', f.vehicleId, t('acc.f.car'));
  req('driverId', f.driverId, t('acc.f.drv'));
  if (f.party && (!f.party.name.trim() || !f.party.phone.trim()))
    e.thirdParty = t('acc.v.party', { n: 1 });
  if (f.sev === 'INJURY') req('policeReportNo', f.police, t('acc.f.police'));
  if (f.police.trim()) {
    req('policeStation', f.station, t('acc.f.station'));
    if (!f.policeDoc.length) e.policeReportDocumentId = t('acc.v.min', { n: 1 });
  }
  if (f.photos.length < 2) e.photoDocumentIds = t('acc.v.min', { n: 2 });
  if (f.date && f.time && new Date(`${f.date}T${f.time}`).getTime() > Date.now() + 5 * 60_000)
    e.date = t('acc.v.future');
  return e;
}

/**
 * "แจ้งอุบัติเหตุ" — ต้นแบบ openAcc() (ก. เหตุการณ์ · ข. รถและคน · ค. คู่กรณี · ง. หลักฐาน · ปุ่ม บันทึกเคส / บันทึกและยื่นเคลม)
 * ต่างจากต้นแบบ [DECISION spec/12 §3]: ไม่มีแผนที่/ปุ่ม "ใช้ GPS ของรถ" (ยังไม่มีผู้ให้บริการแผนที่/GPS) · ประเภทตาม docs/01 enum ·
 * คนขับ/เที่ยวเลือกจากทะเบียน (docs FK) · คู่กรณี 1 ราย (docs `third_party`) · รูป ≥ 2 ตามต้นแบบ (API ≥ 1)
 */
export function CreateIncidentDrawer({
  open,
  vehicleId,
  workOrderId,
  onClose,
  onSaved,
}: {
  open: boolean;
  vehicleId?: string | null;
  workOrderId?: string | null;
  onClose: () => void;
  onSaved: (i: Incident, claim: boolean) => void;
}) {
  const { t } = useI18n();
  const create = useCreateIncident();
  const now = new Date();
  const empty: CreateForm = {
    date: today(),
    time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    loc: '',
    type: '',
    sev: '',
    desc: '',
    vehicleId: vehicleId ?? '',
    driverId: '',
    tripId: '',
    party: null,
    police: '',
    station: '',
    photos: [],
    policeDoc: [],
    claimDocs: [],
  };
  const [f, setF] = useState<CreateForm>(empty);
  const [tried, setTried] = useState(false);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);
  const claimAfter = useRef(false);
  const [shown, setShown] = useState(false);
  if (open !== shown) {
    setShown(open);
    if (open) {
      setF(empty);
      setTried(false);
    }
  }
  useEffect(() => {
    if (open) {
      setIdemKey(crypto.randomUUID());
      submitting.current = false;
      create.reset();
    }
  }, [open]);
  const vehicles = useQuery({
    queryKey: ['vehicles', 'acc-options'],
    enabled: open,
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicles', {
          params: { query: { status: 'ready,maintenance,parked', limit: 200 } as never },
        }),
      ),
  });
  const drivers = useQuery({
    queryKey: ['drivers', 'acc-options'],
    enabled: open,
    queryFn: () =>
      unwrap(
        api.GET('/v1/drivers', {
          params: { query: { status: 'active,on_leave', limit: 200 } as never },
        }),
      ),
  });
  // เที่ยวของรถคันนี้ในวันที่เกิดเหตุ (ต้นแบบ accFill: เที่ยวที่วิ่งอยู่ ณ เวลานั้น)
  const trips = useQuery({
    queryKey: ['trips', 'acc-options', f.vehicleId, f.date],
    enabled: open && !!f.vehicleId && !!f.date,
    queryFn: () =>
      unwrap(
        api.GET('/v1/trips', {
          params: {
            query: { vehicleId: f.vehicleId, dateFrom: f.date, dateTo: f.date, limit: 50 } as never,
          },
        }),
      ),
  });
  // เลือกรถ/วันแล้วเติมคนขับและเที่ยวให้ (แก้ได้) — คนขับของเที่ยว > คนขับประจำรถ
  const filled = useRef('');
  useEffect(() => {
    const key = `${f.vehicleId}|${f.date}`;
    if (!f.vehicleId || filled.current === key || trips.isFetching || !drivers.data) return;
    filled.current = key;
    const trip = trips.data?.data[0];
    const own = drivers.data.data.find((d) => d.defaultVehicle?.id === f.vehicleId);
    setF((x) => ({
      ...x,
      tripId: trip?.id ?? '',
      driverId: trip?.driver?.id ?? own?.id ?? x.driverId,
    }));
  }, [f.vehicleId, f.date, trips.data, trips.isFetching, drivers.data]);

  const set = <K extends keyof CreateForm>(k: K, v: CreateForm[K]) =>
    setF((x) => ({ ...x, [k]: v }));
  const local = validateCreate(f, t);
  const server = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...server };
  const topErr = create.error && !Object.keys(server).length ? problemText(create.error, t) : null;
  // แจ้งจากใบสั่งซ่อม (ต้นแบบ sub "ที่มา: ใบสั่งซ่อม · WO-…")
  const fromWo = useQuery({
    queryKey: ['work-orders', 'one', workOrderId],
    enabled: open && !!workOrderId,
    queryFn: () =>
      unwrap(api.GET('/v1/work-orders/{id}', { params: { path: { id: workOrderId! } } })),
  });

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || submitting.current) return;
    submitting.current = true;
    const p = f.party;
    create.mutate(
      {
        idempotencyKey: idemKey,
        body: {
          vehicleId: f.vehicleId,
          driverId: f.driverId || null,
          tripId: f.tripId || null,
          occurredAt: new Date(`${f.date}T${f.time}`).toISOString(),
          locationText: f.loc.trim(),
          incidentType: f.type as (typeof TYPES)[number],
          severity: f.sev as (typeof SEVS)[number],
          description: f.desc.trim(),
          photoDocumentIds: f.photos.map((x) => x.id),
          ...(f.police.trim()
            ? {
                policeReportNo: f.police.trim(),
                policeStation: f.station.trim(),
                policeReportDocumentId: f.policeDoc[0]?.id ?? null,
              }
            : {}),
          ...(p
            ? {
                thirdParty: {
                  name: p.name.trim(),
                  phone: p.phone.trim(),
                  ...(p.plate.trim() ? { plate: p.plate.trim() } : {}),
                  ...(p.insurer.trim() ? { insurer: p.insurer.trim() } : {}),
                },
              }
            : {}),
          ...(f.claimDocs.length ? { claimDocumentIds: f.claimDocs.map((x) => x.id) } : {}),
          ...(workOrderId ? { workOrderId } : {}),
        },
      },
      {
        onSuccess: (x) => onSaved(x, claimAfter.current),
        onError: () => setIdemKey(crypto.randomUUID()),
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };
  const sel = (
    name: string,
    value: string,
    onPick: (v: string) => void,
    opts: { value: string; label: string }[],
    p: { id: string; 'aria-invalid': boolean },
  ) => (
    <select
      {...p}
      name={name}
      className="tms-select"
      value={value}
      onChange={(e) => onPick(e.target.value)}
    >
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
  const pickOpt = { value: '', label: t('acc.f.pick') };
  const party = f.party;
  const setParty = (k: keyof Party, v: string) =>
    setF((x) => ({
      ...x,
      party: { ...(x.party ?? { name: '', phone: '', plate: '', insurer: '' }), [k]: v },
    }));
  const n = Object.keys(local).length;

  return (
    <FormDrawer
      open={open}
      title={t('acc.f.title')}
      subtitle={
        workOrderId
          ? t('acc.f.subFrom', { src: t('acc.src.WORK_ORDER'), ref: fromWo.data?.woNo ?? '…' })
          : t('acc.f.sub')
      }
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && n ? { alert: t('form.incomplete', { n }) } : {})}
      onSubmit={submit}
      footer={
        <Foot
          onClose={onClose}
          busy={create.isPending}
          btns={[
            { label: t('acc.f.save'), submit: true, onClick: () => (claimAfter.current = false) },
            {
              label: t('acc.f.saveClaim'),
              submit: true,
              onClick: () => (claimAfter.current = true),
            },
          ]}
        />
      }
    >
      <ProblemAlert err={create.error} text={topErr} />
      <Sec title={t('acc.f.secA')}>
        <FormField label={t('acc.f.date')} required error={errs.date ?? errs.occurredAt}>
          {(p) => (
            <DateBox
              id={p.id}
              name="date"
              value={f.date}
              max={today()}
              invalid={p['aria-invalid']}
              {...(p['aria-describedby'] ? { describedBy: p['aria-describedby'] } : {})}
              onChange={(v) => set('date', v)}
            />
          )}
        </FormField>
        <FormField label={t('acc.f.time')} required error={errs.time}>
          {(p) => (
            <input
              {...p}
              name="time"
              type="time"
              className="tms-input"
              value={f.time}
              onChange={(e) => set('time', e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.f.loc')} required span={2} error={errs.locationText}>
          {(p) => (
            <input
              {...p}
              name="locationText"
              className="tms-input"
              maxLength={300}
              placeholder={t('acc.f.locPh')}
              value={f.loc}
              onChange={(e) => set('loc', e.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.f.type')} required error={errs.incidentType}>
          {(p) =>
            sel(
              'incidentType',
              f.type,
              (v) => set('type', v),
              [pickOpt, ...TYPES.map((k) => ({ value: k, label: t(typeKey(k)) }))],
              p,
            )
          }
        </FormField>
        <FormField label={t('acc.f.sev')} required error={errs.severity}>
          {(p) =>
            sel(
              'severity',
              f.sev,
              (v) => set('sev', v),
              [pickOpt, ...SEVS.map((k) => ({ value: k, label: t(sevKey(k)) }))],
              p,
            )
          }
        </FormField>
        <FormField label={t('acc.f.desc')} required span={2} error={errs.description}>
          {(p) => (
            <textarea
              {...p}
              name="description"
              className="tms-textarea"
              rows={3}
              maxLength={2000}
              placeholder={t('acc.f.descPh')}
              value={f.desc}
              onChange={(e) => set('desc', e.target.value)}
            />
          )}
        </FormField>
      </Sec>
      <Sec title={t('acc.f.secB')}>
        <FormField
          label={t('acc.f.car')}
          required
          span={2}
          error={errs.vehicleId}
          hint={t('acc.f.carHint')}
        >
          {(p) =>
            sel(
              'vehicleId',
              f.vehicleId,
              (v) => set('vehicleId', v),
              [
                pickOpt,
                ...(vehicles.data?.data ?? []).map((v) => ({
                  value: v.id,
                  label:
                    v.ownership === 'SUBCONTRACT'
                      ? t('acc.f.subcon', { p: vehPlate(t, v) })
                      : vehPlate(t, v),
                })),
              ],
              p,
            )
          }
        </FormField>
        <FormField label={t('acc.f.drv')} required error={errs.driverId}>
          {(p) =>
            sel(
              'driverId',
              f.driverId,
              (v) => set('driverId', v),
              [pickOpt, ...(drivers.data?.data ?? []).map((d) => ({ value: d.id, label: d.name }))],
              p,
            )
          }
        </FormField>
        <FormField label={t('acc.f.trip')} error={errs.tripId}>
          {(p) =>
            sel(
              'tripId',
              f.tripId,
              (v) => set('tripId', v),
              [
                { value: '', label: t('acc.f.noTrip') },
                ...(trips.data?.data ?? []).map((x) => ({ value: x.id, label: x.tripNo ?? x.id })),
              ],
              p,
            )
          }
        </FormField>
      </Sec>
      <Sec title={t('acc.f.secC')}>
        {f.type !== 'CARGO_DAMAGE' && (
          <FormField label={t('acc.f.party')} span={2} error={errs.thirdParty}>
            {() => (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {party ? (
                  <div
                    style={{
                      background: '#F7F8F5',
                      border: '1px solid #E4E6E0',
                      borderRadius: 12,
                      padding: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>{t('acc.f.partyN', { n: 1 })}</span>
                      <button
                        type="button"
                        onClick={() => set('party', null)}
                        style={{
                          border: 0,
                          background: 'transparent',
                          color: '#B3322A',
                          fontWeight: 500,
                          cursor: 'pointer',
                        }}
                      >
                        {t('acc.f.remove')}
                      </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                      {(
                        [
                          ['name', 'acc.f.pName', 120],
                          ['phone', 'acc.f.pPhone', 30],
                          ['plate', 'acc.f.pPlate', 40],
                          ['insurer', 'acc.f.pIns', 120],
                        ] as const
                      ).map(([k, ph, max]) => (
                        <input
                          key={k}
                          name={`party.${k}`}
                          className="tms-input"
                          maxLength={max}
                          aria-label={t(ph)}
                          placeholder={t(ph)}
                          value={party[k]}
                          onChange={(e) => setParty(k, e.target.value)}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <>
                    <span style={{ color: '#59606B' }}>{t('acc.f.noParty')}</span>
                    <button
                      type="button"
                      style={{ ...pill, height: 32, alignSelf: 'flex-start' }}
                      onClick={() => set('party', { name: '', phone: '', plate: '', insurer: '' })}
                    >
                      <Icon n="user-plus" s={16} />
                      {t('acc.f.addParty')}
                    </button>
                  </>
                )}
              </div>
            )}
          </FormField>
        )}
        <FormField
          label={t('acc.f.police')}
          required={f.sev === 'INJURY'}
          error={errs.policeReportNo}
        >
          {(p) => (
            <input
              {...p}
              name="policeReportNo"
              className="tms-input"
              maxLength={60}
              placeholder={t('acc.f.policePh')}
              value={f.police}
              onChange={(e) => set('police', e.target.value)}
            />
          )}
        </FormField>
        <FormField
          label={t('acc.f.station')}
          required={!!f.police.trim()}
          error={errs.policeStation}
        >
          {(p) => (
            <input
              {...p}
              name="policeStation"
              className="tms-input"
              maxLength={120}
              value={f.station}
              onChange={(e) => set('station', e.target.value)}
            />
          )}
        </FormField>
      </Sec>
      <Sec title={t('acc.f.secD')}>
        <FilesField
          label={t('acc.f.photos')}
          required
          photo
          min={2}
          hint={t('acc.f.photosHint')}
          error={errs.photoDocumentIds}
          value={f.photos}
          onChange={(v) => set('photos', v)}
          testId="acc-photos"
        />
        <FilesField
          label={t('acc.f.policeDoc')}
          required={!!f.police.trim()}
          {...(f.police.trim() ? { min: 1 } : {})}
          error={errs.policeReportDocumentId}
          value={f.policeDoc}
          onChange={(v) => set('policeDoc', v.slice(-1))}
          testId="acc-police"
        />
        <FilesField
          label={t('acc.f.fieldClaim')}
          error={errs.claimDocumentIds}
          value={f.claimDocs}
          onChange={(v) => set('claimDocs', v)}
          testId="acc-fieldclaim"
        />
      </Sec>
    </FormDrawer>
  );
}

// ---------- ยื่นเคลม (ต้นแบบ openClaim) ----------

/**
 * ต้นแบบ openClaim(): ประเภทเคลม · บริษัทประกัน (ดึงจากเอกสารประกันภัยของรถ/คู่กรณี) · เลขกรมธรรม์ · เลขเคลม · วันยื่น · ยอดเรียกร้อง ·
 * ค่าเสียหายส่วนแรก · เอกสารแนบ (≥ 1 — เติมรูปแรกของเคสให้ตามต้นแบบ) · เคลมเดียวต่อเคส (docs/01 §3.8)
 */
export function FileClaimDrawer({
  i,
  busy,
  error,
  onClose,
  onOk,
}: {
  i: Incident;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (b: IncidentFileClaim, typeLabel: string) => void;
}) {
  const { t } = useI18n();
  const dt = useAccDate();
  // เอกสารประกันภัยฉบับปัจจุบันของรถ (vehicle_document INSURANCE — docs `insurance_document_id`)
  const docs = useQuery({
    queryKey: ['vehicle-documents', i.vehicle.id],
    queryFn: () =>
      unwrap(api.GET('/v1/vehicles/{id}/documents', { params: { path: { id: i.vehicle.id } } })),
    enabled: i.vehicle.ownership === 'OWN',
  });
  const ins = (docs.data?.data ?? []).find(
    (d) => d.docType === 'INSURANCE' && (d.status === 'active' || d.status === 'expiring'),
  );
  const [type, setType] = useState<(typeof CLAIM_TYPES)[number] | ''>('OWN_POLICY');
  const [insurer, setInsurer] = useState('');
  const [pol, setPol] = useState('');
  const [cno, setCno] = useState('');
  const [date, setDate] = useState(today());
  const [amt, setAmt] = useState('');
  const [ded, setDed] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>(
    i.photos[0] ? [{ id: i.photos[0].id, name: i.photos[0].filename ?? '1' }] : [],
  );
  const [tried, setTried] = useState(false);
  const fill = (k: typeof type) => {
    setType(k);
    if (k === 'OWN_POLICY') {
      setInsurer(ins?.issuer ?? '');
      setPol(ins?.docNo ?? '');
    } else if (k === 'THIRD_PARTY') {
      setInsurer(i.thirdParty?.insurer ?? '');
      setPol(i.thirdParty?.policyNo ?? '');
    }
  };
  const filledIns = useRef(false);
  useEffect(() => {
    if (!filledIns.current && ins) {
      filledIns.current = true;
      if (type === 'OWN_POLICY') {
        setInsurer((x) => x || ins.issuer || '');
        setPol((x) => x || ins.docNo || '');
      }
    }
  }, [ins]);
  const e: Record<string, string> = {};
  if (!type) e.claimType = t('acc.v.req', { l: t('acc.cf.type') });
  if (!insurer.trim()) e.insurer = t('acc.v.req', { l: t('acc.cf.ins') });
  if (type !== 'THIRD_PARTY' && !pol.trim()) e.policyNo = t('acc.v.req', { l: t('acc.cf.pol') });
  if (!date) e.filedOn = t('acc.v.req', { l: t('acc.cf.date') });
  const amtErr = moneyErr(amt, t);
  if (amtErr) e.claimAmount = amtErr;
  if (ded && !MONEY_RE.test(moneyIn(ded))) e.deductibleAmount = t('acc.v.money');
  else if (ded && !amtErr && Number(moneyIn(ded)) > Number(moneyIn(amt)))
    e.deductibleAmount = t('acc.v.dedOver');
  if (!files.length) e.documentIds = t('acc.v.min', { n: 1 });
  const server = fieldErrors(error, t);
  const errs = { ...(tried ? e : {}), ...server };
  const top = error && !Object.keys(server).length ? problemText(error, t) : null;
  const n = Object.keys(e).length;
  const submit = () => {
    setTried(true);
    if (n || !type) return;
    onOk(
      {
        claimType: type,
        insurer: insurer.trim(),
        policyNo: pol.trim() || null,
        ...(type === 'OWN_POLICY' && ins && pol.trim() === (ins.docNo ?? '')
          ? { insuranceDocumentId: ins.id }
          : {}),
        claimNo: cno.trim() || null,
        filedOn: date,
        claimAmount: moneyIn(amt),
        deductibleAmount: ded ? moneyIn(ded) : null,
        documentIds: files.map((f) => f.id),
      },
      t(claimTypeKey(type)),
    );
  };
  // "ดึงจาก…" เฉพาะเมื่อดึงได้จริง
  const hint =
    type === 'OWN_POLICY' && ins
      ? t('acc.cf.insOwn', { p: vehPlate(t, i.vehicle) })
      : type === 'THIRD_PARTY' && i.thirdParty?.insurer
        ? t('acc.cf.insParty')
        : undefined;
  return (
    <FormDrawer
      open
      title={t('acc.cf.title', { no: i.incidentNo })}
      subtitle={[vehPlate(t, i.vehicle), t(typeKey(i.incidentType)), dt(i.occurredAt)].join(' · ')}
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && n ? { alert: t('form.incomplete', { n }) } : {})}
      onSubmit={submit}
      footer={
        <Foot onClose={onClose} busy={busy} btns={[{ label: t('acc.cf.ok'), submit: true }]} />
      }
    >
      {top && <div className="tms-alert">{top}</div>}
      <Sec>
        <FormField label={t('acc.cf.type')} required span={2} error={errs.claimType}>
          {(p) => (
            <select
              {...p}
              name="claimType"
              className="tms-select"
              value={type}
              onChange={(x) => fill(x.target.value as typeof type)}
            >
              <option value="">{t('acc.f.pick')}</option>
              {CLAIM_TYPES.map((k) => (
                <option key={k} value={k}>
                  {t(claimTypeKey(k))}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField label={t('acc.cf.ins')} required span={2} error={errs.insurer} hint={hint}>
          {(p) => (
            <input
              {...p}
              name="insurer"
              className="tms-input"
              maxLength={120}
              value={insurer}
              onChange={(x) => setInsurer(x.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.cf.pol')} required={type !== 'THIRD_PARTY'} error={errs.policyNo}>
          {(p) => (
            <input
              {...p}
              name="policyNo"
              className="tms-input"
              maxLength={60}
              value={pol}
              onChange={(x) => setPol(x.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.cf.cno')} error={errs.claimNo}>
          {(p) => (
            <input
              {...p}
              name="claimNo"
              className="tms-input"
              maxLength={60}
              placeholder={t('acc.cf.cnoPh')}
              value={cno}
              onChange={(x) => setCno(x.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.cf.date')} required error={errs.filedOn}>
          {(p) => (
            <DateBox
              id={p.id}
              name="filedOn"
              value={date}
              max={today()}
              invalid={p['aria-invalid']}
              {...(p['aria-describedby'] ? { describedBy: p['aria-describedby'] } : {})}
              onChange={(v) => setDate(v)}
            />
          )}
        </FormField>
        <FormField label={t('acc.cf.amt')} required error={errs.claimAmount}>
          {(p) => (
            <input
              {...p}
              name="claimAmount"
              className="tms-input tms-num"
              inputMode="decimal"
              placeholder="0"
              style={{ textAlign: 'right' }}
              value={amt}
              onChange={(x) => setAmt(x.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.cf.ded')} error={errs.deductibleAmount}>
          {(p) => (
            <input
              {...p}
              name="deductibleAmount"
              className="tms-input tms-num"
              inputMode="decimal"
              placeholder="0"
              style={{ textAlign: 'right' }}
              value={ded}
              onChange={(x) => setDed(x.target.value)}
            />
          )}
        </FormField>
        <span />
        <FilesField
          label={t('acc.cf.docs')}
          required
          min={1}
          hint={t('acc.cf.docsHint')}
          error={errs.documentIds}
          value={files}
          onChange={setFiles}
          testId="acc-claim-docs"
        />
      </Sec>
    </FormDrawer>
  );
}

// ---------- ผลเคลม (ต้นแบบ claimAct) ----------

export type ClaimAct = 'appr' | 'got' | 'rej';

/** ต้นแบบ claimAct(): ประกันอนุมัติ (ยอด ≤ เรียกร้อง + เลขเคลม) · รับเงินแล้ว (วันที่ · ยอด · เลขอ้างอิง) · ประกันปฏิเสธ (เหตุผล ≥ 5) */
export function ClaimActDrawer({
  i,
  act,
  busy,
  error,
  onClose,
  onOk,
}: {
  i: Incident;
  act: ClaimAct;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (action: AccAction, body: object, done: string) => void;
}) {
  const { t } = useI18n();
  const c = i.claim;
  const ref = c.claimNo ?? i.incidentNo;
  const claimAmt = c.claimAmount ?? '0';
  const suggested = (
    Number(claimAmt) - Number(c.deductibleAmount ?? '0') > 0
      ? (Number(claimAmt) * 100 - Number(c.deductibleAmount ?? '0') * 100) / 100
      : 0
  ).toFixed(2);
  const [amt, setAmt] = useState(
    act === 'appr'
      ? formatMoney(suggested)
      : act === 'got'
        ? formatMoney(c.approvedAmount ?? '0')
        : '',
  );
  const [cno, setCno] = useState(c.claimNo ?? '');
  const [date, setDate] = useState(today());
  const [txn, setTxn] = useState('');
  const [why, setWhy] = useState('');
  const [tried, setTried] = useState(false);
  const e: Record<string, string> = {};
  if (act === 'appr') {
    const me = moneyErr(amt, t);
    if (me) e.approvedAmount = me;
    else if (Number(moneyIn(amt)) > Number(claimAmt))
      e.approvedAmount = t('acc.v.over', { n: formatMoney(claimAmt) });
    if (!cno.trim()) e.claimNo = t('acc.v.req', { l: t('acc.ca.cno') });
  } else if (act === 'got') {
    if (!date) e.paidOn = t('acc.v.req', { l: t('acc.ca.d') });
    const me = moneyErr(amt, t);
    if (me) e.paidAmount = me;
  } else if (why.trim().length < 5) e.reason = t('acc.v.why');
  const server = fieldErrors(error, t);
  const errs = { ...(tried ? e : {}), ...server };
  const top = error && !Object.keys(server).length ? problemText(error, t) : null;
  const n = Object.keys(e).length;
  // spec/06 FLT-K ข้อ 8: ยอดที่ได้รับเกินยอดอนุมัติ → เตือนแล้วให้ยืนยัน (ไม่บล็อก)
  const appr = c.approvedAmount ?? '0';
  const overAppr =
    act === 'got' && !e.paidAmount && Number(moneyIn(amt)) > Number(appr) ? appr : null;
  const [warned, setWarned] = useState<string | null>(null);
  const submit = () => {
    setTried(true);
    if (n) return;
    const a = moneyIn(amt);
    if (overAppr && warned !== a) {
      setWarned(a);
      return;
    }
    if (act === 'appr')
      onOk(
        'claim-approve',
        { approvedAmount: a, claimNo: cno.trim() },
        t('acc.done.appr', { no: cno.trim(), n: formatMoney(a) }),
      );
    else if (act === 'got')
      onOk(
        'claim-pay',
        { paidAmount: a, paidOn: date, ...(txn.trim() ? { ref: txn.trim() } : {}) },
        t('acc.done.pay', { no: ref, n: formatMoney(a) }),
      );
    else onOk('claim-reject', { reason: why.trim() }, t('acc.done.rej', { no: ref }));
  };
  const title = t(act === 'appr' ? 'acc.ca.appr' : act === 'got' ? 'acc.ca.got' : 'acc.ca.rej', {
    no: ref,
  });
  const money = (name: string, label: string, err: string | undefined, half: boolean) => (
    <FormField label={label} required span={half ? 1 : 2} error={err}>
      {(p) => (
        <input
          {...p}
          name={name}
          className="tms-input tms-num"
          inputMode="decimal"
          placeholder="0"
          style={{ textAlign: 'right' }}
          value={amt}
          onChange={(x) => setAmt(x.target.value)}
        />
      )}
    </FormField>
  );
  return (
    <FormDrawer
      open
      title={title}
      subtitle={t('acc.ca.sub', {
        type: c.claimType ? t(claimTypeKey(c.claimType)) : '—',
        ins: c.insurer ?? '—',
        n: formatMoney(claimAmt),
      })}
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && n ? { alert: t('form.incomplete', { n }) } : {})}
      onSubmit={submit}
      footer={
        <Foot onClose={onClose} busy={busy} btns={[{ label: t('acc.ca.ok'), submit: true }]} />
      }
    >
      {top && <div className="tms-alert">{top}</div>}
      {overAppr && warned === moneyIn(amt) && (
        <div className="tms-alert" role="alert" data-testid="acc-over-appr">
          {t('acc.w.overAppr', { n: formatMoney(overAppr) })}
        </div>
      )}
      <Sec>
        {act === 'appr' && (
          <>
            {money('approvedAmount', t('acc.ca.amt'), errs.approvedAmount, false)}
            <FormField label={t('acc.ca.cno')} required span={2} error={errs.claimNo}>
              {(p) => (
                <input
                  {...p}
                  name="claimNo"
                  className="tms-input"
                  maxLength={60}
                  value={cno}
                  onChange={(x) => setCno(x.target.value)}
                />
              )}
            </FormField>
          </>
        )}
        {act === 'got' && (
          <>
            <FormField label={t('acc.ca.d')} required error={errs.paidOn}>
              {(p) => (
                <DateBox
                  id={p.id}
                  name="paidOn"
                  value={date}
                  max={today()}
                  invalid={p['aria-invalid']}
                  {...(p['aria-describedby'] ? { describedBy: p['aria-describedby'] } : {})}
                  onChange={(v) => setDate(v)}
                />
              )}
            </FormField>
            {money('paidAmount', t('acc.ca.got2'), errs.paidAmount, true)}
            <FormField label={t('acc.ca.ref')} span={2} error={errs.ref}>
              {(p) => (
                <input
                  {...p}
                  name="ref"
                  className="tms-input"
                  maxLength={60}
                  value={txn}
                  onChange={(x) => setTxn(x.target.value)}
                />
              )}
            </FormField>
          </>
        )}
        {act === 'rej' && (
          <FormField label={t('acc.ca.why')} required span={2} error={errs.reason}>
            {(p) => (
              <textarea
                {...p}
                name="reason"
                className="tms-textarea"
                rows={3}
                maxLength={500}
                value={why}
                onChange={(x) => setWhy(x.target.value)}
              />
            )}
          </FormField>
        )}
      </Sec>
    </FormDrawer>
  );
}

// ---------- สรุปผล / ปิดเคส (ต้นแบบ openAccSum) ----------

/**
 * ต้นแบบ openAccSum(): ฝ่ายผิด · หักคนขับ + ส่งไปที่ · ใบสั่งซ่อม (ไม่ต้องซ่อม / เปิดใบสั่งซ่อมใหม่ / ผูกกับ WO-…) · บันทึกสรุป / บันทึกและปิดเคส
 * "หักคนขับ/ส่งไปที่" → "ส่วนที่เราจ่ายเอง" (docs/01 §3.8 own_expense_amount → vehicle_cost · หักเงินคนขับ = ไม่ทำ DR-17) [DECISION spec/12 §3]
 * เปิดใบสั่งซ่อมใหม่ = รถบริษัท + สิทธิ์ใบสั่งซ่อม · หมายเหตุปิดเคส (API `note` → เหตุผลใน audit) บังคับเมื่อไม่มีเคลมและไม่มีใบสั่งซ่อม
 */
export function SummaryDrawer({
  i,
  canWo,
  busy,
  error,
  onClose,
  onOk,
}: {
  i: Incident;
  canWo: boolean;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (close: boolean, b: IncidentClose) => void;
}) {
  const { t } = useI18n();
  const linkable = useLinkableWorkOrders(i.vehicle.id);
  const linked = i.workOrders[0] ?? null;
  const [fault, setFault] = useState<string>(i.atFault ?? '');
  const [own, setOwn] = useState(i.ownExpenseAmount ? formatMoney(i.ownExpenseAmount) : '');
  const [wo, setWo] = useState(linked ? `keep:${linked.id}` : '');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [closingTry, setClosingTry] = useState(false);
  const closing = useRef(false);
  // ปิดเคสที่ไม่มีเคลมและไม่มีใบสั่งซ่อม (= แจ้งผิด/ไม่ดำเนินการต่อ) ต้องมีหมายเหตุ ≥ 5 ตัวอักษร (กฎเดียวกับ API)
  const needNote = i.claim.status === 'NONE' && !linked && (wo === 'none' || wo === '');
  const e: Record<string, string> = {};
  if (!fault) e.atFault = t('acc.v.req', { l: t('acc.sf.fault') });
  if (own && !MONEY_RE.test(moneyIn(own))) e.ownExpenseAmount = t('acc.v.money');
  if (!wo) e.workOrderId = t('acc.v.req', { l: t('acc.sf.wo') });
  if (closingTry && needNote && note.trim().length < 5) e.note = t('acc.v.note');
  const server = fieldErrors(error, t);
  const errs = { ...(tried ? e : {}), ...server };
  const top = error && !Object.keys(server).length ? problemText(error, t) : null;
  const n = Object.keys(e).length;
  const submit = () => {
    setTried(true);
    setClosingTry(closing.current);
    const noteBad = closing.current && needNote && note.trim().length < 5;
    if (Object.keys(e).filter((k) => k !== 'note').length || noteBad) return;
    onOk(closing.current, {
      atFault: fault as (typeof FAULTS)[number],
      ownExpenseAmount: own ? moneyIn(own) : null,
      ...(wo === 'new' ? { openWorkOrder: true } : wo.startsWith('wo_') ? { workOrderId: wo } : {}),
      ...(closing.current && note.trim() ? { note: note.trim() } : {}),
    });
  };
  const ded =
    i.claim.deductibleAmount && i.claim.status !== 'NONE' ? i.claim.deductibleAmount : null;
  return (
    <FormDrawer
      open
      title={t('acc.sf.title', { no: i.incidentNo })}
      subtitle={[vehPlate(t, i.vehicle), i.driver?.name].filter(Boolean).join(' · ')}
      onClose={onClose}
      closeLabel={t('drawer.close')}
      {...(tried && n ? { alert: t('form.incomplete', { n }) } : {})}
      onSubmit={submit}
      footer={
        <Foot
          onClose={onClose}
          busy={busy}
          btns={[
            { label: t('acc.sf.save'), submit: true, onClick: () => (closing.current = false) },
            { label: t('acc.sf.close'), submit: true, onClick: () => (closing.current = true) },
          ]}
        />
      }
    >
      {top && <div className="tms-alert">{top}</div>}
      {(server.claim || server.openWorkOrder) && (
        <div className="tms-alert">{server.claim ?? server.openWorkOrder}</div>
      )}
      <Sec>
        <FormField label={t('acc.sf.fault')} required span={2} error={errs.atFault}>
          {(p) => (
            <select
              {...p}
              name="atFault"
              className="tms-select"
              value={fault}
              onChange={(x) => setFault(x.target.value)}
            >
              <option value="">{t('acc.f.pick')}</option>
              {FAULTS.map((k) => (
                <option key={k} value={k}>
                  {t(faultKey(k))}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField
          label={t('acc.sf.own')}
          span={2}
          error={errs.ownExpenseAmount}
          hint={ded ? t('acc.sf.ownHint', { n: formatMoney(ded) }) : t('acc.sf.ownHint0')}
        >
          {(p) => (
            <input
              {...p}
              name="ownExpenseAmount"
              className="tms-input tms-num"
              inputMode="decimal"
              placeholder="0"
              style={{ textAlign: 'right' }}
              value={own}
              onChange={(x) => setOwn(x.target.value)}
            />
          )}
        </FormField>
        <FormField label={t('acc.sf.wo')} required span={2} error={errs.workOrderId}>
          {(p) => (
            <select
              {...p}
              name="workOrderId"
              className="tms-select"
              value={wo}
              onChange={(x) => setWo(x.target.value)}
            >
              <option value="">{t('acc.f.pick')}</option>
              {linked ? (
                <option value={`keep:${linked.id}`}>
                  {t('acc.sf.woLink', { no: linked.woNo })}
                </option>
              ) : (
                <option value="none">{t('acc.sf.woNone')}</option>
              )}
              {canWo && i.vehicle.ownership === 'OWN' && (
                <option value="new">{t('acc.sf.woNew')}</option>
              )}
              {(linkable.data?.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {t('acc.sf.woLink', { no: w.woNo })}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <FormField
          label={t('acc.sf.note')}
          required={needNote}
          span={2}
          error={errs.note}
          hint={needNote ? t('acc.sf.noteHint') : undefined}
        >
          {(p) => (
            <textarea
              {...p}
              name="note"
              className="tms-textarea"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(x) => setNote(x.target.value)}
            />
          )}
        </FormField>
      </Sec>
    </FormDrawer>
  );
}
