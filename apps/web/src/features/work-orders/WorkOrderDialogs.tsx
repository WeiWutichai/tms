import { EmptyState, FormDrawer, FormField, Icon } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, unwrap } from '../../api';
import { ProblemAlert } from '../../help/ProblemAlert';
import { formatMoney, type T, useI18n } from '../../i18n';
import { fieldErrors, problemText } from '../master/problems';
import { useReasonCodes } from '../settings/useReasonCodes';
import { Dialog, Fld } from '../vehicles/VehicleDocsTab';
import { DOC_FILE_MAX, DOC_FILE_MIME } from '../vehicles/useVehicleDocs';
import { vehPlate } from '../vehicles/useVehicles';
import { useWoDate } from './WorkOrderDrawer';
import {
  typeKey,
  useCreateWorkOrder,
  useDriverReports,
  WO_TYPES,
  type WorkOrder,
  type WorkOrderApprove,
  type WorkOrderClose,
  type WorkOrderReject,
} from './useWorkOrders';

const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
/** "1,234.50" → "1234.50" */
const moneyIn = (s: string) => s.replace(/,/g, '').trim();

// ---------- เปิดใบสั่งซ่อม ----------

interface CreateForm {
  vehicleId: string;
  workType: (typeof WO_TYPES)[number];
  symptom: string;
  shop: 'INTERNAL' | 'EXTERNAL' | '';
  shopName: string;
  est: string;
  odo: string;
  urgent: boolean;
}

function validateCreate(f: CreateForm, t: T): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.vehicleId) e.vehicleId = t('field.required');
  if (f.symptom.trim().length < 5) e.symptom = t('wo.v.symptom');
  if (f.shop === 'EXTERNAL' && !f.shopName.trim()) e.workshopName = t('field.required');
  if (f.est && !MONEY_RE.test(moneyIn(f.est))) e.estimatedAmount = t('wo.v.money');
  if (f.odo && !/^\d{1,8}(\.\d)?$/.test(moneyIn(f.odo))) e.odometerKm = t('wo.v.odo');
  return e;
}

/**
 * "เปิดใบสั่งซ่อม" — ต้นแบบ newWo() เปิดใบร่างแล้วกรอกในฟอร์มของ drawer (ทะเบียนรถ · ประเภท · อาการ/งาน · อู่)
 * docs/01 §4.6 ไม่มีร่าง: ใบที่สร้างคือ REPORTED (รออนุมัติ) ทันที → กรอกในฟอร์มก่อนสร้าง (FormDrawer เดียวกับ "เพิ่มรถ")
 * ช่องเพิ่มจากต้นแบบ: ชื่ออู่ภายนอก (ยังไม่มีทะเบียนผู้ขาย) · ประเมินค่าใช้จ่าย · ด่วน (docs `priority`) [DECISION spec/12 §3]
 */
export function CreateWorkOrderDrawer({
  open,
  vehicleId,
  onClose,
  onSaved,
}: {
  open: boolean;
  vehicleId?: string | null;
  onClose: () => void;
  onSaved: (w: WorkOrder) => void;
}) {
  const { t } = useI18n();
  const create = useCreateWorkOrder();
  const empty: CreateForm = {
    vehicleId: vehicleId ?? '',
    workType: 'BREAKDOWN',
    symptom: '',
    shop: '',
    shopName: '',
    est: '',
    odo: '',
    urgent: false,
  };
  const [f, setF] = useState<CreateForm>(empty);
  const [tried, setTried] = useState(false);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);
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
  // รถบริษัทที่ยังไม่ปลดระวาง (รถร่วมไม่มีใบสั่งซ่อม — docs/01 §3.8)
  const vehicles = useQuery({
    queryKey: ['vehicles', 'wo-options'],
    enabled: open,
    queryFn: () =>
      unwrap(
        api.GET('/v1/vehicles', {
          params: {
            query: { ownership: 'OWN', status: 'ready,maintenance,parked', limit: 200 } as never,
          },
        }),
      ),
  });
  const set = <K extends keyof CreateForm>(k: K, v: CreateForm[K]) =>
    setF((x) => ({ ...x, [k]: v }));
  const local = validateCreate(f, t);
  const server = fieldErrors(create.error, t);
  const errs = { ...(tried ? local : {}), ...server };
  const topErr = create.error && !Object.keys(server).length ? problemText(create.error, t) : null;

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || submitting.current) return;
    submitting.current = true;
    create.mutate(
      {
        idempotencyKey: idemKey,
        body: {
          vehicleId: f.vehicleId,
          workType: f.workType,
          symptom: f.symptom.trim(),
          priority: f.urgent ? 'URGENT' : 'NORMAL',
          ...(f.shop ? { workshopType: f.shop } : {}),
          ...(f.shop === 'EXTERNAL' ? { workshopName: f.shopName.trim() } : {}),
          ...(f.est ? { estimatedAmount: moneyIn(f.est) } : {}),
          ...(f.odo ? { odometerKm: Number(moneyIn(f.odo)) } : {}),
        },
      },
      {
        onSuccess: onSaved,
        onError: () => setIdemKey(crypto.randomUUID()),
        onSettled: () => {
          submitting.current = false;
        },
      },
    );
  };

  return (
    <FormDrawer
      open={open}
      title={t('wo.f.title')}
      subtitle={t('wo.f.sub')}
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
            {t('wo.new')}
          </button>
        </>
      }
    >
      <ProblemAlert err={create.error} text={topErr} />
      <section className="tms-fsec">
        <h3 className="tms-fsec__h">{t('wo.f.sec')}</h3>
        <div className="tms-fgrid tms-fgrid--create">
          <FormField label={t('wo.f.plate')} required error={errs.vehicleId}>
            {(p) => (
              <select
                {...p}
                name="vehicleId"
                className="tms-select"
                value={f.vehicleId}
                onChange={(e) => set('vehicleId', e.target.value)}
              >
                <option value="">{t('wo.f.pickPlate')}</option>
                {(vehicles.data?.data ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {vehPlate(t, v)}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label={t('wo.f.type')} required error={errs.workType}>
            {(p) => (
              <select
                {...p}
                name="workType"
                className="tms-select"
                value={f.workType}
                onChange={(e) => set('workType', e.target.value as CreateForm['workType'])}
              >
                {WO_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {t(typeKey(k))}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label={t('wo.f.job')} required span={2} error={errs.symptom}>
            {(p) => (
              <input
                {...p}
                name="symptom"
                className="tms-input"
                maxLength={1000}
                value={f.symptom}
                onChange={(e) => set('symptom', e.target.value)}
              />
            )}
          </FormField>
          <FormField label={t('wo.f.shop')} error={errs.workshopType}>
            {(p) => (
              <select
                {...p}
                name="workshopType"
                className="tms-select"
                value={f.shop}
                onChange={(e) => set('shop', e.target.value as CreateForm['shop'])}
              >
                <option value="">{t('wo.noShop')}</option>
                <option value="INTERNAL">{t('wo.shop.inside')}</option>
                <option value="EXTERNAL">{t('wo.shop.EXTERNAL')}</option>
              </select>
            )}
          </FormField>
          {f.shop === 'EXTERNAL' ? (
            <FormField label={t('wo.f.shopName')} required error={errs.workshopName}>
              {(p) => (
                <input
                  {...p}
                  name="workshopName"
                  className="tms-input"
                  maxLength={120}
                  value={f.shopName}
                  onChange={(e) => set('shopName', e.target.value)}
                />
              )}
            </FormField>
          ) : (
            <span />
          )}
          <FormField label={t('wo.f.est')} error={errs.estimatedAmount} hint={t('wo.f.estHint')}>
            {(p) => (
              <input
                {...p}
                name="estimatedAmount"
                className="tms-input tms-num"
                inputMode="decimal"
                style={{ textAlign: 'right' }}
                value={f.est}
                onChange={(e) => set('est', e.target.value)}
              />
            )}
          </FormField>
          {/* docs/01 §3.8 work_order.odometer_km (ต้นแบบมีเลขไมล์ในใบแต่ไม่มีช่องกรอก) — ไม่บังคับ · กรอก = ลงประวัติเลขไมล์รถ */}
          <FormField label={t('wo.f.odo')} error={errs.odometerKm} hint={t('wo.f.odoHint')}>
            {(p) => (
              <input
                {...p}
                name="odometerKm"
                className="tms-input tms-num"
                inputMode="decimal"
                style={{ textAlign: 'right' }}
                value={f.odo}
                onChange={(e) => set('odo', e.target.value)}
              />
            )}
          </FormField>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              alignSelf: 'end',
              minHeight: 36,
            }}
          >
            <input
              type="checkbox"
              name="urgent"
              checked={f.urgent}
              onChange={(e) => set('urgent', e.target.checked)}
              style={{ width: 16, height: 16, accentColor: '#2257C4', margin: 0 }}
            />
            {t('wo.f.urgent')}
          </label>
        </div>
      </section>
    </FormDrawer>
  );
}

// ---------- อนุมัติ (ต้นแบบ vWap) ----------

/**
 * ต้นแบบ WAP: ยอดประเมิน · วงเงินอนุมัติ · เหตุผล (≥ 5) · คำแนะนำ — ไม่มีวงเงินอนุมัติในเฟสนี้ (plan/14 P2D-ST5-T01)
 * → ช่องวงเงินแทนด้วย "อู่" (docs/01 §4.6 "approver อนุมัติ → เลือกอู่ภายใน/ภายนอก") [DECISION spec/12 §3]
 */
export function ApproveDialog({
  w,
  busy,
  error,
  onClose,
  onOk,
}: {
  w: WorkOrder;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (b: WorkOrderApprove) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [shop, setShop] = useState<'INTERNAL' | 'EXTERNAL' | ''>(w.workshopType ?? '');
  const [name, setName] = useState(w.workshopName ?? '');
  const n = reason.trim().length;
  const ok = n >= 5 && !!shop && (shop !== 'EXTERNAL' || !!name.trim()) && !busy;
  const err = error ? problemText(error, t) : null;
  return (
    <Dialog
      title={
        <>
          {t('wo.ap.title')}{' '}
          <span className="tms-num" style={{ color: '#2257C4' }}>
            {w.woNo}
          </span>
        </>
      }
      sub={
        <>
          <span className="tms-num" style={{ fontSize: 13 }}>
            {vehPlate(t, w.vehicle)}
          </span>{' '}
          · {w.symptom}
        </>
      }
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
            onClick={() =>
              onOk({
                reason: reason.trim(),
                workshopType: shop as 'INTERNAL' | 'EXTERNAL',
                ...(shop === 'EXTERNAL' ? { workshopName: name.trim() } : {}),
              })
            }
          >
            <Icon n="circle-check" s={16} />
            {t('wo.ap.ok')}
          </button>
        </>
      }
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          padding: '12px 14px',
          background: '#F4F5F2',
          borderRadius: 12,
        }}
      >
        <span style={{ color: '#3B424C' }}>{t('wo.ap.est')}</span>
        <span className="tms-num" style={{ fontSize: 18, fontWeight: 600 }}>
          {w.estimatedAmount
            ? t('wo.baht', { n: formatMoney(w.estimatedAmount) })
            : t('wo.ap.noEst')}
        </span>
      </div>
      <Fld label={t('wo.ap.shop')} req>
        {(id) => (
          <select
            id={id}
            className="tms-select"
            value={shop}
            onChange={(e) => setShop(e.target.value as typeof shop)}
          >
            <option value="">{t('wo.noShop')}</option>
            <option value="INTERNAL">{t('wo.shop.inside')}</option>
            <option value="EXTERNAL">{t('wo.shop.EXTERNAL')}</option>
          </select>
        )}
      </Fld>
      {shop === 'EXTERNAL' && (
        <Fld label={t('wo.f.shopName')} req>
          {(id) => (
            <input
              id={id}
              className="tms-input"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Fld>
      )}
      <Fld label={t('wo.reason')} req>
        {(id) => (
          <textarea
            id={id}
            className="tms-textarea"
            rows={3}
            value={reason}
            placeholder={t('wo.ap.ph')}
            onChange={(e) => setReason(e.target.value)}
            autoFocus
          />
        )}
      </Fld>
      <span style={{ fontSize: 13, color: n >= 5 ? '#17733F' : '#3B424C' }}>
        {n >= 5 ? t('wo.ap.hint') : t('wo.ap.need', { n })}
      </span>
      {err && <span className="tms-field-error">{err}</span>}
    </Dialog>
  );
}

// ---------- ไม่อนุมัติ ----------

/**
 * docs/01 §4.6 REJECTED "+ reason_code (WORK_ORDER_REJECT)" — เลือกเหตุผลมาตรฐาน + รายละเอียด (รูปแบบเดียวกับ dialog ตีกลับ/ส่งไม่สำเร็จ)
 * ต้นแบบมีแต่ "ตีกลับให้แก้" (ไม่มี dialog) [OPEN — PO spec/12 §3]
 */
export function RejectDialog({
  w,
  busy,
  error,
  onClose,
  onOk,
}: {
  w: WorkOrder;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (b: WorkOrderReject) => void;
}) {
  const { t } = useI18n();
  const reasons = useReasonCodes();
  const opts = (reasons.data ?? []).filter(
    (r) => r.category === 'WORK_ORDER_REJECT' && r.status === 'active',
  );
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const sel = opts.find((o) => o.id === reasonId);
  const text = sel ? (note.trim() ? `${sel.label} — ${note.trim()}` : sel.label) : '';
  const needNote = !!sel?.requiresNote && !note.trim();
  const ok = !!sel && !needNote && text.length >= 10 && !busy;
  const err = error ? problemText(error, t) : null;
  return (
    <Dialog
      title={t('wo.reject.title', { no: w.woNo })}
      sub={t('wo.reject.desc')}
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
            onClick={() =>
              onOk({ reasonCodeId: reasonId, ...(note.trim() ? { note: note.trim() } : {}) })
            }
          >
            <Icon n="x" s={16} />
            {t('wo.act.reject')}
          </button>
        </>
      }
    >
      <Fld label={t('wo.reason')} req>
        {(id) => (
          <select
            id={id}
            className="tms-select"
            value={reasonId}
            onChange={(e) => setReasonId(e.target.value)}
          >
            <option value="">{t('wo.rj.pick')}</option>
            {opts.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </Fld>
      <Fld label={t('wo.rj.note')} req={!!sel?.requiresNote}>
        {(id) => (
          <textarea
            id={id}
            className="tms-textarea"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Fld>
      {sel && (needNote || text.length < 10) && (
        <span style={{ fontSize: 13, color: '#3B424C' }}>
          {needNote ? t('wo.rj.needNote') : t('wo.reasonHint', { n: text.length })}
        </span>
      )}
      {err && <span className="tms-field-error">{err}</span>}
    </Dialog>
  );
}

// ---------- ปิดงาน ----------

/** อัปโหลดใบเสร็จอู่ (kind RECEIPT) คืน `doc_…` */
async function uploadReceipt(f: File): Promise<string> {
  const mime = DOC_FILE_MIME.find((m) => m === f.type);
  if (!mime || f.size > DOC_FILE_MAX || f.size === 0) throw new Error('bad_file');
  const doc = await unwrap(
    api.POST('/v1/documents', { body: { kind: 'RECEIPT', mime, bytes: f.size, filename: f.name } }),
  );
  const u = new URL(doc.uploadUrl!, location.origin);
  const up = await fetch(u.pathname + u.search, { method: 'PUT', body: f });
  if (!up.ok) throw new ApiError((await up.json()) as never);
  return doc.id;
}

/**
 * ปิดงาน (docs/01 §4.6 DONE → CLOSED: "แนบใบเสร็จ/ใบแจ้งหนี้อู่ → เขียน vehicle_cost") — ต้นแบบปิดทันทีด้วยยอดจากรายการงาน
 * เฟสนี้ไม่มีรายการงาน → กรอกยอดรวมตามใบเสร็จ + เลขที่ + ไฟล์ (อู่ภายนอกบังคับ — FLT-083) ใน dialog แบบ "ต่ออายุเอกสาร" [DECISION spec/12 §3]
 */
export function CloseDialog({
  w,
  busy,
  error,
  onClose,
  onOk,
}: {
  w: WorkOrder;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onOk: (b: WorkOrderClose) => void;
}) {
  const { t } = useI18n();
  const external = w.workshopType === 'EXTERNAL';
  const [total, setTotal] = useState(w.estimatedAmount ? formatMoney(w.estimatedAmount) : '');
  const [no, setNo] = useState(w.vendorInvoiceNo ?? '');
  const [file, setFile] = useState<{ id: string; name: string } | null>(
    w.vendorInvoice ? { id: w.vendorInvoice.id, name: w.vendorInvoice.filename ?? '—' } : null,
  );
  const [uploading, setUploading] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const moneyOk = MONEY_RE.test(moneyIn(total));
  const ok = moneyOk && (!external || (!!no.trim() && !!file)) && !busy && !uploading;
  const server = fieldErrors(error, t);
  const top = error && !Object.keys(server).length ? problemText(error, t) : null;
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setFail(null);
    setUploading(true);
    try {
      setFile({ id: await uploadReceipt(f), name: f.name });
    } catch {
      setFail(t('wo.cl.badFile'));
    } finally {
      setUploading(false);
      if (ref.current) ref.current.value = '';
    }
  };
  return (
    <Dialog
      title={t('wo.cl.title', { no: w.woNo })}
      sub={t('wo.cl.desc')}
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
            onClick={() =>
              onOk({
                totalAmount: moneyIn(total),
                ...(no.trim() ? { vendorInvoiceNo: no.trim() } : {}),
                ...(file ? { vendorInvoiceDocumentId: file.id } : {}),
              })
            }
          >
            <Icon n="lock" s={16} />
            {t('wo.act.close')}
          </button>
        </>
      }
    >
      {top && <div className="tms-alert">{top}</div>}
      {external && <span style={{ fontSize: 13, color: '#3B424C' }}>{t('wo.cl.need')}</span>}
      <div className="tms-vdoc__grid">
        <Fld
          label={t('wo.cl.total')}
          req
          err={(total && !moneyOk ? t('wo.v.money') : undefined) ?? server.totalAmount}
        >
          {(id) => (
            <input
              id={id}
              className="tms-input tms-num"
              style={{ textAlign: 'right' }}
              inputMode="decimal"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              autoFocus
            />
          )}
        </Fld>
        <Fld label={t('wo.cl.invNo')} req={external} err={server.vendorInvoiceNo}>
          {(id) => (
            <input
              id={id}
              className="tms-input tms-num"
              maxLength={60}
              value={no}
              onChange={(e) => setNo(e.target.value)}
            />
          )}
        </Fld>
      </div>
      <span style={{ fontSize: 12.5, color: '#59606B' }}>{t('wo.cl.vat')}</span>
      <div className="tms-ffield">
        <span className="tms-label">
          {t('wo.cl.file')}
          {external && <span style={{ color: '#B3322A' }}> *</span>}
        </span>
        <input
          ref={ref}
          type="file"
          accept={DOC_FILE_MIME.join(',')}
          hidden
          data-testid="wo-receipt"
          onChange={(e) => void pick(e.target.files?.[0])}
        />
        {file ? (
          <div className="tms-vdoc__file">
            <Icon n="paperclip" s={16} style={{ color: '#2257C4' }} />
            <span
              className="tms-num tms-ellipsis"
              style={{ flex: 1, fontSize: 13 }}
              title={file.name}
            >
              {file.name}
            </span>
            <Icon n="check" s={16} style={{ color: '#17733F' }} />
          </div>
        ) : (
          <button
            type="button"
            className="tms-vdoc__pick"
            disabled={uploading}
            onClick={() => ref.current?.click()}
          >
            <Icon n="upload" s={16} />
            {uploading ? t('vdoc.f.uploading') : t('wo.cl.pick')}
          </button>
        )}
        {(fail ?? server.vendorInvoiceDocumentId) && (
          <span className="tms-field-error">{fail ?? server.vendorInvoiceDocumentId}</span>
        )}
      </div>
    </Dialog>
  );
}

// ---------- แจ้งซ่อมจากคนขับ (ต้นแบบ vDrep) ----------

/**
 * ต้นแบบ DREP: การ์ดต่อรายการที่คนขับแจ้ง (ทะเบียน · คนขับ · เวลา · อาการ · รูป) + "สร้างใบสั่งซ่อม" / "{WO} →"
 * docs/04 E2 M6: แจ้ง "รถเสีย" ในแอป = เปิดใบสั่งซ่อม REPORTED อัตโนมัติ → ทุกรายการมีใบแล้ว (ปุ่ม "{WO} →" เปิดใบ)
 * แสดงใบจากคนขับที่ยังรออนุมัติ [DECISION spec/12 §3]
 */
export function DriverReportsDialog({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (w: WorkOrder) => void;
}) {
  const { t } = useI18n();
  const dt = useWoDate();
  const q = useDriverReports(true);
  const rows = q.data?.data ?? [];
  return (
    <Dialog title={t('wo.dr.title')} sub={t('wo.dr.desc')} onClose={onClose} foot={null}>
      {q.isSuccess && rows.length === 0 && (
        <EmptyState icon="smartphone" title={t('wo.dr.empty')} description={t('wo.dr.emptyDesc')} />
      )}
      {rows.map((x) => (
        <div
          key={x.id}
          style={{
            border: '1px solid #E4E6E0',
            borderRadius: 14,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="tms-num" style={{ fontSize: 13, fontWeight: 600, color: '#13213F' }}>
              {vehPlate(t, x.vehicle)}
            </span>
            <span style={{ color: '#3B424C' }}>{x.reportedByDriver?.name ?? '—'}</span>
            <span style={{ marginLeft: 'auto', fontSize: 12, color: '#3B424C' }}>
              {dt(x.reportedAt)}
            </span>
          </div>
          <span style={{ fontWeight: 600 }}>{x.symptom}</span>
          {x.photos.length > 0 && (
            <div style={{ display: 'flex', gap: 8 }}>
              {x.photos.map((p, i) => (
                <div
                  key={p.id}
                  style={{
                    width: 84,
                    height: 64,
                    borderRadius: 8,
                    background: '#F4F5F2',
                    border: '1px solid #E4E6E0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 12,
                    color: '#3B424C',
                  }}
                >
                  {t('wo.dr.photo', { n: i + 1 })}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="tms-num"
              onClick={() => onOpen(x)}
              style={{
                border: 0,
                background: 'transparent',
                color: '#2257C4',
                fontWeight: 500,
                cursor: 'pointer',
                fontSize: 13,
              }}
            >
              {x.woNo} →
            </button>
          </div>
        </div>
      ))}
    </Dialog>
  );
}
