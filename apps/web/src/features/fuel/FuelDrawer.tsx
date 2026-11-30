import {
  ActivityTimeline,
  Badge,
  Drawer,
  DrawerFooterButtons,
  EmptyState,
  Icon,
  KeyValues,
  ReasonDialog,
  statusOf,
  type TimelineItem,
} from '@tms/ui';
import { useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDateTime, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { problemText } from '../master/problems';
import { bangkokToday, money, useDateText } from '../rate-cards/rateFormat';
import { vehPlate } from '../vehicles/useVehicles';
import {
  fuelErrorText,
  kmText,
  litersText,
  lowPct,
  shownSource,
  sourceLabel,
  statusLabel,
  typeLabel,
  vendorText,
} from './fuel';
import { useFuelDecision, useFuelLog, type FuelLog } from './useFuelLogs';

const SEC: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  paddingBottom: 20,
  borderBottom: '1px solid #E4E6E0',
};
const SEC_T: CSSProperties = { fontSize: 12.5, fontWeight: 600, color: '#3B424C' };
const WARN: CSSProperties = {
  background: '#FCF0DC',
  borderRadius: 8,
  padding: '10px 14px',
  display: 'flex',
  gap: 8,
};

/**
 * drawer บันทึกน้ำมัน/ค่าใช้จ่าย (ต้นแบบ TMS v4 vPanelF 'fx'): แท็บ รายละเอียด / ใบเสร็จ / บันทึกระบบ ·
 * ข้อมูล (วันที่ ทะเบียน คนขับ ปั๊ม ลิตร เลขไมล์ ที่มา ใบเสร็จ) + ยอดเงิน (บาท/ลิตร · รวม · กม./ลิตร รอบนี้) + คำเตือน กม./ลิตร ต่ำ
 * ปุ่มท้าย: รอตรวจ = "แจ้งผิดปกติ" + "ดูโปรไฟล์รถ" + "ตรวจแล้ว" · ตัดสินแล้ว = "ดูโปรไฟล์รถ"
 * ส่วนที่ประกอบเพิ่ม [DECISION spec/12 §3 แถว P2D-ST5-T06]: ตรวจแล้ว/แจ้งผิดปกติ ต้องมีเหตุผล (ReasonDialog) ·
 * ผู้บันทึกเห็นปุ่มตรวจแบบปิด · คำเตือนผิดปกติอื่นที่ระบบตรวจพบ + เหตุผลที่แจ้งผิดปกติ ใช้กล่องเตือนเดียวกับต้นแบบ
 */
export function FuelDrawer({
  id,
  canApprove,
  onClose,
  onToast,
}: {
  id: string;
  canApprove: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const { t } = useI18n();
  const q = useFuelLog(id);
  const [tab, setTab] = useState('sum');
  const labels = { close: t('drawer.close'), more: t('drawer.more') };
  const tabs = [
    { key: 'sum', label: t('fuel.tab.sum') },
    { key: 'docs', label: t('fuel.tab.docs') },
    { key: 'log', label: t('fuel.tab.log') },
  ];
  const x = q.data;
  if (!x)
    return (
      <Drawer
        open
        onClose={onClose}
        kind={t('fuel.kind')}
        title={q.isError ? '—' : '…'}
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
      >
        {q.isError ? (
          <EmptyState
            icon="circle-alert"
            title={t('fuel.loadError')}
            description={problemText(q.error, t) ?? ''}
          />
        ) : (
          <EmptyState icon="loader" title={t('table.loading')} />
        )}
      </Drawer>
    );
  return (
    <Loaded
      key={`${x.id}:${x.version}`}
      x={x}
      tab={tab}
      setTab={setTab}
      tabs={tabs}
      labels={labels}
      canApprove={canApprove}
      onClose={onClose}
      onToast={onToast}
      refetch={() => void q.refetch()}
    />
  );
}

function Loaded({
  x,
  tab,
  setTab,
  tabs,
  labels,
  canApprove,
  onClose,
  onToast,
  refetch,
}: {
  x: FuelLog;
  tab: string;
  setTab: (k: string) => void;
  tabs: { key: string; label: string }[];
  labels: { close: string; more: string };
  canApprove: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
  refetch: () => void;
}) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const dateText = useDateText();
  const decide = useFuelDecision();
  const [ask, setAsk] = useState<'approve' | 'reject' | null>(null);
  const isFuel = x.entryType === 'FUEL';
  const plate = vehPlate(t, x.vehicle);
  const low = lowPct(x);
  const b = statusOf(statusLabel(t, x.status));
  const profile = () => navigate(`/fleet/vehicles/${x.vehicle.id}`);

  // ต้นแบบ kv(): ข้อความ = ส่วน "ข้อมูล" · ตัวเลขเงิน 2 ตำแหน่ง = ส่วน "ยอดเงิน" (isM)
  const info = [
    { k: t('fuel.kv.date'), v: dateText(bangkokToday(new Date(x.filledAt))) },
    { k: t('fuel.kv.p'), v: <span className="tms-num">{plate}</span> },
    { k: t('fuel.kv.drv'), v: x.driverName ?? '—' },
    { k: t('fuel.kv.vendor'), v: vendorText(t, x) },
    ...(isFuel
      ? [{ k: t('fuel.kv.L'), v: <span className="tms-num">{litersText(x.liters)}</span> }]
      : []),
    { k: t('fuel.kv.odo'), v: <span className="tms-num">{kmText(x.odometerKm)}</span> },
    ...(x.kmPerLiter === null ? [{ k: t('fuel.kv.kmpl'), v: '—' }] : []),
    {
      k: t('fuel.kv.src'),
      v: sourceLabel(t, shownSource(x)) + (x.cashAdvanceNo ? ` · ${x.cashAdvanceNo}` : ''),
    },
    { k: t('fuel.kv.rc'), v: t(x.receipt ? 'fuel.kv.rcYes' : 'fuel.kv.rcNo') },
  ];
  const amounts = [
    ...(isFuel && x.pricePerLiter !== null
      ? [{ k: t('fuel.kv.ppl'), v: x.pricePerLiter, strong: false }]
      : []),
    { k: t('fuel.kv.amt'), v: money(x.amount), strong: true },
    ...(x.kmPerLiter !== null ? [{ k: t('fuel.kv.kmpl'), v: x.kmPerLiter, strong: false }] : []),
  ];
  const warns = [
    ...(low !== null
      ? [
          t('fuel.warn.low', {
            k: x.kmPerLiter ?? '',
            avg: x.vehicleAvgKmPerLiter ?? '',
          }),
        ]
      : []),
    ...x.anomalies
      .filter((a) => a !== 'KMPL_LOW' || low === null)
      .map((a) => t(`fuel.anom.${a}` as MessageKey)),
    ...(x.status === 'REJECTED' && x.decisionReason
      ? [t('fuel.warn.rejected', { r: x.decisionReason })]
      : []),
  ];

  const pending = x.status === 'PENDING';
  const footer = (
    <>
      <span style={{ flex: 1 }} />
      <DrawerFooterButtons
        secondary={[
          ...(pending && canApprove && !x.createdBySelf
            ? [{ label: t('fuel.act.reject'), onClick: () => setAsk('reject' as const) }]
            : []),
          { label: t('fuel.act.profile'), onClick: profile },
        ]}
        {...(pending && canApprove
          ? {
              primary: x.createdBySelf
                ? {
                    label: t('fuel.act.approve'),
                    icon: 'check',
                    disabled: true,
                    title: t('fuel.selfCreated'),
                  }
                : { label: t('fuel.act.approve'), icon: 'check', onClick: () => setAsk('approve') },
            }
          : {})}
      />
    </>
  );

  const log: TimelineItem[] = [
    {
      key: 'created',
      title: t('fuel.log.created', { src: sourceLabel(t, shownSource(x)) }),
      sub: [formatDateTime(x.createdAt, lang), x.createdByName].filter(Boolean).join(' · '),
      badge: { label: t('fuel.log.ok'), tone: 'ok' as const, icon: 'circle-check' },
      detail: (
        <pre style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>
          {'CREATED\n' + JSON.stringify({ id: x.logNo, plate, amount: x.amount }, null, 2)}
        </pre>
      ),
    },
    ...(x.decidedAt
      ? [
          {
            key: 'decided',
            title: t(x.status === 'APPROVED' ? 'fuel.log.approved' : 'fuel.log.rejected'),
            sub: [formatDateTime(x.decidedAt, lang), x.decidedByName, x.decisionReason]
              .filter(Boolean)
              .join(' · '),
            badge:
              x.status === 'APPROVED'
                ? { label: t('fuel.log.ok'), tone: 'ok' as const, icon: 'check' }
                : {
                    label: statusLabel(t, 'REJECTED'),
                    tone: 'err' as const,
                    icon: 'triangle-alert',
                  },
          },
        ]
      : []),
  ].reverse();

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        kind={`${typeLabel(t, x.entryType)} · ${sourceLabel(t, shownSource(x))}`}
        title={x.logNo}
        subtitle={[x.driverName, dateText(bangkokToday(new Date(x.filledAt)))]
          .filter(Boolean)
          .join(' · ')}
        menu={[
          { label: t('fuel.menu.log'), icon: 'history', onClick: () => setTab('log') },
          ...(x.cashAdvanceId && x.cashAdvanceNo
            ? [
                {
                  label: t('fuel.menu.adv', { no: x.cashAdvanceNo }),
                  icon: 'hand-coins',
                  onClick: () => navigate(`/adv?open=${encodeURIComponent(x.cashAdvanceId!)}`),
                },
              ]
            : []),
        ]}
        badge={<Badge label={statusLabel(t, x.status)} tone={b.tone} icon={b.icon} />}
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
        footer={footer}
      >
        {tab === 'sum' && (
          <>
            <KeyValues title={t('fuel.kv.title')} items={info} />
            <section style={SEC}>
              <span style={SEC_T}>{t('fuel.kv.money')}</span>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {amounts.map((r) => (
                  <div
                    key={r.k}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '6px 0',
                      borderTop: r.strong ? '1px solid #CDD1C8' : 0,
                      fontWeight: r.strong ? 600 : 400,
                    }}
                  >
                    <span style={{ color: r.strong ? '#101418' : '#3B424C' }}>{r.k}</span>
                    <span className="tms-num" style={{ whiteSpace: 'nowrap' }}>
                      {r.v}
                    </span>
                  </div>
                ))}
              </div>
            </section>
            {x.note && (
              <section style={SEC}>
                <span style={SEC_T}>{t('fuel.kv.note')}</span>
                <span style={{ whiteSpace: 'pre-wrap' }}>{x.note}</span>
              </section>
            )}
            {warns.map((w) => (
              <div key={w} style={WARN}>
                <Icon n="triangle-alert" s={16} style={{ color: '#8F5500', marginTop: 3 }} />
                <span>{w}</span>
              </div>
            ))}
          </>
        )}
        {tab === 'docs' &&
          (x.receipt ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <a
                href={x.receipt.downloadUrl ?? undefined}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 12px',
                  border: '1px solid #D9DCD4',
                  borderRadius: 8,
                  background: '#FFFFFF',
                  color: '#101418',
                  textDecoration: 'none',
                }}
              >
                <Icon n="receipt" s={18} style={{ color: '#2257C4' }} />
                <span style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontWeight: 500 }}>
                    {x.receipt.filename ?? t('fuel.doc.name', { no: x.logNo })}
                  </span>
                  <span style={{ fontSize: 12.5, color: '#59606B' }}>
                    {t('fuel.doc.size', {
                      m: (x.receipt.mime.split('/')[1] ?? '').toUpperCase(),
                      kb: Math.max(1, Math.round(x.receipt.bytes / 1024)),
                    })}
                  </span>
                </span>
              </a>
            </div>
          ) : (
            <EmptyState icon="paperclip" title={t('fuel.doc.none')} />
          ))}
        {tab === 'log' && <ActivityTimeline items={log} />}
      </Drawer>
      {ask && (
        <ReasonDialog
          open
          title={t(`fuel.ask.${ask}.title`, { no: x.logNo })}
          description={t(`fuel.ask.${ask}.desc`)}
          label={t('fuel.ask.reason')}
          placeholder={t('fuel.ask.ph')}
          okLabel={t(`fuel.ask.${ask}.ok`)}
          okIcon={ask === 'approve' ? 'check' : 'triangle-alert'}
          cancelLabel={t('common.cancel')}
          closeLabel={t('drawer.close')}
          busy={decide.isPending}
          error={fuelErrorText(decide.error, t)}
          onClose={() => {
            decide.reset();
            setAsk(null);
          }}
          onOk={(reason) =>
            decide.mutate(
              { id: x.id, version: x.version, action: ask, reason },
              {
                onSuccess: () => {
                  setAsk(null);
                  onToast(t(`fuel.${ask}.done`, { no: x.logNo }));
                },
                onError: () => refetch(),
              },
            )
          }
        />
      )}
    </>
  );
}
