import { FormDrawer, FormField } from '@tms/ui';
import { isValidThaiTaxId } from '@tms/domain';
import { useEffect, useRef, useState } from 'react';
import { ProblemAlert } from '../../help/ProblemAlert';
import { type T, useI18n } from '../../i18n';
import { fieldErrors, problemText } from '../master/problems';
import {
  kindKey,
  mainKind,
  useCreateVendor,
  useUpdateVendor,
  VENDOR_TYPES,
  type Vendor,
  type VendorKind,
} from './useVendors';

interface Form {
  name: string;
  tax: string;
  type: VendorKind | '';
  credit: string;
  price: string;
}

export function validateVendor(f: Form, t: T, names: string[]): Record<string, string> {
  const e: Record<string, string> = {};
  const n = f.name.trim();
  if (!n) e.name = t('field.required');
  else if (names.some((x) => x.toLowerCase() === n.toLowerCase())) e.name = t('vend.v.dup');
  const d = f.tax.replace(/\D/g, '');
  // spec/02 §7: เลขผู้เสียภาษีไม่บังคับ (ต้นแบบบังคับ — validation ยึด spec) · กรอก = 13 หลัก + check digit
  if (f.tax.trim() && (d.length !== 13 || !isValidThaiTaxId(d))) e.taxId = t('vend.v.tax');
  if (!f.type) e.kinds = t('field.required');
  if (!/^\d{1,3}$/.test(f.credit.trim()) || Number(f.credit) > 180)
    e.creditTermDays = t('vend.v.credit');
  return e;
}

/**
 * ฟอร์ม "เพิ่มผู้ขาย / อู่ซ่อม" (ต้นแบบ TMS v4 cfVend — ชื่อ · เลขผู้เสียภาษี · ประเภท · เครดิต (วัน) · ราคาตกลง / หมายเหตุ)
 * ใช้ฟอร์มเดียวกันแก้ไข (ต้นแบบไม่มีการแก้ไข [DECISION spec/12 §3]) — ผู้ขายหลายประเภท (จาก API) ไม่เปลี่ยนประเภทถ้าไม่ได้เลือกใหม่
 */
export function VendorFormDrawer({
  open,
  vendor,
  names,
  onClose,
  onSaved,
}: {
  open: boolean;
  vendor: Vendor | null;
  /** ชื่อผู้ขายที่มีแล้ว (ตรวจซ้ำก่อนส่ง — API ตรวจซ้ำอีกชั้น) */
  names: string[];
  onClose: () => void;
  onSaved: (v: Vendor, created: boolean) => void;
}) {
  const { t } = useI18n();
  const create = useCreateVendor();
  const update = useUpdateVendor();
  const m = vendor ? update : create;
  const init = (): Form =>
    vendor
      ? {
          name: vendor.name,
          tax: vendor.taxId ?? '',
          type: mainKind(vendor),
          credit: String(vendor.creditTermDays),
          price: vendor.priceNote ?? '',
        }
      : { name: '', tax: '', type: '', credit: '30', price: '' };
  const [f, setF] = useState<Form>(init);
  const [tried, setTried] = useState(false);
  const [idemKey, setIdemKey] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);
  useEffect(() => {
    if (open) {
      setF(init());
      setTried(false);
      setIdemKey(crypto.randomUUID());
      submitting.current = false;
      create.reset();
      update.reset();
    }
  }, [open, vendor?.id]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const local = validateVendor(
    f,
    t,
    names.filter((n) => n !== vendor?.name),
  );
  const server = fieldErrors(m.error, t);
  const errs = { ...(tried ? local : {}), ...server };
  const topErr = m.error && !Object.keys(server).length ? problemText(m.error, t) : null;

  const submit = () => {
    setTried(true);
    if (Object.keys(local).length || submitting.current) return;
    submitting.current = true;
    const tax = f.tax.replace(/\D/g, '');
    const body = {
      name: f.name.trim(),
      taxId: tax || null,
      creditTermDays: Number(f.credit),
      priceNote: f.price.trim() || null,
    };
    const done = { onSettled: () => (submitting.current = false) };
    if (vendor) {
      const kinds = f.type === mainKind(vendor) ? undefined : ([f.type] as VendorKind[]);
      update.mutate(
        { id: vendor.id, version: vendor.version, body: { ...body, ...(kinds ? { kinds } : {}) } },
        { ...done, onSuccess: (v) => onSaved(v, false) },
      );
    } else
      create.mutate(
        { idempotencyKey: idemKey, body: { ...body, kinds: [f.type as VendorKind] } },
        {
          ...done,
          onSuccess: (v) => onSaved(v, true),
          onError: () => setIdemKey(crypto.randomUUID()),
        },
      );
  };

  return (
    <FormDrawer
      open={open}
      title={t(vendor ? 'vend.f.editTitle' : 'vend.f.title')}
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
            disabled={m.isPending}
          >
            {t(vendor ? 'vend.save' : 'vend.new')}
          </button>
        </>
      }
    >
      <ProblemAlert err={m.error} text={topErr} />
      <section className="tms-fsec">
        <div className="tms-fgrid tms-fgrid--create">
          <FormField label={t('vend.f.n')} required span={2} error={errs.name}>
            {(p) => (
              <input
                {...p}
                name="name"
                className="tms-input"
                maxLength={200}
                value={f.name}
                onChange={(e) => set('name', e.target.value)}
              />
            )}
          </FormField>
          <FormField label={t('vend.f.tax')} error={errs.taxId}>
            {(p) => (
              <input
                {...p}
                name="taxId"
                className="tms-input tms-num"
                inputMode="numeric"
                maxLength={17}
                value={f.tax}
                onChange={(e) => set('tax', e.target.value)}
              />
            )}
          </FormField>
          <FormField label={t('vend.f.type')} required error={errs.kinds}>
            {(p) => (
              <select
                {...p}
                name="kinds"
                className="tms-select"
                value={f.type}
                onChange={(e) => set('type', e.target.value as Form['type'])}
              >
                <option value="">{t('vend.f.pick')}</option>
                {VENDOR_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {t(kindKey(k))}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField label={t('vend.f.credit')} required error={errs.creditTermDays}>
            {(p) => (
              <input
                {...p}
                name="creditTermDays"
                className="tms-input tms-num"
                inputMode="numeric"
                value={f.credit}
                onChange={(e) => set('credit', e.target.value)}
              />
            )}
          </FormField>
          <FormField label={t('vend.f.price')} error={errs.priceNote}>
            {(p) => (
              <input
                {...p}
                name="priceNote"
                className="tms-input"
                maxLength={300}
                value={f.price}
                onChange={(e) => set('price', e.target.value)}
              />
            )}
          </FormField>
        </div>
      </section>
    </FormDrawer>
  );
}
