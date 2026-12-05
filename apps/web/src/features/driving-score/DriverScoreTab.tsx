import { EmptyState } from '@tms/ui';
import { useNavigate } from 'react-router-dom';
import { formatMonth, useI18n } from '../../i18n';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { kmText, one, scoreColor, thisMonth, useDrivingScores } from './useDrivingScores';

/**
 * แท็บ "คะแนนการขับขี่" ใน drawer คนขับ (ต้นแบบ TMS v4 vPanel `drv` `P.isScore` / `P.sc`):
 * กล่องคะแนนเดือน (อันดับ · เดือนก่อน · เที่ยว · กม.) + แถวหมวด (ค่า · คะแนนที่หัก) + ลิงก์ "เปิดหน้าคะแนนการขับขี่"
 * ไม่มีคะแนน / ไม่มีสิทธิ์ `driving-scores:read` / แพ็กเกจไม่มี fleetx = empty state เดิมของต้นแบบ
 * คะแนนที่หักตามสูตร spec FLT-242 · เบรกแรง/จอดติดเครื่อง "—" (ไม่มีข้อมูลจากมือถือ) [DECISION spec/12 §3 แถว P2-FLEET-DSCORE]
 */
export function DriverScoreTab({ driverId }: { driverId: string }) {
  const { t, lang } = useI18n();
  const me = useMe();
  const nav = useNavigate();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const allowed =
    can(me.data?.scopes ?? [], 'driving-scores:read') &&
    (me.data?.features ?? []).includes('fleetx');
  const month = thisMonth();
  const q = useDrivingScores(month, { driver: driverId, enabled: allowed });
  const x = q.data?.data[0];
  if (!allowed || !x || x.score == null)
    return (
      <EmptyState icon="gauge" title={t('drv.score.empty')} description={t('drv.score.emptyD')} />
    );
  const h = String(x.params.continuousMaxMinutes / 60);
  const RED = '#B3322A';
  const GREY = '#59606B';
  const rows: { k: string; v: string; d: string; dc: string }[] = [
    {
      k: t('dscore.kv.sp'),
      v: t('dscore.times', { n: x.speedingEvents }),
      d: `−${one(x.penalties.speeding)}`,
      dc: x.penalties.speeding ? RED : GREY,
    },
    { k: t('dscore.kv.hb'), v: '—', d: '—', dc: GREY },
    { k: t('dscore.kv.idle'), v: '—', d: '—', dc: GREY },
    {
      k: t('dscore.kv.over4', { h }),
      v: t('dscore.times', { n: x.continuousEvents }),
      d: `−${x.penalties.continuous}`,
      dc: x.penalties.continuous ? RED : GREY,
    },
    {
      k: t('dscore.kv.hrs'),
      v: x.avgHoursPerDay == null ? '—' : t('dscore.hrs', { n: one(x.avgHoursPerDay) }),
      d: '0',
      dc: GREY,
    },
  ];
  const ranked = q.data?.counts.all ?? 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 12,
          padding: '14px 16px',
          background: '#F7F8F5',
          border: '1px solid #E4E6E0',
          borderRadius: 12,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 12.5, fontWeight: 500, color: '#3B424C' }}>
            {t('dscore.drv.head', { m: formatMonth(month, lang, ys) })}
          </span>
          <span style={{ fontSize: 12.5, color: GREY }}>
            {t('dscore.drv.sub', {
              rank: x.rank == null ? '' : t('dscore.drv.rank', { r: x.rank, n: ranked }),
              prev: x.prevScore ?? '—',
              t: x.trips,
              km: kmText(x.km),
            })}
          </span>
        </div>
        <span
          style={{
            fontSize: 28,
            fontWeight: 600,
            lineHeight: 1.2,
            color: scoreColor(x.score),
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {x.score}
          <span style={{ fontSize: 14, color: GREY, fontWeight: 500 }}> / 100</span>
        </span>
      </div>
      <div style={{ border: '1px solid #E4E6E0', borderRadius: 12, overflow: 'hidden' }}>
        {rows.map((r) => (
          <div
            key={r.k}
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0,1fr) auto 64px',
              gap: 12,
              alignItems: 'center',
              minHeight: 48,
              padding: '0 14px',
              borderBottom: '1px solid #E4E6E0',
            }}
          >
            <span>{r.k}</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', color: '#3B424C' }}>{r.v}</span>
            <span
              style={{
                textAlign: 'right',
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                color: r.dc,
              }}
            >
              {r.d}
            </span>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => nav(`/fleet/driving-score?ds=${encodeURIComponent(x.id)}`)}
        style={{
          alignSelf: 'flex-start',
          border: 0,
          background: 'transparent',
          padding: 0,
          color: '#2257C4',
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        {t('dscore.drv.go')}
      </button>
    </div>
  );
}
