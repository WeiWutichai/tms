import {
  Badge,
  Drawer,
  DrawerFooterButtons,
  EmptyState,
  Icon,
  ReasonDialog,
  statusOf,
} from '@tms/ui';
import { TANK_REASON_MIN } from '@tms/domain';
import { useState } from 'react';
import { formatDate, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useMe } from '../../shell/AppShell';
import { KvSection } from '../erp/ErpDrawer';
import { fuelErrorText } from '../fuel/fuel';
import { HistoryTab } from '../master/HistoryTab';
import { money } from '../rate-cards/rateFormat';
import { vehPlate } from '../vehicles/useVehicles';
import { kindKey } from './TankPage';
import {
  litersNum,
  ppl2,
  signedLiters,
  useTankAction,
  useTankMove,
  type FuelTank,
  type TankMove,
} from './useTank';

/**
 * drawer รายการถังน้ำมัน (ต้นแบบ TMS v4 vPanelG kind `tk`): หัว "ถังน้ำมันบริษัท · <ประเภท>" + เลขที่ + ป้าย ส่วนต่างผิดปกติ/ปกติ ·
 * แถบเตือนเมื่อส่วนต่างผิดปกติ · วันที่ · รถ/ผู้ขาย · วัดถัง: ยอดในระบบ / วัดได้จริง / ส่วนต่าง · อื่น: ลิตร / ราคา/ลิตร / มูลค่า
 * แท็บ สรุป / เอกสารแนบ / กิจกรรม (ค่าเริ่มของ vPanel) · footer ต้นแบบว่าง
 * ส่วนที่ประกอบเพิ่ม [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-T03]: ปุ่ม "ปรับยอดตามวัด" (spec/06 FLT-183) และ
 * "ยกเลิกรายการ" (ไม่มีการลบ) ผ่านกล่องเหตุผล · ข้อความเตือนใช้เกณฑ์ของ spec (ไม่ใช่ 2 % ของต้นแบบ) ·
 * ข้อมูลเพิ่ม: เลขใบกำกับ, เลขไมล์ + บันทึกน้ำมันที่สร้าง, มิเตอร์หัวจ่าย, ผลปรับยอด/ยกเลิก
 */
export function TankDrawer({
  id,
  tanks,
  canApprove,
  onClose,
  onToast,
}: {
  id: string;
  /** ถังของบริษัท — หัว drawer = ชื่อถังของรายการ (หลายถัง) */
  tanks: FuelTank[];
  canApprove: boolean;
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const q = useTankMove(id);
  const act = useTankAction();
  const [tab, setTab] = useState('sum');
  const [asking, setAsking] = useState<null | 'reconcile' | 'void'>(null);
  const labels = { close: t('drawer.close'), more: t('drawer.more') };
  const tabs = [
    { key: 'sum', label: t('acc.tab.sum') },
    { key: 'docs', label: t('acc.tab.docs') },
    { key: 'log', label: t('acc.tab.log') },
  ];
  const m = q.data;
  if (!m)
    return (
      <Drawer
        open
        onClose={onClose}
        kind={t('tank.kind')}
        title="…"
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
      >
        {q.isError ? (
          <EmptyState icon="circle-alert" title={t('tank.loadError')} description="" />
        ) : (
          <div style={{ color: '#3B424C' }}>{t('table.loading')}</div>
        )}
      </Drawer>
    );

  const dt = (iso: string) => formatDate(new Date(iso), lang, ys);
  const litersU = (v: string | null) => t('tank.litersU', { n: litersNum(v) });
  const kv: { k: string; v: string }[] = [
    { k: t('tank.kv.at'), v: dt(m.occurredAt) },
    {
      k: t(m.type === 'DISPENSE' ? 'tank.kv.veh' : 'tank.kv.vendor'),
      v:
        m.type === 'DISPENSE' && m.vehicle
          ? vehPlate(t, m.vehicle)
          : m.type === 'DIP'
            ? t('tank.k.meas')
            : m.type === 'OPENING'
              ? t('tank.opening')
              : (m.vendorName ?? '—'),
    },
    ...(m.type === 'DIP'
      ? [
          { k: t('tank.kv.sys'), v: litersU(m.bookLiters) },
          { k: t('tank.kv.dip'), v: litersU(m.measuredLiters) },
          { k: t('tank.kv.diff'), v: t('tank.litersU', { n: signedLiters(m.varianceLiters) }) },
          { k: t('tank.kv.th'), v: litersU(m.thresholdLiters) },
        ]
      : [
          { k: t('tank.kv.L'), v: litersNum(m.liters) },
          ...(m.pricePerLiter
            ? [
                {
                  k: t(m.type === 'DISPENSE' ? 'tank.kv.avg' : 'tank.kv.ppl'),
                  v: ppl2(m.pricePerLiter),
                },
                { k: t('tank.kv.amt'), v: money(m.amount) },
              ]
            : []),
        ]),
    ...(m.docNo ? [{ k: t('tank.kv.doc'), v: m.docNo }] : []),
    ...(m.type === 'DISPENSE'
      ? [
          {
            k: t('tank.kv.odo'),
            v: t('tank.km', { n: (m.odometerKm ?? 0).toLocaleString('en-US') }),
          },
          ...(m.meterBefore
            ? [
                {
                  k: t('tank.kv.meter'),
                  v:
                    `${litersNum(m.meterBefore)} → ${litersNum(m.meterAfter)}` +
                    (m.meterGap ? ` · ${t('tank.meterGap')}` : ''),
                },
              ]
            : []),
          {
            k: t('tank.kv.log'),
            v: m.fuelLog
              ? `${m.fuelLog.logNo} · ${t(`fuel.st.${m.fuelLog.status}` as MessageKey)}`
              : '—',
          },
        ]
      : []),
    ...(m.note ? [{ k: t('tank.kv.note'), v: m.note }] : []),
    ...(m.reconciled
      ? [
          {
            k: t('tank.kv.rec'),
            v: t('tank.byReason', { r: m.reconcileReason ?? '', u: m.reconciledByName ?? '—' }),
          },
        ]
      : []),
    // FLT-183 ส่วนต่างที่ปรับยอดแล้ว = ค่าใช้จ่ายน้ำมันสูญหาย (บวก) / น้ำมันเกิน (ลบ) ของเดือนที่วัด
    ...(m.reconciled && m.lossAmount !== null
      ? [
          {
            k: t(m.lossAmount.startsWith('-') ? 'tank.kv.gain' : 'tank.kv.loss'),
            v: m.voided
              ? t('tank.lossVoid', { a: money(m.lossAmount.replace('-', '')) })
              : t('tank.lossV', {
                  a: money(m.lossAmount.replace('-', '')),
                  p: ppl2(m.lossCostPerLiter),
                }),
          },
        ]
      : []),
    ...(m.voided
      ? [
          {
            k: t('tank.kv.void'),
            v: t('tank.byReason', { r: m.voidReason ?? '', u: m.voidedByName ?? '—' }),
          },
        ]
      : []),
  ];
  const badge = m.voided ? t('tank.b.void') : m.flagged ? t('tank.b.flag') : t('tank.b.ok');
  const b = statusOf(badge);
  const warn =
    m.flagged && !m.voided
      ? t(m.reconciled ? 'tank.warnRec' : 'tank.warn', {
          d: signedLiters(m.varianceLiters),
          th: litersNum(m.thresholdLiters),
        })
      : '';
  const has = (a: 'reconcile' | 'void') => canApprove && m.actions.includes(a);
  const secondary = has('void')
    ? [{ label: t('tank.act.void'), onClick: () => setAsking('void') }]
    : [];
  const primary = has('reconcile')
    ? {
        label: t('tank.act.rec'),
        icon: 'check',
        onClick: () => setAsking('reconcile'),
        disabled: act.isPending,
      }
    : null;

  return (
    <>
      <Drawer
        open
        onClose={onClose}
        kind={t('tank.kindOf', { k: t(kindKey(m)) })}
        title={m.movementNo}
        badge={<Badge label={badge} tone={b.tone} icon={b.icon} />}
        subtitle={tanks.find((x) => x.id === m.tankId)?.name ?? ''}
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
        footer={
          secondary.length || primary ? (
            <>
              <span style={{ flex: 1 }} />
              <DrawerFooterButtons secondary={secondary} {...(primary ? { primary } : {})} />
            </>
          ) : undefined
        }
      >
        {tab === 'sum' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            <KvSection items={kv} />
            {warn && (
              <div
                role="alert"
                style={{
                  background: '#FCF0DC',
                  borderRadius: 8,
                  padding: '10px 14px',
                  display: 'flex',
                  gap: 8,
                }}
              >
                <Icon n="triangle-alert" s={16} style={{ color: '#8F5500', marginTop: 3 }} />
                <span>{warn}</span>
              </div>
            )}
          </div>
        )}
        {tab === 'docs' && <EmptyState icon="paperclip" title={t('acc.noFiles')} description="" />}
        {tab === 'log' && (
          <HistoryTab
            path="/v1/fuel-tank-movements/{id}/history"
            id={m.id}
            fieldLabel={(k) => k}
            describe={(h) => {
              const a = h.action.split('.').pop() ?? '';
              return h.entityType === 'fuel_tank_movement'
                ? {
                    title: t(`tank.hist.${a}` as MessageKey),
                    tone: a === 'voided' ? ('err' as const) : ('ok' as const),
                    icon: a === 'voided' ? 'ban' : 'check',
                  }
                : undefined;
            }}
          />
        )}
      </Drawer>
      {asking && (
        <ReasonDialog
          open
          title={t(asking === 'reconcile' ? 'tank.ask.rec.title' : 'tank.ask.void.title', {
            no: m.movementNo,
          })}
          description={t(asking === 'reconcile' ? 'tank.ask.rec.desc' : 'tank.ask.void.desc', {
            d: signedLiters(m.varianceLiters),
          })}
          label={t('tank.ask.reason')}
          placeholder={t('tank.ask.ph', { n: TANK_REASON_MIN })}
          minLength={TANK_REASON_MIN}
          okLabel={t(asking === 'reconcile' ? 'tank.act.rec' : 'tank.act.void')}
          okIcon={asking === 'reconcile' ? 'check' : 'ban'}
          cancelLabel={t('common.cancel')}
          closeLabel={t('drawer.close')}
          busy={act.isPending}
          error={fuelErrorText(act.error, t)}
          onClose={() => {
            act.reset();
            setAsking(null);
          }}
          onOk={(reason) =>
            act.mutate(
              { m: m as TankMove, action: asking, reason },
              {
                onSuccess: () => {
                  setAsking(null);
                  onToast(
                    t(asking === 'reconcile' ? 'tank.done.rec' : 'tank.done.void', {
                      no: m.movementNo,
                    }),
                  );
                },
                onError: () => void q.refetch(),
              },
            )
          }
        />
      )}
    </>
  );
}
