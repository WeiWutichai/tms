import { Button, EmptyState, statusOf, tone } from '@tms/ui';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDate, formatMoney, useI18n, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { dueText } from '../maintenance/MaintenanceCalendarPage';
import { usePmDue, type PmDue } from '../maintenance/useMaintenance';
import { problemText } from '../master/problems';
import { CreateWorkOrderDrawer } from '../work-orders/WorkOrderDialogs';
import { woCost } from '../work-orders/WorkOrderDrawer';
import { statusKey as woStatusKey, useVehicleWorkOrders } from '../work-orders/useWorkOrders';
import type { Vehicle } from './useVehicles';

const num = (n: number) => Math.max(0, n).toLocaleString('th-TH');
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** ป้ายสถานะ PM ของโปรไฟล์ (ต้นแบบ vFProf `this.badge(p.st)`: เกินกำหนด err · ครบกำหนด warn · วางแผนแล้ว info · ปกติ ok) */
const PM_PILL: Record<PmDue['status'], { k: MessageKey; tone: 'err' | 'warn' | 'info' | 'ok' }> = {
  OVERDUE: { k: 'fcal.st.OVERDUE', tone: 'err' },
  DUE_SOON: { k: 'fcal.st.DUE_SOON', tone: 'warn' },
  SCHEDULED: { k: 'fcal.st.SCHEDULED', tone: 'info' },
  OK: { k: 'vprof.pm.ok', tone: 'ok' },
};
/** สีแถบ (ต้นแบบ: เกินกำหนด #B3322A · ครบกำหนด #C98A1B · อื่น #2257C4) */
const BAR: Record<PmDue['status'], string> = {
  OVERDUE: '#B3322A',
  DUE_SOON: '#C98A1B',
  SCHEDULED: '#2257C4',
  OK: '#2257C4',
};

function Pill({ label, t: k }: { label: string; t: keyof typeof tone }) {
  return (
    <span
      className="tms-vdoc__pill"
      style={{ background: tone[k].bg, color: tone[k].c, flexShrink: 0 }}
    >
      {label}
    </span>
  );
}

/** "ทุก 10,000 กม. หรือ ทุก 180 วัน" (ต้นแบบ pmItems `rule`) */
export function pmRule(t: T, e: PmDue): string {
  const { intervalKm: km, intervalDays: d } = e.plan;
  if (km && d) return t('vprof.pm.ruleBoth', { km: num(km), d: num(d) });
  if (km) return t('vprof.pm.ruleKm', { n: num(km) });
  return t('vprof.pm.ruleDays', { n: num(d ?? 0) });
}

/**
 * ความคืบหน้าของรอบ (ต้นแบบ pmItems: `pct` = ค่ามากกว่าระหว่าง กม. ที่ใช้ไป / รอบ กับ วันที่ผ่านมา / รอบ ·
 * `prog` = "ใช้ไป X / Y กม." ถ้านับ กม. ไม่งั้น "ผ่านมา X / Y วัน")
 * จากข้อมูลจริง: กม. ที่ใช้ = เลขไมล์ปัจจุบัน − จุดเริ่มรอบ · วันที่ผ่าน = วันนี้ − วันเริ่มรอบ · ไม่มีเลขไมล์ = ใช้รอบวัน (ถ้ามี)
 */
export function pmProgress(t: T, e: PmDue, today: string): { pct: number; prog: string } {
  const { intervalKm, intervalDays } = e.plan;
  const usedKm =
    intervalKm && e.vehicle.odometerKm !== null && e.lastDoneKm !== null
      ? Math.max(0, e.vehicle.odometerKm - e.lastDoneKm)
      : null;
  const usedDays = intervalDays ? Math.max(0, daysBetween(e.lastDoneOn, today)) : null;
  const pct = Math.min(
    1,
    Math.max(
      usedKm !== null && intervalKm ? usedKm / intervalKm : 0,
      usedDays !== null && intervalDays ? usedDays / intervalDays : 0,
      // ไม่มีเลขไมล์แต่เกินกำหนดแล้ว (จากรอบวัน) — แถบเต็ม
      e.status === 'OVERDUE' ? 1 : 0,
    ),
  );
  const prog =
    usedKm !== null && intervalKm
      ? t('vprof.pm.usedKm', { u: num(usedKm), n: num(intervalKm) })
      : usedDays !== null && intervalDays
        ? t('vprof.pm.usedDays', { u: num(usedDays), n: num(intervalDays) })
        : t('fcal.noOdo');
  return { pct, prog };
}

/**
 * โปรไฟล์รถ → แท็บ "ซ่อมบำรุง" (ต้นแบบ TMS v4 vFProf `pr.is.pm`) — ซ้าย "แผน PM" (การ์ดต่องาน: ชื่อ · รอบ · ป้ายสถานะ ·
 * แถบความคืบหน้า · ใช้ไป/ผ่านมา · อีก N กม./วัน · "สร้างใบสั่งซ่อม") · ขวา "ประวัติใบสั่งซ่อม" (เลข · วันที่ · ค่าใช้จ่าย · งาน · สถานะ)
 * - แผน PM = `GET /v1/maintenance-schedules/due?vehicleId=` (เรียงวันครบกำหนดก่อน) · รถร่วม/ปลดระวาง = ข้อความของต้นแบบ
 * - สร้างใบสั่งซ่อมจากงาน = drawer ใบสั่งซ่อมแบบ PM (เหมือนปฏิทินซ่อมบำรุง) · งานที่ "วางแผนแล้ว" ไม่มีปุ่ม (ต้นแบบ `can`)
 * - ประวัติ = `GET /v1/vehicles/{id}/work-orders` (ใหม่สุดก่อน · 100 ใบล่าสุด) · คลิก = เปิดใบในหน้าใบสั่งซ่อม
 * - ประกอบเพิ่ม [DECISION — lead 5 ธ.ค. 2569 spec/12 §3]: รถบริษัทที่ประเภทรถยังไม่มีแผน = ข้อความชี้ไปปฏิทินซ่อมบำรุง ·
 *   ป้าย "ปกติ" ตามต้นแบบโปรไฟล์ (ปฏิทินใช้ "ตามแผน") · ไม่มีสิทธิ์ work-orders:write = ไม่มีปุ่มสร้าง
 */
export function VehicleMaintenanceTab({ v, today }: { v: Vehicle; today: string }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const canWrite = can(me.data?.scopes ?? [], 'work-orders:write');
  const own = v.ownership === 'OWN';
  const retired = v.status === 'retired';
  const due = usePmDue(own && !retired, v.id);
  const wos = useVehicleWorkOrders(v.id);
  const [making, setMaking] = useState<PmDue | null>(null);
  const items = own && !retired ? (due.data?.data ?? []) : [];
  const day = due.data?.today ?? today;
  const canMake = canWrite && own && !retired;

  const retry = (q: { refetch: () => unknown; error: unknown }) => (
    <EmptyState
      icon="circle-alert"
      title={t('veh.loadError')}
      description={problemText(q.error, t) ?? ''}
      action={
        <Button variant="secondary" icon="refresh-cw" onClick={() => void q.refetch()}>
          {t('veh.retry')}
        </Button>
      }
    />
  );
  const note = (s: string) => (
    <div
      style={{
        border: '1px dashed #C9CDC3',
        borderRadius: 12,
        padding: 20,
        textAlign: 'center',
        color: '#3B424C',
      }}
    >
      {s}
    </div>
  );

  const pmList = !own
    ? note(t('vprof.pm.subcon'))
    : retired
      ? note(t('vprof.pm.retired'))
      : due.isError
        ? retry(due)
        : due.isLoading
          ? [0, 1].map((i) => (
              <div key={i} className="tms-vprof__pmcard" aria-busy="true">
                <div className="tms-vprof__skel" style={{ width: 180 }} />
                <div className="tms-vprof__skel" style={{ width: '100%', height: 8 }} />
              </div>
            ))
          : !items.length
            ? note(t('vprof.pm.none'))
            : items.map((e) => {
                const p = PM_PILL[e.status];
                const { pct, prog } = pmProgress(t, e, day);
                return (
                  <div key={e.plan.id} className="tms-vprof__pmcard" data-testid="vprof-pm">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div
                        style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}
                      >
                        <span style={{ fontWeight: 600 }}>{e.plan.name}</span>
                        <span style={{ fontSize: 13, color: '#3B424C' }}>{pmRule(t, e)}</span>
                      </div>
                      <Pill label={t(p.k)} t={p.tone} />
                    </div>
                    <div className="tms-vprof__bar">
                      <div
                        style={{ width: `${(pct * 100).toFixed(0)}%`, background: BAR[e.status] }}
                      />
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 13,
                      }}
                    >
                      <span className="tms-num" style={{ color: '#3B424C' }}>
                        {prog}
                      </span>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{ fontWeight: 500 }}>{dueText(t, e)}</span>
                        {canMake && e.status !== 'SCHEDULED' && (
                          <button
                            type="button"
                            className="tms-vprof__mkwo"
                            onClick={() => setMaking(e)}
                          >
                            {t('fcal.makeWo')}
                          </button>
                        )}
                      </span>
                    </div>
                  </div>
                );
              });

  const rows = wos.data?.data ?? [];
  const woList = wos.isError ? (
    retry(wos)
  ) : wos.isLoading ? (
    <div style={{ padding: 20 }} aria-busy="true">
      <div className="tms-vprof__skel" style={{ width: '100%' }} />
    </div>
  ) : !rows.length ? (
    <div style={{ padding: 20, textAlign: 'center', color: '#3B424C' }}>{t('vprof.wo.none')}</div>
  ) : (
    rows.map((w) => {
      const l = t(woStatusKey(w.status));
      const tk = w.status === 'REJECTED' ? 'err' : statusOf(l).tone;
      const c = woCost(w);
      return (
        <button
          key={w.id}
          type="button"
          className="tms-vprof__wo"
          data-testid="vprof-wo"
          onClick={() => navigate(`/fleet/work-orders?wo=${w.id}`)}
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="tms-num" style={{ fontSize: 13, color: '#2257C4', fontWeight: 500 }}>
              {w.woNo}
            </span>
            <span style={{ fontSize: 13, color: '#3B424C' }}>
              {formatDate(new Date(w.actualInAt ?? w.reportedAt), lang, ys)}
            </span>
          </span>
          <span className="tms-num" style={{ fontSize: 13, textAlign: 'right' }}>
            {/* ต้นแบบ this.fmt(this.woCost(w)) — ไม่มียอดแสดง 0.00 */}
            {formatMoney(c ?? '0')}
          </span>
          <span
            style={{
              color: '#3B424C',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {w.symptom || '—'}
          </span>
          <span style={{ justifySelf: 'end' }}>
            <Pill label={l} t={tk} />
          </span>
        </button>
      );
    })
  );

  return (
    <div className="tms-vprof__pm" data-testid="vprof-pmtab">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="tms-vprof__h3">{t('vprof.pm.title')}</h3>
        {pmList}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h3 className="tms-vprof__h3">{t('vprof.wo.title')}</h3>
        <div style={{ border: '1px solid #E4E6E0', borderRadius: 12, overflow: 'hidden' }}>
          {woList}
        </div>
      </div>
      {making && (
        <CreateWorkOrderDrawer
          open
          vehicleId={v.id}
          pm={{ planId: making.plan.id, name: making.plan.name }}
          onClose={() => setMaking(null)}
          onSaved={(w) => {
            setMaking(null);
            void due.refetch();
            navigate(`/fleet/work-orders?wo=${w.id}`);
          }}
        />
      )}
    </div>
  );
}
