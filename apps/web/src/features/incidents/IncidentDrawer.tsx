import { Badge, Drawer, DrawerFooterButtons, EmptyState, Icon, statusOf } from '@tms/ui';
import { formatDate, formatMoney, type T, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useMe } from '../../shell/AppShell';
import { KvSection, Step } from '../erp/ErpDrawer';
import { HistoryTab } from '../master/HistoryTab';
import { openDocFile } from '../vehicles/useVehicleDocs';
import { vehPlate } from '../vehicles/useVehicles';
import type { ClaimAct } from './IncidentDialogs';
import {
  claimStKey,
  claimTypeKey,
  faultKey,
  sevKey,
  sourceKey,
  stageKey,
  typeKey,
  type Incident,
} from './useIncidents';

/** วันที่ (ต้นแบบ dt()) จากเวลา ISO / YYYY-MM-DD */
export function useAccDate() {
  const { lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  return (iso: string | null) =>
    iso ? formatDate(new Date(iso.length === 10 ? `${iso}T00:00:00` : iso), lang, ys) : '—';
}

/** เวลา HH:mm (ต้นแบบ "14:20 น.") */
export function useAccTime() {
  return (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
}

/** บรรทัดสองของคอลัมน์ "เหตุการณ์ / คู่กรณี": คู่กรณี … หรือคำอธิบาย (ต้นแบบ specAcc party) */
export function partyText(t: T, i: Incident): string {
  return i.thirdParty ? t('acc.partyOf', { n: i.thirdParty.name }) : i.description;
}

export function AccBadge({ i }: { i: Incident }) {
  const { t } = useI18n();
  const l = t(stageKey(i.stage));
  const b = statusOf(l);
  return <Badge label={l} tone={b.tone} icon={b.icon} />;
}

const TONE_COLOR = {
  ok: '#17733F',
  warn: '#8F5500',
  err: '#B3322A',
  info: '#2257C4',
  off: '#3B424C',
};

/** สถานะเคลมในการ์ด — ต้นแบบ: จุด + ข้อความสี (ไม่มีพื้น) */
function ClaimBadge({ s }: { s: Incident['claim']['status'] }) {
  const { t } = useI18n();
  const l = t(claimStKey(s));
  const c = TONE_COLOR[statusOf(l).tone as keyof typeof TONE_COLOR] ?? TONE_COLOR.off;
  return (
    <span
      data-testid="acc-claim-status"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        color: c,
        fontSize: 13,
        fontWeight: 500,
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: 999, background: c }} />
      {l}
    </span>
  );
}

const pill = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  border: '1px solid #9DB6E3',
  borderRadius: 999,
  background: '#FFFFFF',
  color: '#2257C4',
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
} as const;

/** ขั้นของเคส (ต้นแบบ ST: แจ้งเหตุ · ยื่นเคลม · ประกันอนุมัติ · ซ่อม · ปิด) */
const STEP_AT: Record<Incident['stage'], number> = {
  REPORTED: 0,
  CLAIM_FILED: 1,
  INSURER_APPROVED: 2,
  REPAIRING: 3,
  CLOSED: 4,
};

/**
 * drawer เคสอุบัติเหตุ (ต้นแบบ TMS v4 vPanel kind `acc`): หัว "อุบัติเหตุ · ที่มา: {ที่มา}" + เลขเคส + ป้ายขั้น · คนขับ · WO ·
 * แท็บ สรุป (ข้อมูล · เคลมประกัน · ขั้นตอนเคส) / เอกสารแนบ / กิจกรรม · footer ยอดเคลม + ปุ่มตามสถานะ
 * เคลมเดียวต่อเคส (docs/01 §3.8) → ไม่มี "ยื่นเคลมเพิ่ม"/เลข CLM แยก · "หักคนขับ" → "ส่วนที่เราจ่ายเอง" [DECISION spec/12 §3]
 */
export function IncidentDrawer({
  i,
  tab,
  onTab,
  canWrite,
  busy,
  onClose,
  onClaim,
  onClaimAct,
  onSummary,
  onWo,
  onVehicle,
}: {
  i: Incident;
  tab: string;
  onTab: (k: string) => void;
  canWrite: boolean;
  busy: boolean;
  onClose: () => void;
  onClaim: () => void;
  onClaimAct: (a: ClaimAct) => void;
  onSummary: () => void;
  onWo: (id: string) => void;
  onVehicle: () => void;
}) {
  const { t } = useI18n();
  const dt = useAccDate();
  const tm = useAccTime();
  const has = (a: Incident['actions'][number]) => canWrite && i.actions.includes(a);
  const c = i.claim;
  const wo = i.workOrders[0] ?? null;
  const closed = i.status === 'CLOSED';
  const baht = (v: string | null) => t('acc.baht', { n: formatMoney(v ?? '0') });

  const kv: { k: string; v: string }[] = [
    { k: t('acc.kv.src'), v: t(sourceKey(i.source)) },
    { k: t('acc.kv.at'), v: `${dt(i.occurredAt)} ${t('acc.time', { t: tm(i.occurredAt) })}` },
    { k: t('acc.kv.loc'), v: i.locationText },
    {
      k: t('acc.kv.type'),
      v: [t(typeKey(i.incidentType)), i.severity ? t(sevKey(i.severity)) : null]
        .filter(Boolean)
        .join(' · '),
    },
    { k: t('acc.kv.car'), v: vehPlate(t, i.vehicle) },
    { k: t('acc.kv.drv'), v: i.driver?.name ?? '—' },
    { k: t('acc.kv.trip'), v: i.trip?.label ?? '—' },
    {
      k: t('acc.kv.party'),
      v: i.thirdParty
        ? [[i.thirdParty.name, i.thirdParty.plate].filter(Boolean).join(' '), i.thirdParty.insurer]
            .filter(Boolean)
            .join(' · ')
        : t('acc.none'),
    },
    {
      k: t('acc.kv.police'),
      v: [i.policeStation, i.policeReportNo].filter(Boolean).join(' ') || '—',
    },
    { k: t('acc.kv.fault'), v: i.atFault ? t(faultKey(i.atFault)) : t('acc.fault.none') },
    {
      k: t('acc.kv.own'),
      v: i.ownExpenseAmount ? formatMoney(i.ownExpenseAmount) : t('acc.noOwn'),
    },
    { k: t('acc.kv.wo'), v: i.workOrders.map((w) => w.woNo).join(', ') || '—' },
    ...(i.closeNote ? [{ k: t('acc.kv.note'), v: i.closeNote }] : []),
  ];

  // ปุ่มของเคลม (ต้นแบบ claimAct: ยื่นแล้ว → ประกันอนุมัติ/ปฏิเสธ · ประกันอนุมัติ → รับเงินแล้ว)
  const claimActs: [string, ClaimAct][] = [
    ...(has('claim_approve') ? ([[t('acc.act.appr'), 'appr']] as [string, ClaimAct][]) : []),
    ...(has('claim_reject') ? ([[t('acc.act.rej'), 'rej']] as [string, ClaimAct][]) : []),
    ...(has('claim_pay') ? ([[t('acc.act.got'), 'got']] as [string, ClaimAct][]) : []),
  ];
  const claimLine2 =
    c.status === 'APPROVED'
      ? t('acc.cl.appr', { n: formatMoney(c.approvedAmount ?? '0') })
      : c.status === 'PAID'
        ? t('acc.cl.paid', { n: formatMoney(c.paidAmount ?? '0'), d: dt(c.paidOn) })
        : c.status === 'REJECTED'
          ? t('acc.cl.why', { r: c.rejectedReason ?? '' })
          : t('acc.cl.ded', { n: formatMoney(c.deductibleAmount ?? '0') });

  const at = STEP_AT[i.stage];
  const ok = t('bill.step.done');
  const wait = t('bill.step.pending');
  const skip = t('bill.step.skip');
  const steps = (
    ['REPORTED', 'CLAIM_FILED', 'INSURER_APPROVED', 'REPAIRING', 'CLOSED'] as const
  ).map((s, k) => ({
    title: t(stageKey(s)),
    state: k < at ? ok : k === at ? (s === 'CLOSED' ? ok : wait) : skip,
    at:
      k > at
        ? null
        : s === 'REPORTED'
          ? dt(i.occurredAt)
          : s === 'CLAIM_FILED'
            ? c.filedOn
              ? dt(c.filedOn)
              : null
            : s === 'CLOSED'
              ? dt(i.closedAt)
              : null,
  }));

  // footer (ต้นแบบ ft): ปิด → รับเงินเคลมแล้ว · มีเคลม → ยอดเรียกร้องรวม · ยังไม่ยื่น
  const woBtn = wo ? [{ label: t('acc.act.wo', { no: wo.woNo }), onClick: () => onWo(wo.id) }] : [];
  let ftLabel: string;
  let ftValue: string;
  let secondary: { label: string; onClick: () => void }[];
  let primary: { label: string; icon: string; onClick: () => void } | null = null;
  if (closed) {
    ftLabel = t('acc.ft.got');
    ftValue = baht(c.paidAmount);
    secondary = woBtn;
  } else if (c.status !== 'NONE') {
    ftLabel = t('acc.ft.amt');
    ftValue = baht(c.claimAmount);
    secondary = woBtn;
    if (has('summarize'))
      primary = { label: t('acc.act.sum'), icon: 'clipboard-check', onClick: onSummary };
  } else {
    // ต้นแบบ ft('ยังไม่ยื่นเคลม', '') — ไม่แสดงข้อความ/ยอดซ้ายของ footer เมื่อไม่มียอด
    ftLabel = '';
    ftValue = '';
    secondary = has('summarize') ? [{ label: t('acc.act.sum'), onClick: onSummary }] : [];
    secondary = [...woBtn, ...secondary];
    if (has('file_claim'))
      primary = { label: t('acc.act.claim'), icon: 'file-plus', onClick: onClaim };
  }

  const files = [
    ...i.photos.map((p, n) => ({
      f: p,
      n: p.filename ?? t('acc.photoN', { n: n + 1 }),
      s: t('acc.photoS'),
      i: 'image',
    })),
    ...(i.policeReport
      ? [
          {
            f: i.policeReport,
            n: i.policeReport.filename ?? t('acc.policeDoc'),
            s: t('acc.policeDoc'),
            i: 'file-text',
          },
        ]
      : []),
    ...c.documents.map((d) => ({
      f: d,
      n: d.filename ?? t('acc.claimDoc'),
      s: t('acc.claimDoc'),
      i: 'file-text',
    })),
  ];
  const size = (b: number) =>
    b >= 1024 * 1024
      ? `${(b / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1024))} KB`;
  const ext = (m: string) => (m === 'application/pdf' ? 'PDF' : m.split('/')[1]!.toUpperCase());

  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('acc.kind', { src: t(sourceKey(i.source)) })}
      title={i.incidentNo}
      badge={<AccBadge i={i} />}
      subtitle={[i.driver?.name, wo?.woNo].filter(Boolean).join(' · ') || undefined}
      menu={[{ label: t('wo.act.vehicle'), icon: 'truck', onClick: onVehicle }]}
      tabs={[
        { key: 'sum', label: t('acc.tab.sum') },
        { key: 'docs', label: t('acc.tab.docs') },
        { key: 'log', label: t('acc.tab.log') },
      ]}
      tab={tab}
      onTab={onTab}
      labels={{ close: t('drawer.close'), more: t('drawer.more') }}
      footer={
        <>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            {ftLabel && (
              <span style={{ fontSize: 12.5, fontWeight: 500, color: '#59606B' }}>{ftLabel}</span>
            )}
            {ftValue && (
              <span
                className="tms-num"
                style={{ fontSize: 20, fontWeight: 600, whiteSpace: 'nowrap' }}
              >
                {ftValue}
              </span>
            )}
          </div>
          <span style={{ flex: 1 }} />
          <DrawerFooterButtons
            secondary={secondary}
            {...(primary ? { primary: { ...primary, disabled: busy } } : {})}
          />
        </>
      }
    >
      {tab === 'sum' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          <KvSection items={kv} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{t('acc.claims')}</h3>
              {has('file_claim') && (
                <button type="button" style={pill} onClick={onClaim}>
                  <Icon n="file-plus" s={16} />
                  {t('acc.act.claim')}
                </button>
              )}
            </div>
            {c.status === 'NONE' ? (
              <span style={{ color: '#3B424C' }}>{t('acc.noClaim')}</span>
            ) : (
              <div
                data-testid="acc-claim"
                style={{
                  background: '#F7F8F5',
                  border: '1px solid #E4E6E0',
                  borderRadius: 12,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 4 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {c.claimType && (
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: '#ECEDEA',
                          color: '#3B424C',
                        }}
                      >
                        {t(claimTypeKey(c.claimType))}
                      </span>
                    )}
                    <span className="tms-num" style={{ marginLeft: 'auto', fontWeight: 600 }}>
                      {baht(c.claimAmount)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ flex: 1, minWidth: 0 }}>{c.insurer}</span>
                    <ClaimBadge s={c.status} />
                  </div>
                  <span style={{ fontSize: 12.5, color: '#59606B' }}>
                    {t('acc.cl.sub', {
                      pol: c.policyNo ?? '—',
                      no: c.claimNo ?? t('acc.cl.waitNo'),
                      d: dt(c.filedOn),
                    })}
                  </span>
                  <span style={{ fontSize: 12.5, color: '#3B424C' }}>{claimLine2}</span>
                  {claimActs.length > 0 && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                      {claimActs.map(([l, a]) => (
                        <button key={a} type="button" style={pill} onClick={() => onClaimAct(a)}>
                          {l}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            <div
              style={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 8 }}
            >
              {(
                [
                  [t('acc.sum.amt'), c.claimAmount],
                  [t('acc.sum.appr'), c.approvedAmount],
                  [t('acc.sum.got'), c.paidAmount],
                ] as const
              ).map(([k, v]) => (
                <div
                  key={k}
                  style={{
                    border: '1px solid #E4E6E0',
                    borderRadius: 10,
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <span style={{ fontSize: 12.5, color: '#59606B' }}>{k}</span>
                  <span className="tms-num" style={{ fontWeight: 600 }}>
                    {baht(v)}
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600 }}>{t('acc.steps')}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {steps.map((s) => (
                <Step key={s.title} title={s.title} state={s.state} at={s.at} />
              ))}
            </div>
          </div>
        </div>
      )}
      {tab === 'docs' &&
        (files.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {files.map((d) => (
              <div
                key={d.f.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 12,
                  border: '1px solid #D9DCD4',
                  borderRadius: 8,
                }}
              >
                <Icon n={d.i} s={18} style={{ color: '#59606B' }} />
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                  <span className="tms-ellipsis">{d.n}</span>
                  <span style={{ fontSize: 12, color: '#3B424C' }}>
                    {d.s} · {ext(d.f.mime)} · {size(d.f.bytes)}
                  </span>
                </div>
                <button
                  type="button"
                  className="tms-drawer__iconbtn"
                  title={t('acc.download')}
                  aria-label={t('acc.download')}
                  onClick={() => void openDocFile(d.f.id)}
                >
                  <Icon n="download" s={18} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState icon="paperclip" title={t('acc.noFiles')} description="" />
        ))}
      {tab === 'log' && (
        <HistoryTab
          path="/v1/incidents/{id}/history"
          id={i.id}
          fieldLabel={(k) => k}
          describe={(r) => {
            const act = r.action.split('.').pop() ?? '';
            const key = `acc.hist.${act}` as MessageKey;
            const tone = act === 'claim_reject' ? ('off' as const) : ('ok' as const);
            return r.entityType === 'incident'
              ? { title: t(key), tone, icon: tone === 'ok' ? 'check' : 'ban' }
              : undefined;
          }}
        />
      )}
    </Drawer>
  );
}
