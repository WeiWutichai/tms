import { Badge, Drawer, EmptyState, Icon, statusOf } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, unwrap } from '../../api';
import { formatDateTime, formatMonth, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useMe } from '../../shell/AppShell';
import { KvSection } from '../erp/ErpDrawer';
import { kmText, one, type DrivingScore } from './useDrivingScores';

const TIER: Record<NonNullable<DrivingScore['tier']>, MessageKey> = {
  good: 'dscore.tab.good',
  normal: 'dscore.tab.normal',
  poor: 'dscore.tab.poor',
};

/**
 * drawer คะแนนการขับของคนขับหนึ่งคน (ต้นแบบ TMS v4 vPanelG kind `dscore`): หัว "คะแนนการขับขี่ · <เดือน>" + ชื่อคนขับ + ป้ายระดับ ·
 * แถบเตือนเมื่อขับต่อเนื่องเกินกำหนด · คะแนน / เดือนก่อน / เที่ยว-ระยะทาง / ขับเร็วเกิน (หัก) / เบรกแรง / จอดติดเครื่อง /
 * ขับต่อเนื่องเกิน (หัก) / ชั่วโมงขับเฉลี่ยต่อวัน · แท็บ สรุป / เอกสารแนบ / กิจกรรม (ค่าเริ่มของ vPanel)
 * ต่างจากต้นแบบ [DECISION — lead 5 ธ.ค. 2569 spec/12 §3 แถว P2-FLEET-DSCORE]: คะแนนที่หักตามสูตร spec FLT-242 (ไม่ใช่ตัวคูณของต้นแบบ) ·
 * ข้อความเตือนไม่อ้าง "กฎกรมการขนส่งทางบก" (FLT-Q5 ยังไม่ตรวจตัวบท) · ไม่มีปุ่ม "ส่งผลให้คนขับ" (FLT-244) ·
 * เพิ่มอันดับ + แนวโน้ม 3 เดือน (spec ตาราง ranking) · แท็บกิจกรรม = เวลาคำนวณ/ปิดเดือน + เกณฑ์ที่ใช้ (snapshot ไม่มี audit)
 */
export function DrivingScoreDrawer({
  id,
  row,
  onClose,
  onToast,
}: {
  id: string;
  row?: DrivingScore | undefined;
  onClose: () => void;
  onToast?: (m: string) => void;
}) {
  const nav = useNavigate();
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const [tab, setTab] = useState('sum');
  const q = useQuery({
    queryKey: ['driving-scores', 'one', id],
    queryFn: () => unwrap(api.GET('/v1/driving-scores/{id}', { params: { path: { id } } })),
  });
  const labels = { close: t('drawer.close'), more: t('drawer.more') };
  const tabs = [
    { key: 'sum', label: t('acc.tab.sum') },
    { key: 'docs', label: t('acc.tab.docs') },
    { key: 'log', label: t('acc.tab.log') },
  ];
  const x = q.data ?? row;
  if (!x)
    return (
      <Drawer
        open
        onClose={onClose}
        kind={t('page.dscore.title')}
        title="…"
        tabs={tabs}
        tab={tab}
        onTab={setTab}
        labels={labels}
      >
        {q.isError ? (
          <EmptyState icon="circle-alert" title={t('dscore.loadError')} description="" />
        ) : (
          <div style={{ color: '#3B424C' }}>{t('table.loading')}</div>
        )}
      </Drawer>
    );

  const p = x.params;
  const h = String(p.continuousMaxMinutes / 60);
  const monthText = (m: string) => formatMonth(m, lang, ys);
  const noData = t('dscore.noData');
  const kv: { k: string; v: string }[] = [
    { k: t('dscore.kv.sc'), v: x.score == null ? '—' : t('dscore.of100', { n: x.score }) },
    {
      k: t('dscore.kv.prev'),
      v: x.prevScore == null ? '—' : t('dscore.of100', { n: x.prevScore }),
    },
    {
      k: t('dscore.kv.rank'),
      v:
        x.rank == null
          ? t('dscore.notRanked', { km: p.minRankKm.toLocaleString('en-US') })
          : String(x.rank),
    },
    { k: t('dscore.kv.trips'), v: t('dscore.tripsKm', { t: x.trips, km: kmText(x.km) }) },
    {
      k: t('dscore.kv.sp'),
      v: t('dscore.timesCut', { n: x.speedingEvents, d: one(x.penalties.speeding) }),
    },
    { k: t('dscore.kv.hb'), v: noData },
    { k: t('dscore.kv.idle'), v: noData },
    {
      k: t('dscore.kv.over4', { h }),
      v: t('dscore.timesCut', { n: x.continuousEvents, d: String(x.penalties.continuous) }),
    },
    {
      k: t('dscore.kv.hrs'),
      v:
        x.avgHoursPerDay == null
          ? '—'
          : t(x.dailyExceeded ? 'dscore.hrsDaysOver' : 'dscore.hrsDays', {
              h: one(x.avgHoursPerDay),
              d: x.drivingDays,
              max: p.dailyMaxHours,
              x: x.dailyExceeded,
            }),
    },
    {
      k: t('dscore.kv.trend'),
      v: x.trend.map((m) => `${monthText(m.month)} ${m.score ?? '—'}`).join(' · '),
    },
  ];
  const tierL = x.tier ? t(TIER[x.tier]) : '';
  const b = tierL ? statusOf(tierL) : null;
  const warn = x.continuousEvents
    ? t('dscore.warn', { h, n: x.continuousEvents, r: p.restMinMinutes })
    : '';
  const log: { k: string; v: string }[] = [
    { k: t('dscore.col.n'), v: `${x.driver.name} · ${x.driver.code}` },
    { k: t('dscore.log.status'), v: t(`dscore.st.${x.status}` as MessageKey) },
    { k: t('dscore.log.computed'), v: formatDateTime(x.computedAt, lang, ys) },
    {
      k: t('dscore.log.final'),
      v: x.finalizedAt ? formatDateTime(x.finalizedAt, lang, ys) : t('dscore.log.notFinal'),
    },
    { k: t('dscore.log.source'), v: t('dscore.log.sourceV') },
    {
      k: t('dscore.log.rules'),
      v: t('dscore.log.rulesV', {
        sp: p.speedLimitKmh,
        s: p.speedingMinSeconds,
        h,
        r: p.restMinMinutes,
        ws: p.weightSpeeding,
        wc: p.weightContinuous,
      }),
    },
  ];

  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('dscore.kind', { m: monthText(x.month) })}
      title={x.driver.name}
      badge={b ? <Badge label={tierL} tone={b.tone} icon={b.icon} /> : undefined}
      // ต้นแบบมีปุ่ม ⋯ — เมนูที่ระบบรองรับจริง: คัดลอกลิงก์ (`?ds=`) · ไปหน้าคนขับและผู้รับเหมา
      menu={[
        {
          label: t('dscore.menu.copy'),
          icon: 'link',
          onClick: () => {
            const url = `${window.location.origin}/fleet/driving-score?month=${x.month}&ds=${encodeURIComponent(x.id)}`;
            void navigator.clipboard?.writeText(url).then(
              () => onToast?.(t('dscore.menu.copied')),
              () => undefined,
            );
          },
        },
        {
          label: t('dscore.menu.drivers'),
          icon: 'users',
          onClick: () => nav('/fleet/drivers'),
        },
      ]}
      tabs={tabs}
      tab={tab}
      onTab={setTab}
      labels={labels}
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
      {tab === 'log' && <KvSection items={log} />}
    </Drawer>
  );
}
