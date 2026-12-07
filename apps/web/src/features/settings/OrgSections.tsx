import { MAX_AUTO_RESCHEDULES_LIMIT, VEHICLE_DOC_TYPES } from '@tms/domain';
import { EmptyState, Icon } from '@tms/ui';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError } from '../../api';
import { markReviewed } from '../setup/SetupChecklist';
import { OrgLogo } from './OrgLogo';
import { useI18n } from '../../i18n';
import { driverAppGuideUrl } from '../../help/routes';
import type { MessageKey } from '../../i18n/th';
import { rebaseDraft, type Values } from './draft';
import { Toggle } from './Settings';
import {
  useBranches,
  useCompaniesAll,
  stepUp,
  useSaveTenantSettings,
  useTenantSettings,
} from './useSettings';

/**
 * ตั้งค่า → องค์กร / ภาษี / ความปลอดภัย (ST1-T17) — ฟอร์มตามต้นแบบ (vSet: org, taxR, wht, secT, sto) + ปุ่ม "บันทึก" ลอยมุมขวาล่าง
 * เลขผู้เสียภาษี/ที่อยู่มาจากนิติบุคคลหลัก (แก้ที่ "นิติบุคคลและสาขา" — ข้อมูลบนเอกสารภาษีผูกกับนิติบุคคล/สาขา)
 * IP allowlist ของต้นแบบเป็น P1 (spec/01 §13.6) — ยังไม่แสดง
 */
function useDraft(keys: string[]) {
  const q = useTenantSettings();
  const save = useSaveTenantSettings();
  const server = useMemo(() => {
    const out: Values = {};
    for (const s of q.data?.data ?? []) if (keys.includes(s.key)) out[s.key] = s.value;
    return out;
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const versions = useMemo(
    () => Object.fromEntries((q.data?.data ?? []).map((s) => [s.key, s.version])),
    [q.data],
  );
  // base = ค่าจาก server ที่ draft ตั้งต้นจาก (null = ยังไม่โหลด) — ไม่เขียนทับค่าที่ผู้ใช้แก้ค้าง (ดู rebaseDraft)
  const [state, setState] = useState<{ base: Values | null; draft: Values }>({
    base: null,
    draft: {},
  });
  useEffect(() => {
    if (!q.data) return;
    setState((s) => ({ base: server, draft: rebaseDraft(s.base, s.draft, server) }));
  }, [q.data, server]);
  const draft = state.draft;
  const dirty = Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => JSON.stringify(server[k]) !== JSON.stringify(v)),
  );
  return {
    q,
    save,
    draft,
    versions,
    set: (k: string, v: unknown) => setState((s) => ({ ...s, draft: { ...s.draft, [k]: v } })),
    dirty,
    /** ยังไม่ได้ค่า/version จาก server → ยังบันทึกไม่ได้ (กันส่ง version 0 แล้วได้ 412) */
    busy: save.isPending || !q.data,
  };
}

/** โหลดค่าตั้งค่าไม่สำเร็จ → แสดงสถานะ error + ลองอีกครั้ง แทนฟอร์ม (ไม่ให้ปุ่มบันทึกค้างที่ "กดไม่ได้") — แบบเดียวกับหน้าเหตุผล */
function Card({
  title,
  children,
  load,
}: {
  title: string;
  children: ReactNode;
  load?: ReturnType<typeof useTenantSettings>;
}) {
  const { t } = useI18n();
  if (load?.isError && !load.data)
    children = (
      <EmptyState
        icon="triangle-alert"
        title={t('set.loadError')}
        action={
          <button type="button" className="set-btn2" onClick={() => void load.refetch()}>
            {t('rsn.retry')}
          </button>
        }
      />
    );
  return (
    <section
      className="set-card"
      style={{
        padding: '20px 24px',
        display: 'flex',
        flexDirection: 'column',
        gap: 18,
        overflow: 'visible',
      }}
    >
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const lbl = { fontSize: 12.5, fontWeight: 500, color: '#3B424C' } as const;

/** radio แบบ pill ของต้นแบบ (this.radio) */
export function Radio({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: Array<{ v: unknown; l: string }>;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <span style={lbl}>{label}</span>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => {
          const on = o.v === value;
          return (
            <button
              key={String(o.v)}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => onChange(o.v)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                border: `1px solid ${on ? '#2257C4' : '#D9DCD4'}`,
                background: on ? '#EEF0EC' : '#FFFFFF',
                borderRadius: 14,
                cursor: disabled ? 'not-allowed' : 'pointer',
                color: '#101418',
                textAlign: 'left',
                font: 'inherit',
              }}
            >
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: '50%',
                  border: `1.5px solid ${on ? '#2257C4' : '#C9CDC3'}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: on ? '#2257C4' : 'transparent',
                  }}
                />
              </span>
              {o.l}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  on,
  onChange,
  disabled,
}: {
  label: string;
  on: boolean;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <Toggle on={on} onChange={onChange} disabled={disabled} label={label} />
      <span>{label}</span>
    </div>
  );
}

const inputStyle = {
  height: 36,
  padding: '0 10px',
  border: '1px solid #C9CDC3',
  borderRadius: 8,
  background: '#FFFFFF',
  color: '#101418',
  font: 'inherit',
} as const;

/** ปุ่ม "บันทึก" ลอย + toast ของต้นแบบ */
export function SaveBar({
  dirty,
  onSave,
  busy,
  invalid,
  saved,
  error,
  onDismiss,
}: {
  onDismiss: () => void;
  dirty: boolean;
  onSave: () => void;
  busy: boolean;
  /** ข้อมูลยังไม่ถูกต้อง (ข้อความอยู่ที่ช่อง) — ปุ่มจาง กดไม่ได้ (ต่างจาก busy ที่กำลังส่ง) */
  invalid?: boolean;
  saved: string | null;
  error: string | null;
}) {
  const { t } = useI18n();
  return (
    <>
      {saved || error ? (
        <div
          role="status"
          style={{
            position: 'fixed',
            right: 24,
            bottom: 24,
            zIndex: 80,
            background: '#FFFFFF',
            border: '1px solid #D9DCD4',
            borderRadius: 14,
            boxShadow: '0 12px 32px rgba(16,24,40,.16)',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            maxWidth: 440,
          }}
        >
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: 6,
              background: error ? '#B3322A' : '#17733F',
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon n={error ? 'x' : 'check'} s={14} />
          </span>
          <span>{error ?? saved}</span>
          <button
            type="button"
            aria-label={t('drawer.close')}
            onClick={onDismiss}
            style={{
              width: 28,
              height: 28,
              border: 0,
              borderRadius: 8,
              background: 'transparent',
              color: '#59606B',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon n="x" s={16} />
          </button>
        </div>
      ) : (
        <div style={{ position: 'fixed', right: 24, bottom: 24, zIndex: 25 }}>
          <button
            type="button"
            onClick={onSave}
            disabled={busy || invalid}
            aria-busy={busy || undefined}
            style={{
              ...(invalid ? { opacity: 0.5 } : {}),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              height: 40,
              padding: '0 16px',
              border: '1px solid #2257C4',
              borderRadius: 999,
              background: '#2257C4',
              color: '#FFFFFF',
              fontWeight: 500,
              cursor: invalid ? 'not-allowed' : 'pointer',
              whiteSpace: 'nowrap',
              boxShadow: '0 8px 20px rgba(16,24,40,.16)',
              font: 'inherit',
            }}
          >
            <Icon n="save" s={16} />
            {t('common.save')}
          </button>
        </div>
      )}
    </>
  );
}

const REVIEW_STEP: Partial<Record<MessageKey, 'org' | 'tax'>> = {
  'set.menu.org': 'org',
  'set.menu.tax': 'tax',
};

function useSaveFlow(
  section: MessageKey,
  d: ReturnType<typeof useDraft>,
  /** ปรับค่าก่อนส่ง (เช่น ตัดช่องว่างหัวท้ายเบอร์โทร — ตอนบันทึก ไม่ใช่ระหว่างพิมพ์) */
  prep: (v: Values) => Values = (v) => v,
) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** server ขอ step-up (ลดความปลอดภัย) → แสดงช่องกรอกรหัส 6 หลักในการ์ด */
  const [needStepUp, setNeedStepUp] = useState(false);
  useEffect(() => {
    if (!saved && !error) return;
    const id = setTimeout(() => {
      setSaved(null);
      setError(null);
    }, 3600);
    return () => clearTimeout(id);
  }, [saved, error]);
  const fail = (e: unknown) => {
    const code = e instanceof ApiError ? e.problem.code : 'internal_error';
    if (code === 'step_up_required') return setNeedStepUp(true);
    if (code === 'precondition_failed') void d.q.refetch();
    setError(t(`problem.${code}` as MessageKey));
  };
  const send = (stepUpToken?: string) =>
    d.save.mutate(
      {
        values: prep(d.dirty),
        versions: Object.fromEntries(Object.keys(d.dirty).map((k) => [k, d.versions[k] ?? 0])),
        stepUp: stepUpToken,
      },
      {
        onSuccess: () => {
          setNeedStepUp(false);
          setSaved(t('set.saved', { section: t(section) }));
        },
        onError: fail,
      },
    );
  // ต้นแบบ: ปุ่มบันทึกกดได้เสมอ → ไม่มีอะไรเปลี่ยนก็แสดง toast เหมือนบันทึก
  // (ST1-T21: บันทึกค่าเดิม = ยืนยันค่าเริ่มต้น → ขั้น "องค์กร"/"ภาษี" ของ setup checklist เสร็จ)
  const onSave = () => {
    if (Object.keys(d.dirty).length) return send();
    setSaved(t('set.saved', { section: t(section) }));
    const step = REVIEW_STEP[section];
    if (step) void markReviewed(step);
  };
  const confirmStepUp = async (otp: string) => {
    try {
      send(await stepUp(otp));
    } catch (e) {
      fail(e);
    }
  };
  return {
    saved,
    error,
    onSave,
    needStepUp,
    cancelStepUp: () => setNeedStepUp(false),
    confirmStepUp,
    dismiss: () => {
      setSaved(null);
      setError(null);
    },
  };
}

/** ยืนยัน 2FA อีกครั้งก่อนบันทึกค่าที่ลดความปลอดภัย — ต้นแบบไม่มี ([OPEN] spec/12) ใช้ช่อง/ปุ่มชุดเดียวกับหน้าตั้งค่า */
export function StepUpBox({
  onConfirm,
  onCancel,
  desc,
  busy,
}: {
  onConfirm: (otp: string) => void;
  onCancel: () => void;
  /** ข้อความอธิบาย — ไม่ส่ง = "การเปลี่ยนนี้ลดความปลอดภัย…" (หน้าตั้งค่า) · D-67 รายการเสี่ยงอื่นส่ง `stepUp.descAction` */
  desc?: string;
  /** กำลังยืนยันรหัส — กันกดซ้ำ */
  busy?: boolean;
}) {
  const { t } = useI18n();
  const [otp, setOtp] = useState('');
  return (
    <div
      role="group"
      aria-label={t('stepUp.title')}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        background: '#F7F8F5',
        border: '1px solid #E4E6E0',
        borderRadius: 10,
        maxWidth: 420,
      }}
    >
      <span style={{ fontWeight: 600 }}>{t('stepUp.title')}</span>
      <span style={{ color: '#3B424C' }}>{desc ?? t('stepUp.desc')}</span>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          aria-label={t('mfa.codeLabel')}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={otp}
          onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
          style={{ ...inputStyle, width: 140, letterSpacing: '0.2em' }}
        />
        <button
          type="button"
          className="set-btn2"
          disabled={otp.length !== 6 || busy}
          aria-busy={busy}
          onClick={() => onConfirm(otp)}
        >
          {t('mfa.submit')}
        </button>
        <button type="button" className="set-btn2" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

export function OrgSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft(['org.name', 'org.timezone', 'org.yearStyle']);
  const flow = useSaveFlow('set.menu.org', d);
  const companies = useCompaniesAll();
  const branches = useBranches();
  const main = (companies.data?.data ?? []).find((c) => c.status === 'active');
  const hq = (branches.data?.data ?? []).find(
    (b) => b.companyId === main?.id && b.branchCode === '00000',
  );
  const addr = hq
    ? [
        hq.address.line1,
        hq.address.line2,
        hq.address.subdistrict,
        hq.address.district,
        hq.address.province,
        hq.address.postcode,
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const year = new Date().getFullYear();
  return (
    <Card title={t('set.menu.org')} load={d.q}>
      <OrgLogo canWrite={canWrite} />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
          gap: '14px 16px',
        }}
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, gridColumn: '1 / -1' }}>
          <span style={lbl}>{t('org.name')}</span>
          <input
            style={inputStyle}
            value={String(d.draft['org.name'] ?? '')}
            disabled={!canWrite || d.save.isPending}
            onChange={(e) => d.set('org.name', e.target.value)}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={lbl}>{t('org.taxId')}</span>
          <input
            style={{ ...inputStyle, fontVariantNumeric: 'tabular-nums' }}
            value={main?.taxId ?? ''}
            readOnly
            disabled
            title={t('org.fromEntity')}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <span style={lbl}>{t('org.timezone')}</span>
          <select
            style={inputStyle}
            value={String(d.draft['org.timezone'] ?? 'Asia/Bangkok')}
            disabled={!canWrite || d.save.isPending}
            onChange={(e) => d.set('org.timezone', e.target.value)}
          >
            <option value="Asia/Bangkok">{t('org.tzBangkok')}</option>
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, gridColumn: '1 / -1' }}>
          <span style={lbl}>{t('org.address')}</span>
          <textarea
            rows={3}
            value={addr}
            readOnly
            disabled
            title={t('org.fromEntity')}
            style={{
              border: '1px solid #C9CDC3',
              borderRadius: 8,
              padding: '8px 10px',
              color: '#101418',
              resize: 'vertical',
              font: 'inherit',
            }}
          />
        </label>
      </div>
      <Radio
        label={t('org.yearStyle')}
        value={d.draft['org.yearStyle']}
        disabled={!canWrite || d.save.isPending}
        onChange={(v) => d.set('org.yearStyle', v)}
        options={[
          { v: 'BE', l: t('org.yearBE', { y: year + 543 }) },
          { v: 'CE', l: t('org.yearCE', { y: year }) },
        ]}
      />
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}

export function TaxSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft([
    'tax.vatDefault',
    'tax.invoiceModePolicy',
    'tax.wht1Enabled',
    'tax.wht3Enabled',
    'tax.separateVatDocs',
    'billing.cycleDefault',
    'billing.freeTimeMinutes',
    'routing.invoiceAsCompanyId',
    'routing.tenderAsCompanyId',
  ]);
  const flow = useSaveFlow('set.menu.tax', d);
  const allCompanies = useCompaniesAll().data?.data ?? [];
  const companies = allCompanies.filter((c) => c.status === 'active');
  const free = d.draft['billing.freeTimeMinutes'];
  const freeBad = free !== null && free !== undefined && !validFree(free);
  /** ตัวเลือกนิติบุคคล: ที่ใช้งาน + ค่าที่บันทึกไว้แต่เลิกใช้แล้ว (แสดงพร้อมป้าย ไม่ตกไปเป็น "ไม่ระบุ" — review) */
  const companyOpts = (k: string) => {
    const cur = allCompanies.find((c) => c.id === d.draft[k] && c.status !== 'active');
    return cur
      ? [...companies, { ...cur, legalName: `${cur.legalName} (${t('bill.inactive')})` }]
      : companies;
  };
  return (
    <>
      <Card title={t('set.menu.tax')} load={d.q}>
        <Radio
          label={t('tax.vatDefault')}
          value={d.draft['tax.vatDefault']}
          disabled={!canWrite || d.save.isPending}
          onChange={(v) => d.set('tax.vatDefault', v)}
          options={[
            { v: 'VAT_7', l: t('tax.vat7') },
            { v: 'EXEMPT_TRANSPORT', l: t('tax.vatExempt') },
          ]}
        />
        <Radio
          label={t('tax.mode')}
          value={d.draft['tax.invoiceModePolicy']}
          disabled={!canWrite || d.save.isPending}
          onChange={(v) => d.set('tax.invoiceModePolicy', v)}
          options={[
            { v: 'ON_PAYMENT', l: t('tax.modePayment') },
            { v: 'ON_ISSUE', l: t('tax.modeIssue') },
            { v: 'PER_CUSTOMER', l: t('tax.modeCustomer') },
          ]}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span style={lbl}>{t('tax.whtEnabled')}</span>
          {(
            [
              ['tax.wht1Enabled', 'tax.wht1'],
              ['tax.wht3Enabled', 'tax.wht3'],
            ] as const
          ).map(([k, l]) => (
            <ToggleRow
              key={k}
              label={t(l)}
              on={d.draft[k] === true}
              disabled={!canWrite || d.save.isPending}
              onChange={() => d.set(k, !(d.draft[k] === true))}
            />
          ))}
        </div>
        {/* ST1-T17 ช่องที่ต้นแบบไม่มี — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ (สวิตช์แบบ หัก ณ ที่จ่าย) */}
        <ToggleRow
          label={t('tax.separateVatDocs')}
          on={d.draft['tax.separateVatDocs'] === true}
          disabled={!canWrite || d.save.isPending}
          onChange={() => d.set('tax.separateVatDocs', !(d.draft['tax.separateVatDocs'] === true))}
        />
        {canWrite && (
          <SaveBar
            dirty={Object.keys(d.dirty).length > 0}
            busy={d.busy}
            invalid={freeBad}
            onSave={flow.onSave}
            saved={flow.saved}
            error={flow.error}
            onDismiss={flow.dismiss}
          />
        )}
      </Card>
      {/* ค่าเริ่มต้นการวางบิล/นิติบุคคล (ST1-T16/T17) — การ์ดที่สองของหัวข้อเดียวกัน ใช้ปุ่มบันทึกลอยร่วมกัน */}
      <Card title={t('bill.defaults')} load={d.q}>
        <Radio
          label={t('bill.cycleDefault')}
          value={d.draft['billing.cycleDefault']}
          disabled={!canWrite || d.save.isPending}
          onChange={(v) => d.set('billing.cycleDefault', v)}
          options={(['PER_DO', 'WEEKLY', 'MONTHLY', 'MANUAL'] as const).map((v) => ({
            v,
            l: t(`cust.cycle.${v}`),
          }))}
        />
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 320 }}>
          <span style={lbl}>{t('cust.c.free')}</span>
          <input
            style={{ ...inputStyle, fontVariantNumeric: 'tabular-nums' }}
            inputMode="numeric"
            aria-label={t('cust.c.free')}
            aria-invalid={freeBad || undefined}
            value={free === null || free === undefined ? '' : String(free)}
            placeholder={t('bill.freeNone')}
            disabled={!canWrite || d.save.isPending}
            onChange={(e) => {
              const v = e.target.value.trim();
              d.set('billing.freeTimeMinutes', v === '' ? null : /^\d+$/.test(v) ? Number(v) : v);
            }}
          />
          {freeBad ? (
            <span className="tms-field-error" role="alert">
              {t('bill.freeInvalid')}
            </span>
          ) : (
            <span style={{ fontSize: 12.5, color: '#59606B' }}>{t('bill.freeHint')}</span>
          )}
        </label>
        {(companies.length > 1 ||
          !!d.draft['routing.invoiceAsCompanyId'] ||
          !!d.draft['routing.tenderAsCompanyId']) &&
          (
            [
              ['routing.invoiceAsCompanyId', 'cust.c.billAs'],
              ['routing.tenderAsCompanyId', 'car.f.billAs'],
            ] as const
          ).map(([k, l]) => (
            <label
              key={k}
              style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 420 }}
            >
              <span style={lbl}>{t(l)}</span>
              <select
                style={inputStyle}
                aria-label={t(l)}
                value={String(d.draft[k] ?? '')}
                disabled={!canWrite || d.save.isPending}
                onChange={(e) => d.set(k, e.target.value || null)}
              >
                <option value="">{t('bill.asNone')}</option>
                {companyOpts(k).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.legalName}
                  </option>
                ))}
              </select>
            </label>
          ))}
      </Card>
    </>
  );
}

/** free time 0–1440 นาที (ตาม registry ของ API) */
const validFree = (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1440;

export function SecuritySection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft([
    'security.require2faAll',
    'security.autoLogout',
    'security.idleTimeoutMinutes',
  ]);
  const flow = useSaveFlow('set.menu.sec', d);
  const auto = d.draft['security.autoLogout'] !== false;
  return (
    <Card title={t('set.menu.sec')} load={d.q}>
      <ToggleRow
        label={t('sec.require2fa')}
        on={d.draft['security.require2faAll'] === true}
        disabled={!canWrite || d.save.isPending}
        onChange={() =>
          d.set('security.require2faAll', !(d.draft['security.require2faAll'] === true))
        }
      />
      <ToggleRow
        label={t('sec.autoLogout')}
        on={auto}
        disabled={!canWrite || d.save.isPending}
        onChange={() => d.set('security.autoLogout', !auto)}
      />
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 280 }}>
        <span style={lbl}>{t('sec.timeout')}</span>
        <select
          style={inputStyle}
          value={String(d.draft['security.idleTimeoutMinutes'] ?? 480)}
          disabled={!canWrite || !auto || d.save.isPending}
          onChange={(e) => d.set('security.idleTimeoutMinutes', Number(e.target.value))}
        >
          <option value="30">{t('sec.t30')}</option>
          <option value="60">{t('sec.t60')}</option>
          <option value="480">{t('sec.t480')}</option>
        </select>
      </label>
      {flow.needStepUp && (
        <StepUpBox onConfirm={(otp) => void flow.confirmStepUp(otp)} onCancel={flow.cancelStepUp} />
      )}
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}

/** ช่องตัวเลขของหน้าตั้งค่า (ช่องแบบ inputStyle ของต้นแบบ) — ค่านอกช่วง = ข้อความแดงใต้ช่อง */
function IntField({
  label,
  hint,
  value,
  min,
  max,
  disabled,
  onChange,
  bad,
}: {
  label: string;
  hint: string;
  value: unknown;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (v: number | '') => void;
  bad: string | null;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 420 }}>
      <span style={lbl}>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        aria-label={label}
        style={{ ...inputStyle, width: 140 }}
        value={value === '' || value === undefined || value === null ? '' : String(value)}
        disabled={disabled}
        aria-invalid={!!bad || undefined}
        onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
      />
      <span style={{ fontSize: 12.5, color: bad ? '#B3322A' : '#59606B' }}>{bad ?? hint}</span>
    </label>
  );
}

const intBad = (v: unknown, min: number, max: number) =>
  !(typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max);

/**
 * ตั้งค่า → การจ่ายงานและติดตาม — [DECISION — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ] ต้นแบบไม่มีหัวข้อนี้
 * ค่าที่ API มีแล้วแต่ไม่มีช่อง: `dispatch.subconResponseHours` (docs/04 D3), `dispatch.maxAutoReschedules` (ST4-T12),
 * `tracking.contactPhone` / `tracking.showPod` / `tracking.linkDays` (ST4-T14) — การ์ด/ช่อง/สวิตช์/ปุ่มบันทึกลอยแบบหัวข้อ "ความปลอดภัย"
 */
export function DispatchSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft([
    'dispatch.subconResponseHours',
    'dispatch.maxAutoReschedules',
    'tracking.contactPhone',
    'tracking.showPod',
    'tracking.linkDays',
  ]);
  const flow = useSaveFlow('set.menu.ops', d, (v) =>
    typeof v['tracking.contactPhone'] === 'string'
      ? { ...v, 'tracking.contactPhone': v['tracking.contactPhone'].trim() || null }
      : v,
  );
  const off = !canWrite || d.save.isPending;
  const phone = String(d.draft['tracking.contactPhone'] ?? '');
  const bad = {
    hours: intBad(d.draft['dispatch.subconResponseHours'], 1, 47) ? t('ops.e.hours') : null,
    max: intBad(d.draft['dispatch.maxAutoReschedules'], 0, MAX_AUTO_RESCHEDULES_LIMIT)
      ? t('ops.e.max', { n: MAX_AUTO_RESCHEDULES_LIMIT })
      : null,
    days: intBad(d.draft['tracking.linkDays'], 7, 90) ? t('ops.e.days') : null,
    phone: phone && !/^\+?[0-9][0-9 -]{5,24}$/.test(phone.trim()) ? t('ops.e.phone') : null,
  };
  const invalid = !!d.q.data && Object.values(bad).some(Boolean);
  return (
    <Card title={t('set.menu.ops')} load={d.q}>
      <span style={{ fontWeight: 600 }}>{t('ops.dispatch')}</span>
      <IntField
        label={t('ops.hours')}
        hint={t('ops.hoursHint')}
        value={d.draft['dispatch.subconResponseHours']}
        min={1}
        max={47}
        disabled={off}
        bad={d.q.data ? bad.hours : null}
        onChange={(v) => d.set('dispatch.subconResponseHours', v)}
      />
      <IntField
        label={t('ops.max')}
        hint={t('ops.maxHint')}
        value={d.draft['dispatch.maxAutoReschedules']}
        min={0}
        max={MAX_AUTO_RESCHEDULES_LIMIT}
        disabled={off}
        bad={d.q.data ? bad.max : null}
        onChange={(v) => d.set('dispatch.maxAutoReschedules', v)}
      />
      <span style={{ fontWeight: 600 }}>{t('ops.tracking')}</span>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 420 }}>
        <span style={lbl}>{t('ops.phone')}</span>
        <input
          type="tel"
          inputMode="tel"
          maxLength={20}
          aria-label={t('ops.phone')}
          style={{ ...inputStyle, width: 220 }}
          value={phone}
          disabled={off}
          aria-invalid={!!bad.phone || undefined}
          onChange={(e) =>
            d.set('tracking.contactPhone', e.target.value === '' ? null : e.target.value)
          }
        />
        <span style={{ fontSize: 12.5, color: bad.phone ? '#B3322A' : '#59606B' }}>
          {bad.phone ?? t('ops.phoneHint')}
        </span>
      </label>
      <ToggleRow
        label={t('ops.showPod')}
        on={d.draft['tracking.showPod'] === true}
        disabled={off}
        onChange={() => d.set('tracking.showPod', !(d.draft['tracking.showPod'] === true))}
      />
      <IntField
        label={t('ops.days')}
        hint={t('ops.daysHint')}
        value={d.draft['tracking.linkDays']}
        min={7}
        max={90}
        disabled={off}
        bad={d.q.data ? bad.days : null}
        onChange={(v) => d.set('tracking.linkDays', v)}
      />
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy || invalid}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}

const ALERT_TYPES = [...VEHICLE_DOC_TYPES, 'DRIVER_LICENCE'] as const;
const ALERT_LEVELS = [60, 30, 7] as const;
type AlertRow = { levels: number[]; inApp: boolean; email: boolean };
const chk = { width: 16, height: 16, accentColor: '#2257C4', cursor: 'pointer' } as const;

/**
 * ตั้งค่า → แจ้งเตือนเอกสารรถ (ต้นแบบ `docalert` — #40; PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ)
 * ตารางแบบหน้า "เหตุผล" (`set-tbl` + ช่องติ๊ก + ปุ่มบันทึกลอย): ประเภทเอกสาร · ผู้รับผิดชอบ · 60/30/7 วัน · อีเมล · ในระบบ
 * ค่าเก็บที่ `reminders.expiryAlerts` · ผู้รับผิดชอบ = ผู้มีสิทธิ์แก้ข้อมูลรถ (อ่านอย่างเดียว) · ไม่มีคอลัมน์ LINE
 * (ยังไม่มีช่องทาง LINE ของพนักงาน) · ไม่แจ้งซ้ำทุกวัน (spec/06 FLT-040) — [DECISION — lead 24 พ.ย. 2569 เพื่อ UAT, ย้อนได้]
 */
export function DocAlertSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const KEY = 'reminders.expiryAlerts';
  const d = useDraft([KEY]);
  const flow = useSaveFlow('set.menu.docalert', d);
  const cfg = (d.draft[KEY] ?? {}) as Record<string, AlertRow>;
  const row = (k: string): AlertRow => cfg[k] ?? { levels: [60, 30, 7], inApp: true, email: true };
  const setRow = (k: string, r: AlertRow) =>
    d.set(KEY, { ...Object.fromEntries(ALERT_TYPES.map((x) => [x, row(x)])), [k]: r });
  const off = !canWrite || d.save.isPending;
  const name = (k: string) =>
    k === 'DRIVER_LICENCE' ? t('dal.licence') : t(`vdoc.type.${k}` as MessageKey);
  return (
    <Card title={t('dal.title')} load={d.q}>
      <span style={{ color: '#3B424C' }}>{t('dal.note')}</span>
      <div className="set-scroll">
        <table className="set-tbl" data-testid="docalert-table">
          <thead>
            <tr>
              <th>{t('dal.col.type')}</th>
              <th>{t('dal.col.owner')}</th>
              {ALERT_LEVELS.map((n) => (
                <th key={n} className="c">
                  {t('dal.col.days', { n })}
                </th>
              ))}
              <th className="c">{t('dal.col.email')}</th>
              <th className="c">{t('dal.col.inApp')}</th>
            </tr>
          </thead>
          <tbody>
            {ALERT_TYPES.map((k) => {
              const r = row(k);
              const box = (label: string, on: boolean, next: () => AlertRow) => (
                <td className="c">
                  <input
                    type="checkbox"
                    aria-label={`${label} — ${name(k)}`}
                    checked={on}
                    disabled={off}
                    onChange={() => setRow(k, next())}
                    style={chk}
                  />
                </td>
              );
              return (
                <tr key={k} data-type={k}>
                  <td style={{ fontWeight: 500 }}>{name(k)}</td>
                  <td style={{ color: '#3B424C' }}>{t('dal.owner')}</td>
                  {ALERT_LEVELS.map((n) => (
                    <Fragment key={n}>
                      {box(t('dal.col.days', { n }), r.levels.includes(n), () => ({
                        ...r,
                        levels: r.levels.includes(n)
                          ? r.levels.filter((x) => x !== n)
                          : [...r.levels, n].sort((a, b) => b - a),
                      }))}
                    </Fragment>
                  ))}
                  {box(t('dal.col.email'), r.email, () => ({ ...r, email: !r.email }))}
                  {box(t('dal.col.inApp'), r.inApp, () => ({ ...r, inApp: !r.inApp }))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}

/** ช่องข้อความหนึ่งบรรทัดของหน้าตั้งค่า (ช่องแบบ inputStyle ของต้นแบบ) — ว่าง = null (ใช้ค่าเริ่ม) */
function TextField({
  label,
  hint,
  value,
  width = 420,
  maxLength,
  placeholder,
  disabled,
  bad,
  inputMode,
  onChange,
}: {
  label: string;
  hint: string;
  value: unknown;
  width?: number;
  maxLength: number;
  placeholder?: string;
  disabled?: boolean;
  bad?: string | null;
  inputMode?: 'tel' | 'text' | 'decimal';
  onChange: (v: string | null) => void;
}) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 420 }}>
      <span style={lbl}>{label}</span>
      <input
        type={inputMode === 'tel' ? 'tel' : 'text'}
        inputMode={inputMode}
        maxLength={maxLength}
        aria-label={label}
        placeholder={placeholder}
        style={{ ...inputStyle, width: '100%', maxWidth: width }}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        aria-invalid={!!bad || undefined}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      />
      <span style={{ fontSize: 12.5, color: bad ? '#B3322A' : '#59606B' }}>{bad ?? hint}</span>
    </label>
  );
}

const DRIVER_APP_KEYS = [
  'driverApp.offlineEnabled',
  'driverApp.offlineMaxHours',
  'driverApp.requireAcceptance',
  'driverApp.geofenceDefaultM',
  'driverApp.allowArriveOutsideGeofence',
  'driverApp.allowGalleryPhotos',
  'driverApp.allowAdvanceRequest',
  'driverApp.dispatcherPhone',
  'driverApp.hideContactPhone',
  'driverApp.deviceTrustDays',
  'driverApp.allowCarrierDrivers',
  'driverApp.minAppVersion',
  'driverApp.privacyControllerName',
  'driverApp.privacyDpoName',
  'driverApp.privacyDpoContact',
  'driverApp.privacyRetention',
];
const TEXT_KEYS = [
  'driverApp.dispatcherPhone',
  'driverApp.minAppVersion',
  'driverApp.privacyControllerName',
  'driverApp.privacyDpoName',
  'driverApp.privacyDpoContact',
  'driverApp.privacyRetention',
];

/**
 * ตั้งค่า → แอปคนขับ (P2D-ST2-T05 · DR-20 · plan/14 §4.1 · docs/04 E1 "Offline เป็น setting ระดับ tenant" · spec/04 DRV-114/241)
 * ต้นแบบ TMS v4 ไม่มีหัวข้อนี้ — ประกอบจากโครงสร้างหัวข้อ "การจ่ายงานและติดตาม" (การ์ด/หัวข้อย่อย/ช่อง/สวิตช์/ปุ่มบันทึกลอย) ตาม D-83
 * [DECISION — lead 1 ธ.ค. 2569, ย้อนได้] · ทุกการแก้ลง audit `tenant_setting.updated` (ค่าเดิม/ใหม่/ผู้แก้ — PATCH /v1/settings)
 * ประกาศความเป็นส่วนตัว: ข้อความหลักเป็นแม่แบบในแอป ("ร่าง รอทนาย" X-17) — บริษัทแก้ชื่อผู้ควบคุมข้อมูล/DPO/ระยะเวลาเก็บ (DRV-241)
 */
export function DriverAppSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft(DRIVER_APP_KEYS);
  const orgName = String(d.q.data?.data.find((s) => s.key === 'org.name')?.value ?? '');
  // ตัดช่องว่างหัวท้ายตอนบันทึก · ว่างล้วน = null (ใช้ค่าเริ่ม)
  const flow = useSaveFlow('set.menu.drvapp', d, (v) =>
    Object.fromEntries(
      Object.entries(v).map(([k, x]) =>
        TEXT_KEYS.includes(k) && typeof x === 'string' ? [k, x.trim() || null] : [k, x],
      ),
    ),
  );
  const off = !canWrite || d.save.isPending;
  const s = (k: string) => (typeof d.draft[k] === 'string' ? (d.draft[k] as string).trim() : '');
  const phone = s('driverApp.dispatcherPhone');
  const ver = s('driverApp.minAppVersion');
  const bad = {
    hours: intBad(d.draft['driverApp.offlineMaxHours'], 12, 168) ? t('dapp.e.hours') : null,
    geo: intBad(d.draft['driverApp.geofenceDefaultM'], 50, 5000) ? t('dapp.e.geo') : null,
    trust: intBad(d.draft['driverApp.deviceTrustDays'], 1, 90) ? t('dapp.e.trust') : null,
    phone: phone && !/^\+?[0-9][0-9 -]{5,24}$/.test(phone) ? t('ops.e.phone') : null,
    ver: ver && !/^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(ver) ? t('dapp.e.ver') : null,
  };
  const invalid = !!d.q.data && Object.values(bad).some(Boolean);
  const toggle = (k: string, label: MessageKey, def = false) => (
    <ToggleRow
      label={t(label)}
      on={d.draft[k] === undefined ? def : d.draft[k] === true}
      disabled={off}
      onChange={() => d.set(k, !(d.draft[k] === true))}
    />
  );
  const text = (k: string, label: MessageKey, hint: MessageKey, extra = {}) => (
    <TextField
      label={t(label)}
      hint={t(hint)}
      value={d.draft[k]}
      maxLength={200}
      disabled={off}
      onChange={(v) => d.set(k, v)}
      {...extra}
    />
  );
  return (
    <Card title={t('set.menu.drvapp')} load={d.q}>
      <span style={{ color: '#3B424C' }}>
        {t('dapp.set.note')}{' '}
        {/* P2D-ST8-T04 ลิงก์คู่มือผู้ดูแล (help center แท็บใหม่ — แบบลิงก์ "อ่านคู่มือ" ของ QueueDrawer) */}
        <a
          href={driverAppGuideUrl()}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: '#2257C4', fontWeight: 500, textDecoration: 'none' }}
        >
          {t('dapp.set.guide')}
        </a>
      </span>
      <span style={{ fontWeight: 600 }}>{t('dapp.set.work')}</span>
      {toggle('driverApp.offlineEnabled', 'dapp.set.offline', true)}
      <IntField
        label={t('dapp.set.offlineHours')}
        hint={t('dapp.set.offlineHoursHint')}
        value={d.draft['driverApp.offlineMaxHours']}
        min={12}
        max={168}
        disabled={off}
        bad={d.q.data ? bad.hours : null}
        onChange={(v) => d.set('driverApp.offlineMaxHours', v)}
      />
      {toggle('driverApp.requireAcceptance', 'dapp.set.accept')}
      {toggle('driverApp.allowArriveOutsideGeofence', 'dapp.set.outside', true)}
      <IntField
        label={t('dapp.set.geo')}
        hint={t('dapp.set.geoHint')}
        value={d.draft['driverApp.geofenceDefaultM']}
        min={50}
        max={5000}
        disabled={off}
        bad={d.q.data ? bad.geo : null}
        onChange={(v) => d.set('driverApp.geofenceDefaultM', v)}
      />
      {toggle('driverApp.allowGalleryPhotos', 'dapp.set.gallery')}
      {toggle('driverApp.allowAdvanceRequest', 'dapp.set.advance')}

      <span style={{ fontWeight: 600 }}>{t('dapp.set.contact')}</span>
      {text('driverApp.dispatcherPhone', 'dapp.set.phone', 'dapp.set.phoneHint', {
        inputMode: 'tel',
        maxLength: 20,
        width: 220,
        bad: d.q.data ? bad.phone : null,
      })}
      {toggle('driverApp.hideContactPhone', 'dapp.set.hidePhone')}

      <span style={{ fontWeight: 600 }}>{t('dapp.set.login')}</span>
      <IntField
        label={t('dapp.set.trust')}
        hint={t('dapp.set.trustHint')}
        value={d.draft['driverApp.deviceTrustDays']}
        min={1}
        max={90}
        disabled={off}
        bad={d.q.data ? bad.trust : null}
        onChange={(v) => d.set('driverApp.deviceTrustDays', v)}
      />
      {toggle('driverApp.allowCarrierDrivers', 'dapp.set.carrier')}
      {text('driverApp.minAppVersion', 'dapp.set.minVer', 'dapp.set.minVerHint', {
        maxLength: 20,
        width: 140,
        inputMode: 'decimal',
        placeholder: '1.0.0',
        bad: d.q.data ? bad.ver : null,
      })}

      <span style={{ fontWeight: 600 }}>{t('dapp.set.privacy')}</span>
      <span style={{ color: '#3B424C' }}>{t('dapp.set.privacyNote')}</span>
      {text('driverApp.privacyControllerName', 'dapp.set.controller', 'dapp.set.controllerHint', {
        placeholder: orgName,
      })}
      {text('driverApp.privacyDpoName', 'dapp.set.dpo', 'dapp.set.dpoHint')}
      {text('driverApp.privacyDpoContact', 'dapp.set.dpoContact', 'dapp.set.dpoContactHint')}
      {text('driverApp.privacyRetention', 'dapp.set.retention', 'dapp.set.retentionHint')}
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy}
          invalid={invalid}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}

/** เกณฑ์คะแนนการขับ (registry `drivingScore.*` — ช่วงค่าเดียวกับ API) */
const DSCORE_FIELDS: {
  k: string;
  label: MessageKey;
  hint: MessageKey;
  min: number;
  max: number;
}[] = [
  {
    k: 'drivingScore.speedLimitKmh',
    label: 'dsset.speed',
    hint: 'dsset.speedHint',
    min: 30,
    max: 150,
  },
  {
    k: 'drivingScore.speedingMinSeconds',
    label: 'dsset.speedSec',
    hint: 'dsset.speedSecHint',
    min: 0,
    max: 600,
  },
  {
    k: 'drivingScore.continuousMaxMinutes',
    label: 'dsset.cont',
    hint: 'dsset.contHint',
    min: 60,
    max: 720,
  },
  {
    k: 'drivingScore.restMinMinutes',
    label: 'dsset.rest',
    hint: 'dsset.restHint',
    min: 5,
    max: 180,
  },
  {
    k: 'drivingScore.dailyMaxHours',
    label: 'dsset.daily',
    hint: 'dsset.dailyHint',
    min: 1,
    max: 24,
  },
  {
    k: 'drivingScore.weightSpeeding',
    label: 'dsset.wSpeed',
    hint: 'dsset.wSpeedHint',
    min: 0,
    max: 100,
  },
  {
    k: 'drivingScore.weightContinuous',
    label: 'dsset.wCont',
    hint: 'dsset.wContHint',
    min: 0,
    max: 100,
  },
  {
    k: 'drivingScore.minRankKm',
    label: 'dsset.minKm',
    hint: 'dsset.minKmHint',
    min: 0,
    max: 100_000,
  },
];

/**
 * ตั้งค่า → คะแนนการขับขี่ (follow-up P2-FLEET-DSCORE · spec/06 FLT-240/242 "ทุกค่าเป็น config")
 * ต้นแบบ TMS v4 ไม่มีหัวข้อนี้ (หน้า `dscore` ไม่มีช่องตั้งค่า) — ประกอบจากโครงหัวข้อ "การจ่ายงานและติดตาม"
 * (การ์ด/หัวข้อย่อย/ช่องตัวเลข/ปุ่มบันทึกลอย) [DECISION — lead 5 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 * แก้ได้ `settings:write` (owner/admin — กฎเดียวกับค่าตั้งองค์กรอื่น) · มีผลรอบคำนวณถัดไป (02:00) ของเดือนที่ยังไม่ปิด
 */
export function DrivingScoreSection({ canWrite }: { canWrite: boolean }) {
  const { t } = useI18n();
  const d = useDraft(DSCORE_FIELDS.map((f) => f.k));
  const flow = useSaveFlow('set.menu.dscore', d);
  const off = !canWrite || d.save.isPending;
  const bad = Object.fromEntries(
    DSCORE_FIELDS.map((f) => [
      f.k,
      intBad(d.draft[f.k], f.min, f.max)
        ? t('dsset.e.range', {
            min: f.min.toLocaleString('en-US'),
            max: f.max.toLocaleString('en-US'),
          })
        : null,
    ]),
  );
  const invalid = !!d.q.data && Object.values(bad).some(Boolean);
  const field = (f: (typeof DSCORE_FIELDS)[number]) => (
    <IntField
      key={f.k}
      label={t(f.label)}
      hint={t(f.hint)}
      value={d.draft[f.k]}
      min={f.min}
      max={f.max}
      disabled={off}
      bad={d.q.data ? (bad[f.k] ?? null) : null}
      onChange={(v) => d.set(f.k, v)}
    />
  );
  return (
    <Card title={t('set.menu.dscore')} load={d.q}>
      <span style={{ color: '#3B424C' }}>{t('dsset.note')}</span>
      <span style={{ fontWeight: 600 }}>{t('dsset.events')}</span>
      {DSCORE_FIELDS.slice(0, 5).map(field)}
      <span style={{ fontWeight: 600 }}>{t('dsset.score')}</span>
      {DSCORE_FIELDS.slice(5).map(field)}
      {canWrite && (
        <SaveBar
          dirty={Object.keys(d.dirty).length > 0}
          busy={d.busy}
          invalid={invalid}
          onSave={flow.onSave}
          saved={flow.saved}
          error={flow.error}
          onDismiss={flow.dismiss}
        />
      )}
    </Card>
  );
}
