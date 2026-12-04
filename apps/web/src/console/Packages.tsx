import type { components } from '@tms/contracts';
import { decimalFromSatang, satangFromDecimal, type EntitlementMode } from '@tms/domain';
import { Icon } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { queryClient } from '../api';
import { useI18n, type Lang } from '../i18n';
import type { MessageKey } from '../i18n/th';
import { ROLE_LABEL } from './ConsoleShell';
import { consoleApi, cunwrap, useStaff } from './session';
import { ActionDialog, useProblemText, UserFacingError, type Field } from './Tenants';
import './packages.css';

type PlanDto = components['schemas']['PlatformPlanDto'];
type VersionDto = components['schemas']['PlanVersionDto'];
type FeatureDto = components['schemas']['PlatformFeatureDto'];
type MigrationDto = components['schemas']['PlanMigrationDto'];
type VersionInput = components['schemas']['PlanVersionInputDto'];
type CheckDto = components['schemas']['MigrationCheckDto'];

interface Cell {
  mode: EntitlementMode;
  limit: number | null;
}
/** สถานะแก้ไขของแพ็กเกจ 1 คอลัมน์ — ช่องเป็นข้อความตามที่กรอก ('' = ว่าง) */
interface PlanEdit {
  price: string;
  minimum: string;
  annual: string;
  tiers: string;
  vmin: string;
  vmax: string;
  trial: string;
  nameTh: string;
  nameEn: string;
  badge: string;
  web: boolean;
  provisional: boolean;
  cells: Record<string, Cell>;
}

const DAY = 864e5;
const BKK = 7 * 3600e3;
const MONEY_RE = /^\d{1,12}(\.\d{1,2})?$/;
const PCT_RE = /^\d{1,3}(\.\d{1,2})?$/;
const INT_RE = /^\d{1,7}$/;
const CYCLE: Record<EntitlementMode, EntitlementMode> = {
  included: 'addon',
  addon: 'not_available',
  not_available: 'included',
};
/** ต้นแบบ: แจ้งล่วงหน้า 30 / 60 / 90 วัน */
const NOTICE_OPTS = [30, 60, 90];

/** money "280" → "280.00" (เทียบค่าเดิม/ส่ง API) */
const money = (s: string) => decimalFromSatang(satangFromDecimal(s));
const thousands = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** "350.00" → "350" · "297.50" → "297.50" (ต้นแบบ T.num) */
function fmtPrice(dec: string): string {
  const [w, f = '00'] = dec.split('.');
  return /^0*$/.test(f) ? thousands(w!) : `${thousands(w!)}.${f}`;
}
const trimZeros = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

function fmtDate(iso: string, lang: Lang): string {
  const loc = lang === 'th' ? 'th-TH-u-ca-buddhist' : lang === 'zh' ? 'zh-CN' : 'en-GB';
  return new Intl.DateTimeFormat(loc, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Bangkok',
  }).format(new Date(iso));
}

/** วันมีผลของการย้าย = 00:00 เวลาไทยของวันถัดจาก (ตอนนี้ + n วัน) — ≥ n วันเสมอ */
export function migrationDate(days: number, now = Date.now()): string {
  const b = new Date(now + days * DAY + BKK);
  return new Date(
    Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() + 1) - BKK,
  ).toISOString();
}

function editOf(plan: PlanDto, v: VersionDto | null, features: FeatureDto[]): PlanEdit {
  const meta = v?.status === 'draft' && v.planMeta ? v.planMeta : plan;
  const cells: Record<string, Cell> = {};
  for (const f of features)
    cells[f.key] = { mode: f.isBasic ? 'included' : 'not_available', limit: null };
  for (const e of v?.entitlements ?? [])
    cells[e.featureKey] = { mode: e.mode as EntitlementMode, limit: e.limit };
  return {
    price: v?.pricePerVehicleMonthly ? fmtPrice(v.pricePerVehicleMonthly).replace(/,/g, '') : '',
    minimum: v?.minimumMonthly ? fmtPrice(v.minimumMonthly).replace(/,/g, '') : '',
    annual: trimZeros(v?.annualDiscountPct ?? '0'),
    tiers: (v?.volumeTiers ?? [])
      .map((x) => `${x.fromVehicle}:${trimZeros(x.discountPct)}`)
      .join(', '),
    vmin: String(v?.vehicleMin ?? 1),
    vmax: v?.vehicleMax == null ? '' : String(v.vehicleMax),
    trial: String(v?.trialDays ?? 30),
    nameTh: meta.nameTh,
    nameEn: meta.nameEn ?? '',
    badge: meta.badge ?? '',
    web: meta.showOnWeb,
    provisional: v?.provisional ?? false,
    cells,
  };
}

/** ช่องที่ผิดรูปแบบ (key ของป้ายช่อง) — ว่าง = ถูกต้อง */
function badFields(e: PlanEdit): (keyof PlanEdit | `cell.${string}`)[] {
  const out: (keyof PlanEdit | `cell.${string}`)[] = [];
  if (e.price !== '' && !MONEY_RE.test(e.price)) out.push('price');
  if (e.minimum !== '' && !MONEY_RE.test(e.minimum)) out.push('minimum');
  if (!PCT_RE.test(e.annual) || Number(e.annual) > 100) out.push('annual');
  if (parseTiers(e.tiers) === null) out.push('tiers');
  if (!INT_RE.test(e.vmin) || Number(e.vmin) < 1) out.push('vmin');
  if (e.vmax !== '' && (!INT_RE.test(e.vmax) || Number(e.vmax) < Number(e.vmin))) out.push('vmax');
  if (!INT_RE.test(e.trial) || Number(e.trial) > 365) out.push('trial');
  if (!e.nameTh.trim()) out.push('nameTh');
  return out;
}

function parseTiers(s: string): { fromVehicle: number; discountPct: string }[] | null {
  const parts = s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const out: { fromVehicle: number; discountPct: string }[] = [];
  let prev = 1;
  for (const p of parts) {
    const m = /^(\d{1,7})\s*:\s*(\d{1,3}(\.\d{1,2})?)$/.exec(p);
    if (!m || Number(m[1]) <= prev || Number(m[2]) > 100) return null;
    prev = Number(m[1]);
    out.push({ fromVehicle: Number(m[1]), discountPct: money(m[2]!) });
  }
  return out;
}

/** body ของ API (ร่างเวอร์ชัน) — เรียก badFields ก่อนเสมอ */
function toInput(e: PlanEdit): Omit<VersionInput, 'reason'> {
  return {
    pricePerVehicleMonthly: e.price === '' ? null : money(e.price),
    minimumMonthly: e.minimum === '' ? null : money(e.minimum),
    annualDiscountPct: money(e.annual),
    volumeTiers: parseTiers(e.tiers) ?? [],
    vehicleMin: Number(e.vmin),
    vehicleMax: e.vmax === '' ? null : Number(e.vmax),
    trialDays: Number(e.trial),
    provisional: e.provisional,
    entitlements: Object.entries(e.cells)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([featureKey, c]) => ({ featureKey, mode: c.mode, limit: c.limit })),
    planMeta: {
      nameTh: e.nameTh.trim(),
      nameEn: e.nameEn.trim() || null,
      badge: e.badge.trim() || null,
      showOnWeb: e.web,
    },
  };
}

const same = (a: PlanEdit, b: PlanEdit) => {
  if (badFields(a).length || badFields(b).length) return JSON.stringify(a) === JSON.stringify(b);
  return JSON.stringify(toInput(a)) === JSON.stringify(toInput(b));
};

/** เวอร์ชันล่าสุดที่เผยแพร่แล้ว (ฐานของร่างใหม่ — API คัดจากเวอร์ชันเลขสูงสุด) */
const latest = (p: PlanDto) => p.versions.find((v) => v.status !== 'draft') ?? null;

/**
 * หน้า "แพ็กเกจ" (P1-ST4-T03; spec/01 §10.4) — ต้นแบบ TMS Platform Console pg === 'pkg' (แท็บ Feature matrix / เวอร์ชันราคา)
 * แก้: owner (SUPER_ADMIN) · ดู: บทบาทอื่น · ร่างเก็บที่ server (PlanVersion draft) เพื่อให้ "Preview หน้าราคา" อ่าน endpoint
 * เดียวกับหน้าราคาจริง (PLT-108) · "บันทึกเป็นเวอร์ชันใหม่" = เผยแพร่ร่างของแพ็กเกจที่เปลี่ยน (+ ย้ายลูกค้าเดิม — PLT-109)
 *
 * ส่วนที่ต่างจากต้นแบบ [DECISION — lead 28 พ.ย. 2569, ย้อนได้] — spec/12 §3 แถว "Console แพ็กเกจ":
 * - คอลัมน์ตามแพ็กเกจจริง (4 tier ตาม docs/02 §2 — R-06) แทน 3 แพ็กเกจของ plans.js · แถวฟีเจอร์จากแคตตาล็อก (migration 0175/0187)
 * - เซลล์พื้นฐาน (isBasic) ล็อก ✓ (PLT-061) · เซลล์ limit: มี = ช่องตัวเลข (ว่าง = ไม่จำกัด) + ปุ่มสลับ มี/ซื้อเพิ่ม/ไม่มี
 * - หมวด "ราคาและการแสดงผล" ท้ายตาราง (ขั้นต่ำ, ส่วนลดรายปี, ส่วนลดตามจำนวนรถ, ช่วงรถ, trial, ชื่อ, badge, ราคาตั้งต้น) — ต้นแบบมีแค่ราคาต่อรถ
 * - dialog บันทึก: ตัวเลือกแจ้งล่วงหน้ากรองตาม `planMigration.noticeDays` · "ทันที" เมื่อไม่มีแพ็กเกจที่ขึ้นราคา · ข้อความแจ้งลูกค้า ·
 *   สรุปสิ่งที่เปลี่ยน · คำใบ้ "ส่งอีเมล" (banner ในแอปยังไม่มี)
 * - แท็บเวอร์ชันราคา: คลิกแถวเวอร์ชันเดิมที่มีลูกค้า = "ย้ายลูกค้าเดิม" (spec/01 §10.4) · แถวที่รอย้าย = ยกเลิกการย้าย
 */
export function PackagesPage() {
  const { t, lang } = useI18n();
  const text = useProblemText();
  const staff = useStaff();
  const owner = staff.data?.role === 'SUPER_ADMIN';
  const plansQ = useQuery({
    queryKey: ['console', 'plans'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/plans')),
  });
  const featsQ = useQuery({
    queryKey: ['console', 'features'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/features')),
  });
  const migQ = useQuery({
    queryKey: ['console', 'plan-migrations'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/plan-migrations')),
  });
  const setQ = useQuery({
    queryKey: ['console', 'settings'],
    queryFn: () => cunwrap(consoleApi.GET('/v1/platform/settings')),
  });
  const noticeDays = Number(
    setQ.data?.find((s) => s.key === 'planMigration.noticeDays')?.value ?? 30,
  );
  const [tab, setTab] = useState<'matrix' | 'ver'>('matrix');
  const [edits, setEdits] = useState<Record<string, PlanEdit> | null>(null);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  /** pre-check การย้ายต่อแพ็กเกจที่เปลี่ยน (server ตัดสินขึ้นราคา/ลดสิทธิ์ — ฐานเดียวกับตอนย้ายจริง) */
  const [saveOpen, setSaveOpen] = useState<Record<string, CheckDto> | null>(null);
  const [move, setMove] = useState<{ plan: PlanDto; v: VersionDto } | null>(null);
  const [cancelM, setCancelM] = useState<{ plan: PlanDto; m: MigrationDto } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);

  const plans = plansQ.data ?? [];
  const features = featsQ.data ?? [];
  /** ค่าเวอร์ชันที่เผยแพร่ล่าสุด (เทียบเพื่อไฮไลต์เซลล์ที่เปลี่ยน) */
  const base = useMemo(
    () => Object.fromEntries(plans.map((p) => [p.code, editOf(p, latest(p), features)])),
    [plans, features],
  );
  /** ค่าที่เก็บที่ server ตอนนี้ (ร่าง ถ้ามี) */
  const saved = useMemo(
    () => Object.fromEntries(plans.map((p) => [p.code, editOf(p, p.draft ?? latest(p), features)])),
    [plans, features],
  );
  const cur = (code: string) => edits?.[code] ?? saved[code]!;
  const changed = plans.filter((p) => base[p.code] && !same(cur(p.code), base[p.code]!));
  const dirty = changed.length > 0;
  const failed = plansQ.isError || featsQ.isError;
  const ready = plansQ.isSuccess && featsQ.isSuccess && plansQ.data.length > 0;

  const edit = (code: string, fn: (e: PlanEdit) => PlanEdit) => {
    if (!owner) return setToast(t('con.pkg.ownerOnly'));
    const all = edits ?? Object.fromEntries(plans.map((p) => [p.code, cur(p.code)]));
    setEdits({ ...all, [code]: fn(all[code]!) });
  };
  const nameOf = (p: PlanDto) => cur(p.code).nameTh || p.nameTh;

  /** ตรวจรูปแบบทุกแพ็กเกจที่เปลี่ยน → ข้อความผิดแรก */
  const invalid = () => {
    for (const p of plans) {
      const b = badFields(cur(p.code))[0];
      if (b) return t('con.pkg.bad', { plan: nameOf(p), field: t(`con.pkg.f.${b}` as MessageKey) });
    }
    return '';
  };

  /** เก็บร่างของแพ็กเกจที่ค่าบนจอไม่ตรงกับที่ server เก็บ (สร้างร่าง / แก้ร่าง) → คืนร่างล่าสุดต่อแพ็กเกจ */
  async function persist(reason: string, only?: string[]): Promise<Record<string, VersionDto>> {
    const out: Record<string, VersionDto> = {};
    for (const p of plans) {
      if (only && !only.includes(p.code)) continue;
      const e = cur(p.code);
      const needDraft = only ? true : !same(e, saved[p.code]!);
      if (!needDraft) {
        if (p.draft) out[p.code] = p.draft;
        continue;
      }
      const body = { ...toInput(e), reason } as VersionInput;
      out[p.code] = p.draft
        ? await cunwrap(
            consoleApi.PATCH('/v1/platform/plan-versions/{id}', {
              params: {
                path: { id: p.draft.id },
                header: { 'If-Match': `"${p.draft.rowVersion}"` } as never,
              },
              body,
            }),
          )
        : await cunwrap(
            consoleApi.POST('/v1/platform/plans/{code}/versions', {
              params: { path: { code: p.code } },
              body,
            }),
          );
    }
    return out;
  }
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['console', 'plans'] }),
      queryClient.invalidateQueries({ queryKey: ['console', 'plan-migrations'] }),
    ]);

  async function preview() {
    const bad = owner ? invalid() : '';
    if (bad) return setToast(bad);
    // เปิดแท็บก่อน await (กัน pop-up blocker) แล้วค่อยใส่ URL
    const w = window.open('about:blank', '_blank');
    setBusy(true);
    try {
      if (owner && plans.some((p) => !same(cur(p.code), saved[p.code]!))) {
        await persist(t('con.pkg.draftReason'));
        await refresh();
        setEdits(null);
      }
      const r = await cunwrap(consoleApi.POST('/v1/platform/pricing-preview'));
      if (w) w.location.href = r.path;
      else setToast(t('con.pkg.previewBlocked'));
    } catch (e) {
      w?.close();
      setToast(text(e));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    // ร่างที่ server ต่างจากเวอร์ชันที่เผยแพร่ → คืนค่าร่างเป็นค่าที่เผยแพร่ (preview ไม่ค้างค่าที่ยกเลิก)
    const back = plans.filter((p) => p.draft && !same(saved[p.code]!, base[p.code]!));
    setEdits(null);
    if (!back.length) return;
    setBusy(true);
    try {
      setEdits(Object.fromEntries(plans.map((p) => [p.code, base[p.code]!])));
      for (const p of back)
        await cunwrap(
          consoleApi.PATCH('/v1/platform/plan-versions/{id}', {
            params: {
              path: { id: p.draft!.id },
              header: { 'If-Match': `"${p.draft!.rowVersion}"` } as never,
            },
            body: { ...toInput(base[p.code]!), reason: t('con.pkg.draftReason') } as VersionInput,
          }),
        );
      await refresh();
    } catch (e) {
      setToast(text(e));
    } finally {
      setEdits(null);
      setBusy(false);
    }
  }

  /** pre-check ทุกแพ็กเกจที่เปลี่ยน (ค่าบนจอ) — ใช้เลือกตัวเลือก "ทันที" และกันเผยแพร่ครึ่งทาง */
  async function checks(): Promise<Record<string, CheckDto>> {
    const out: Record<string, CheckDto> = {};
    for (const p of changed) {
      const { planMeta: _m, ...body } = toInput(cur(p.code));
      out[p.code] = await cunwrap(
        consoleApi.POST('/v1/platform/plans/{code}/migration-check', {
          params: { path: { code: p.code } },
          body,
        }),
      );
    }
    return out;
  }

  const onSave = async () => {
    if (!owner) return setToast(t('con.pkg.ownerOnly'));
    if (!dirty) return setToast(t('con.pkg.noChange'));
    const bad = invalid();
    if (bad) return setToast(bad);
    setBusy(true);
    try {
      setSaveOpen(await checks());
    } catch (e) {
      setToast(text(e));
    } finally {
      setBusy(false);
    }
  };

  const vLabel = (p: PlanDto) => {
    if (p.draft) return t('con.pkg.verDraft', { v: p.draft.version });
    const v = latest(p);
    return v ? t('con.pkg.ver', { v: v.version, d: fmtDate(v.effectiveFrom, lang) }) : '—';
  };
  const cats = [...new Set(features.map((f) => f.category))];
  const n = plans.length || 3;

  return (
    <>
      <div className="con-title">
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1>{t('con.pkg.title')}</h1>
          <p>{t('con.pkg.sub')}</p>
        </div>
        <button type="button" className="con-act" disabled={busy} onClick={() => void preview()}>
          <Icon n="external-link" s={16} strokeWidth={1.8} />
          {t('con.pkg.preview')}
        </button>
        {dirty && owner && (
          <button type="button" className="con-act" disabled={busy} onClick={() => void discard()}>
            <Icon n="undo-2" s={16} strokeWidth={1.8} />
            {t('con.pkg.discard')}
          </button>
        )}
        <button
          type="button"
          className="con-act con-act--pri"
          style={{ opacity: !owner || !dirty ? 0.5 : 1 }}
          disabled={busy}
          onClick={() => void onSave()}
        >
          <Icon n="save" s={16} strokeWidth={1.8} />
          {t('con.pkg.save')}
        </button>
      </div>

      <div className="pkg-bar">
        {(['matrix', 'ver'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="pkg-pill"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {t(`con.pkg.tab.${k}`)}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        {staff.data && !owner && (
          <span className="pkg-flag">
            <Icon n="lock" s={14} strokeWidth={1.8} />
            {t('con.pkg.ro', { role: t(ROLE_LABEL[staff.data.role]) })}
          </span>
        )}
        {dirty && owner && (
          <span className="pkg-flag" data-testid="pkg-dirty">
            <span className="pkg-flag__dot" />
            {t('con.pkg.dirty')}
          </span>
        )}
      </div>

      {tab === 'matrix' ? (
        <section className="pkg-mx" style={{ ['--n' as string]: n }} data-testid="pkg-matrix">
          <div className="pkg-row pkg-row--head">
            <div className="pkg-head0">{t('con.pkg.featCol')}</div>
            {plans.map((p) => {
              const e = cur(p.code);
              return (
                <div key={p.code} className="pkg-head" data-testid={`pkg-head-${p.code}`}>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <span className="pkg-head__n">{nameOf(p)}</span>
                    <span className="pkg-head__v">{vLabel(p)}</span>
                  </div>
                  <div className="pkg-price">
                    <span className="pkg-price__c">{t('con.pkg.currency')}</span>
                    <input
                      className="pkg-in pkg-in--r"
                      aria-label={`${nameOf(p)} ${t('con.pkg.f.price')}`}
                      value={e.price}
                      disabled={!owner}
                      placeholder={t('con.pkg.contact')}
                      inputMode="decimal"
                      aria-invalid={badFields(e).includes('price')}
                      style={
                        e.price !== base[p.code]?.price ? { background: '#FCF0DC' } : undefined
                      }
                      onChange={(x) =>
                        edit(p.code, (o) => ({
                          ...o,
                          price: x.target.value.replace(/[^\d.]/g, ''),
                        }))
                      }
                    />
                    <span className="pkg-price__u">{t('con.pkg.perVeh')}</span>
                  </div>
                  <label className="pkg-chk">
                    <input
                      type="checkbox"
                      checked={e.web}
                      disabled={!owner}
                      onChange={() => edit(p.code, (o) => ({ ...o, web: !o.web }))}
                    />
                    {t('con.pkg.web')}
                  </label>
                </div>
              );
            })}
          </div>
          {failed && <div className="con-empty">{t('con.loadFailed')}</div>}
          {ready && !plans.length && <div className="con-empty">{t('con.pkg.empty')}</div>}
          {!ready &&
            !failed &&
            Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="pkg-row" aria-hidden="true">
                <div className="pkg-lbl">
                  <span className="con-skel" style={{ width: 180 }} />
                </div>
                {Array.from({ length: n }, (_, j) => (
                  <div key={j} className="pkg-cell">
                    <span className="con-skel" style={{ width: 96 }} />
                  </div>
                ))}
              </div>
            ))}
          {(ready ? cats : []).map((c) => (
            <div key={c}>
              <div className="pkg-cat">{c}</div>
              {features
                .filter((f) => f.category === c)
                .map((f) => (
                  <div key={f.key} className="pkg-row" data-testid={`pkg-row-${f.key}`}>
                    <div className="pkg-lbl">
                      {lang === 'th' ? f.nameTh : (f.nameEn ?? f.nameTh)}
                      {f.isBasic && (
                        <span
                          title={t('con.pkg.basic')}
                          style={{ color: '#59606B', display: 'inline-flex' }}
                        >
                          <Icon n="lock" s={12} strokeWidth={1.8} />
                        </span>
                      )}
                      {/* PLAN §11 ข้อ 2: ยังไม่มีโมดูลจริง — ป้าย con-badge โทน info ชุดเดียวกับหน้าราคา/หน้าแพ็กเกจลูกค้า */}
                      {f.comingSoon && (
                        <span
                          className="con-badge"
                          data-testid={`pkg-soon-${f.key}`}
                          title={t('con.pkg.soonHint')}
                          style={{ background: '#E9F0FA', color: '#2257C4' }}
                        >
                          <Icon n="clock" s={12} strokeWidth={1.8} />
                          {t('con.pkg.soon')}
                        </span>
                      )}
                    </div>
                    {plans.map((p) => (
                      <MatrixCell
                        key={p.code}
                        f={f}
                        c={cur(p.code).cells[f.key]!}
                        orig={base[p.code]?.cells[f.key]}
                        ro={!owner}
                        label={`${nameOf(p)} · ${f.nameTh}`}
                        onChange={(nc) =>
                          edit(p.code, (o) => ({ ...o, cells: { ...o.cells, [f.key]: nc } }))
                        }
                      />
                    ))}
                  </div>
                ))}
            </div>
          ))}
          {ready && (
            <div>
              <div className="pkg-cat">{t('con.pkg.sec')}</div>
              {(
                [
                  ['nameTh', 'text'],
                  ['nameEn', 'text'],
                  ['badge', 'text'],
                  ['minimum', 'decimal'],
                  ['annual', 'decimal'],
                  ['tiers', 'text'],
                  ['vmin', 'numeric'],
                  ['vmax', 'numeric'],
                  ['trial', 'numeric'],
                ] as const
              ).map(([k, im]) => (
                <div key={k} className="pkg-row" data-testid={`pkg-row-${k}`}>
                  <div className="pkg-lbl">{t(`con.pkg.f.${k}`)}</div>
                  {plans.map((p) => {
                    const e = cur(p.code);
                    return (
                      <div
                        key={p.code}
                        className="pkg-cell"
                        data-changed={e[k] !== base[p.code]?.[k]}
                      >
                        <input
                          className="pkg-in pkg-in--c"
                          aria-label={`${nameOf(p)} ${t(`con.pkg.f.${k}`)}`}
                          value={e[k]}
                          disabled={!owner}
                          inputMode={im}
                          aria-invalid={badFields(e).includes(k)}
                          placeholder={
                            k === 'vmax'
                              ? t('con.pkg.unlimited')
                              : k === 'tiers'
                                ? t('con.pkg.ph.tiers')
                                : k === 'minimum' || k === 'badge' || k === 'nameEn'
                                  ? t('con.pkg.ph.none')
                                  : undefined
                          }
                          onChange={(x) => edit(p.code, (o) => ({ ...o, [k]: x.target.value }))}
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
              <div className="pkg-row">
                <div className="pkg-lbl">{t('con.pkg.f.provisional')}</div>
                {plans.map((p) => {
                  const e = cur(p.code);
                  return (
                    <div
                      key={p.code}
                      className="pkg-cell"
                      data-changed={e.provisional !== base[p.code]?.provisional}
                    >
                      <input
                        type="checkbox"
                        aria-label={`${nameOf(p)} ${t('con.pkg.f.provisional')}`}
                        checked={e.provisional}
                        disabled={!owner}
                        style={{ accentColor: '#2257C4' }}
                        onChange={() =>
                          edit(p.code, (o) => ({ ...o, provisional: !o.provisional }))
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      ) : (
        <VersionsTable
          plans={plans}
          migrations={migQ.data ?? []}
          owner={owner}
          onMove={(plan, v) => setMove({ plan, v })}
          onCancel={(plan, m) => setCancelM({ plan, m })}
          onRo={() => setToast(t('con.pkg.ownerOnly'))}
        />
      )}

      {saveOpen && (
        <SaveDialog
          changed={changed}
          base={base}
          cur={cur}
          checks={saveOpen}
          noticeDays={noticeDays}
          onClose={() => setSaveOpen(null)}
          onOk={async (v, reason) => {
            const move = v.mv === 'move';
            const days = Number(v.nd);
            // ตรวจซ้ำทุกแพ็กเกจก่อนเผยแพร่แพ็กเกจแรก (กันค้างครึ่งทาง): มีการย้ายรออยู่ / ต้องแจ้งล่วงหน้าแต่เลือก "ทันที"
            if (move) {
              const fresh = await checks();
              const stop = changed.find((p) => fresh[p.code]!.blocked);
              if (stop)
                throw new UserFacingError(t('con.pkg.blocked', { plan: cur(stop.code).nameTh }));
              const need = changed.find((p) => fresh[p.code]!.noticeRequired);
              if (need && days < fresh[need.code]!.noticeDays)
                throw new UserFacingError(
                  t('con.pkg.needNotice', {
                    plan: cur(need.code).nameTh,
                    n: fresh[need.code]!.noticeDays,
                  }),
                );
            }
            const drafts = await persist(
              reason,
              changed.map((p) => p.code),
            );
            let moved = false;
            for (const p of changed) {
              const d = drafts[p.code]!;
              // เผยแพร่ + ย้ายลูกค้าเดิมในธุรกรรมเดียว (server ตรวจแจ้งล่วงหน้าอีกชั้น — ไม่ผ่าน = ไม่เผยแพร่)
              const pub = await cunwrap(
                consoleApi.POST('/v1/platform/plan-versions/{id}/publish', {
                  params: {
                    path: { id: d.id },
                    header: { 'If-Match': `"${d.rowVersion}"` } as never,
                  },
                  body: {
                    reason,
                    ...(move
                      ? {
                          migrateExisting: {
                            ...(days > 0 ? { effectiveFrom: migrationDate(days) } : {}),
                            ...(v.msg?.trim() ? { message: v.msg.trim() } : {}),
                          },
                        }
                      : {}),
                  },
                }),
              );
              moved ||= pub.migrations.length > 0;
            }
            setEdits(null);
            setSaveOpen(null);
            await refresh();
            const s = t('con.pkg.toastSaved');
            setToast(
              move && moved
                ? days > 0
                  ? t('con.pkg.toastMoved', { s, n: v.nd ?? '' })
                  : t('con.pkg.toastMovedNow', { s })
                : s,
            );
          }}
        />
      )}
      {move && (
        <MoveDialog
          {...move}
          to={move.plan.current!}
          noticeDays={noticeDays}
          onClose={() => setMove(null)}
          onDone={async () => {
            const { plan, v } = move;
            setMove(null);
            await refresh();
            setToast(
              t('con.pkg.toastMove', {
                plan: plan.nameTh,
                from: v.version,
                to: plan.current!.version,
              }),
            );
          }}
        />
      )}
      {cancelM && (
        <ActionDialog
          title={t('con.pkg.cancelT', {
            plan: cancelM.plan.nameTh,
            from: cancelM.m.fromVersion,
            to: cancelM.m.toVersion,
          })}
          desc={t('con.pkg.cancelD', { d: fmtDate(cancelM.m.effectiveFrom, lang) })}
          okL={t('con.pkg.cancelOk')}
          danger
          onClose={() => setCancelM(null)}
          onOk={async (_v, reason) => {
            await cunwrap(
              consoleApi.POST('/v1/platform/plan-migrations/{id}/cancel', {
                params: { path: { id: cancelM.m.id } },
                body: { reason },
              }),
            );
            setCancelM(null);
            await refresh();
            setToast(t('con.pkg.toastCancel'));
          }}
        />
      )}
      {toast && (
        <div className="con-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}

/** เซลล์ matrix: boolean = ปุ่มสลับ มี/ซื้อเพิ่ม/ไม่มี · limit/metered ที่ "มี" = ช่องตัวเลข (ว่าง = ไม่จำกัด) + ปุ่มสลับ */
function MatrixCell({
  f,
  c,
  orig,
  ro,
  label,
  onChange,
}: {
  f: FeatureDto;
  c: Cell;
  orig?: Cell;
  ro: boolean;
  label: string;
  onChange: (c: Cell) => void;
}) {
  const { t } = useI18n();
  const changed = !!orig && (orig.mode !== c.mode || orig.limit !== c.limit);
  const numeric = f.type !== 'boolean' && c.mode === 'included';
  const next = () => onChange({ mode: CYCLE[c.mode], limit: c.limit });
  const icon = { included: 'check', addon: 'plus', not_available: 'minus' }[c.mode];
  const l = {
    included: t('con.pkg.yes'),
    addon: t('con.pkg.addon'),
    not_available: t('con.pkg.no'),
  }[c.mode];
  return (
    <div className="pkg-cell" data-changed={changed}>
      {numeric ? (
        <>
          <input
            className="pkg-in pkg-in--c"
            aria-label={label}
            value={c.limit === null ? '' : String(c.limit)}
            placeholder={t('con.pkg.unlimited')}
            inputMode="numeric"
            disabled={ro}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 9);
              onChange({ mode: 'included', limit: v === '' ? null : Number(v) });
            }}
          />
          {!f.isBasic && (
            <button
              type="button"
              className="pkg-cyc"
              title={t('con.pkg.cyc')}
              aria-label={`${label} · ${t('con.pkg.cyc')}`}
              disabled={ro}
              onClick={next}
            >
              <Icon n="repeat" s={14} strokeWidth={1.8} />
            </button>
          )}
        </>
      ) : (
        <button
          type="button"
          className="pkg-tog"
          data-mode={c.mode}
          aria-label={`${label} · ${l}`}
          title={f.isBasic ? t('con.pkg.basic') : t('con.pkg.cyc')}
          disabled={ro || f.isBasic}
          onClick={next}
        >
          <Icon n={f.isBasic ? 'lock' : icon} s={14} strokeWidth={1.8} />
          {l}
        </button>
      )}
    </div>
  );
}

function SaveDialog({
  changed,
  base,
  cur,
  checks,
  noticeDays,
  onClose,
  onOk,
}: {
  changed: PlanDto[];
  base: Record<string, PlanEdit>;
  cur: (code: string) => PlanEdit;
  checks: Record<string, CheckDto>;
  noticeDays: number;
  onClose: () => void;
  onOk: (v: Record<string, string>, reason: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const nextV = (p: PlanDto) => p.draft?.version ?? (p.versions[0]?.version ?? 0) + 1;
  const up = changed.filter((p) => checks[p.code]?.noticeRequired);
  const blocked = changed.filter((p) => checks[p.code]?.blocked);
  const opts = [...new Set([...NOTICE_OPTS.filter((d) => d >= noticeDays), noticeDays])].sort(
    (a, b) => a - b,
  );
  const ndOpts = [
    ...(up.length ? [] : [{ v: '0', l: t('con.pkg.nd0') }]),
    ...opts.map((d) => ({ v: String(d), l: t('con.pkg.nd', { n: d }) })),
  ];
  const fields = (v: Record<string, string>): Field[] => [
    {
      k: 'mv',
      l: 'con.pkg.f.mv',
      type: 'sel',
      opts: [
        { v: 'keep', l: t('con.pkg.mv.keep') },
        { v: 'move', l: t('con.pkg.mv.move') },
      ],
    },
    ...(v.mv === 'move'
      ? ([
          {
            k: 'nd',
            l: 'con.pkg.f.nd',
            type: 'sel',
            opts: ndOpts,
            hint: t('con.pkg.ndHint', { n: noticeDays }),
          },
          { k: 'msg', l: 'con.pkg.f.msg', type: 'in' },
        ] as Field[])
      : []),
  ];
  const baht = (s: string) =>
    s === '' ? t('con.pkg.agreed') : t('con.pkg.baht', { n: fmtPrice(money(s)) });
  const diff = changed.map((p) => {
    const a = base[p.code]!;
    const b = cur(p.code);
    const cells = Object.keys(b.cells).filter(
      (k) => a.cells[k]?.mode !== b.cells[k]!.mode || a.cells[k]?.limit !== b.cells[k]!.limit,
    ).length;
    const other = (
      [
        'minimum',
        'annual',
        'tiers',
        'vmin',
        'vmax',
        'trial',
        'nameTh',
        'nameEn',
        'badge',
        'web',
        'provisional',
      ] as const
    ).some((k) => a[k] !== b[k]);
    const list = [
      ...(a.price !== b.price
        ? [t('con.pkg.diffPrice', { a: baht(a.price), b: baht(b.price) })]
        : []),
      ...(cells ? [t('con.pkg.diffCells', { n: cells })] : []),
      ...(other ? [t('con.pkg.diffMeta')] : []),
    ];
    return t('con.pkg.diffLine', { plan: b.nameTh, v: nextV(p), list: list.join(' · ') });
  });
  const ndInit = ndOpts.some((o) => o.v === '60') ? '60' : ndOpts[0]!.v;
  return (
    <ActionDialog
      title={t('con.pkg.saveT')}
      desc={t('con.pkg.saveD')}
      warn={
        up.length
          ? t('con.pkg.increase', {
              plans: up.map((p) => cur(p.code).nameTh).join(', '),
              n: noticeDays,
            })
          : undefined
      }
      fields={fields}
      init={{ mv: 'keep', nd: ndInit, msg: '' }}
      check={(v) =>
        v.mv === 'move' && blocked.length
          ? t('con.pkg.blocked', { plan: blocked.map((p) => cur(p.code).nameTh).join(', ') })
          : ''
      }
      okL={
        changed.length === 1
          ? t('con.pkg.okVer', { v: `v${nextV(changed[0]!)}` })
          : t('con.pkg.save')
      }
      extra={
        <div className="pkg-diff" data-testid="pkg-diff">
          {diff.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
      }
      onClose={onClose}
      onOk={onOk}
    />
  );
}

function MoveDialog({
  plan,
  v,
  to,
  noticeDays,
  onClose,
  onDone,
}: {
  plan: PlanDto;
  v: VersionDto;
  to: VersionDto;
  noticeDays: number;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  // ตัวตัดสินเดียวกับ server (ขึ้นราคา/ลดสิทธิ์ ตามรอบบิลของลูกค้าจริง) — ยังโหลดไม่เสร็จ = ถือว่าต้องแจ้งล่วงหน้า
  const chk = useQuery({
    queryKey: ['console', 'migration-check', to.id, v.id],
    queryFn: () =>
      cunwrap(
        consoleApi.POST('/v1/platform/plans/{code}/migration-check', {
          params: { path: { code: plan.code } },
          body: { versionId: to.id, fromVersionIds: [v.id] },
        }),
      ),
  });
  const up = chk.data ? chk.data.noticeRequired : true;
  const opts = [...new Set([...NOTICE_OPTS.filter((d) => d >= noticeDays), noticeDays])].sort(
    (a, b) => a - b,
  );
  const ndOpts = [
    ...(up ? [] : [{ v: '0', l: t('con.pkg.nd0') }]),
    ...opts.map((d) => ({ v: String(d), l: t('con.pkg.nd', { n: d }) })),
  ];
  return (
    <ActionDialog
      title={t('con.pkg.moveT', { plan: plan.nameTh, from: v.version, to: to.version })}
      desc={t('con.pkg.moveD', { n: v.subscribers, to: to.version })}
      warn={up ? t('con.pkg.increase', { plans: plan.nameTh, n: noticeDays }) : undefined}
      fields={[
        {
          k: 'nd',
          l: 'con.pkg.f.nd',
          type: 'sel',
          opts: ndOpts,
          hint: t('con.pkg.ndHint', { n: noticeDays }),
        },
        { k: 'msg', l: 'con.pkg.f.msg', type: 'in' },
      ]}
      init={{ nd: ndOpts.some((o) => o.v === '60') ? '60' : ndOpts[0]!.v, msg: '' }}
      okL={t('con.pkg.moveOk')}
      check={() => (chk.data?.blocked ? t('con.pkg.blocked', { plan: plan.nameTh }) : '')}
      onClose={onClose}
      onOk={async (x, reason) => {
        const days = Number(x.nd);
        await cunwrap(
          consoleApi.POST('/v1/platform/plan-versions/{id}/migrations', {
            params: { path: { id: to.id } },
            body: {
              fromVersionIds: [v.id],
              ...(days > 0 ? { effectiveFrom: migrationDate(days) } : {}),
              ...(x.msg?.trim() ? { message: x.msg.trim() } : {}),
              reason,
            },
          }),
        );
        await onDone();
      }}
    />
  );
}

const TONE = {
  ok: { c: '#17733F', bg: '#E7F3EC', i: 'circle-check' },
  info: { c: '#2257C4', bg: '#E9F0FA', i: 'info' },
  warn: { c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' },
  off: { c: '#59606B', bg: '#EEF0EC', i: 'circle' },
};

/** แท็บ "เวอร์ชันราคา" (ต้นแบบ pkTab === 'ver') — แพ็กเกจ · เวอร์ชัน · ราคา / รถ · ลูกค้าในเวอร์ชันนี้ · สถานะ */
function VersionsTable({
  plans,
  migrations,
  owner,
  onMove,
  onCancel,
  onRo,
}: {
  plans: PlanDto[];
  migrations: MigrationDto[];
  owner: boolean;
  onMove: (p: PlanDto, v: VersionDto) => void;
  onCancel: (p: PlanDto, m: MigrationDto) => void;
  onRo: () => void;
}) {
  const { t, lang } = useI18n();
  const now = Date.now();
  const rows = plans.flatMap((p) =>
    p.versions.map((v) => {
      const pending = migrations.find((m) => m.fromVersionId === v.id && m.status === 'scheduled');
      const done = migrations.some((m) => m.fromVersionId === v.id && m.status === 'executed');
      const isCur = p.current?.id === v.id;
      const [tone, label] =
        v.status === 'draft'
          ? (['warn', t('con.pkg.st.draft')] as const)
          : isCur
            ? (['info', t('con.pkg.st.current')] as const)
            : new Date(v.effectiveFrom).getTime() > now
              ? (['info', t('con.pkg.st.future', { d: fmtDate(v.effectiveFrom, lang) })] as const)
              : pending
                ? ([
                    'warn',
                    t('con.pkg.st.moving', { d: fmtDate(pending.effectiveFrom, lang) }),
                  ] as const)
                : v.subscribers > 0
                  ? (['ok', t('con.pkg.st.kept')] as const)
                  : done
                    ? (['off', t('con.pkg.st.moved')] as const)
                    : (['off', t('con.pkg.st.retired')] as const);
      const movable =
        !isCur &&
        v.status === 'published' &&
        v.subscribers > 0 &&
        !!p.current &&
        p.current.version > v.version;
      const open = pending
        ? () => (owner ? onCancel(p, pending) : onRo())
        : movable
          ? () => (owner ? onMove(p, v) : onRo())
          : undefined;
      return { p, v, tone, label, open };
    }),
  );
  return (
    <section className="con-card">
      <div className="pkg-note">
        <Icon n="info" s={16} strokeWidth={1.8} style={{ color: '#59606B', flexShrink: 0 }} />
        {t('con.pkg.verNote')}
      </div>
      <table className="con-tbl" data-testid="pkg-versions">
        <thead>
          <tr>
            <th>{t('con.pkg.col.plan')}</th>
            <th>{t('con.pkg.col.ver')}</th>
            <th>{t('con.pkg.col.price')}</th>
            <th>{t('con.pkg.col.subs')}</th>
            <th>{t('con.pkg.col.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ p, v, tone, label, open }) => {
            const tn = TONE[tone];
            return (
              <tr
                key={v.id}
                style={{ cursor: open ? 'pointer' : 'default' }}
                onClick={open}
                data-testid={`pkg-ver-${p.code}-${v.version}`}
              >
                <td style={{ fontWeight: 500 }}>{p.nameTh}</td>
                <td>
                  {v.status === 'draft'
                    ? t('con.pkg.verDraft', { v: v.version })
                    : t('con.pkg.ver', { v: v.version, d: fmtDate(v.effectiveFrom, lang) })}
                </td>
                <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {v.pricePerVehicleMonthly
                    ? t('con.pkg.baht', { n: fmtPrice(v.pricePerVehicleMonthly) })
                    : t('con.pkg.agreed')}
                </td>
                <td>{t('con.pkg.subs', { n: v.subscribers })}</td>
                <td>
                  <span className="con-badge" style={{ background: tn.bg, color: tn.c }}>
                    <Icon n={tn.i} s={12} strokeWidth={1.8} />
                    {label}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
