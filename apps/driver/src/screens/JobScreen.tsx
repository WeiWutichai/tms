import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../components/AppBar';
import { BottomBar, toastBottom, type PrimaryAction } from '../components/BottomBar';
import { Callout } from '../components/Callout';
import { Icon } from '../components/Icon';
import { StatusBadge } from '../components/StatusBadge';
import { Toast, useToast } from '../components/Toast';
import { useT } from '../i18n';
import { useJobs } from '../jobs/context';
import { deriveTrip } from '../jobs/derive';
import { checkGeofence, type GeofenceCheck } from '../jobs/geo';
import { mapsUrl, telUrl } from '../jobs/links';
import type { RootStackParamList } from '../navigation/types';
import type { Gps } from '../offline/sync';
import { useApp } from '../session/context';
import { color, iconSize, size, space, text } from '../theme';
import { dist, jobMeta } from './jobs/format';
import { GpsCallout, StopStep } from './jobs/parts';
import { ReasonSheet } from './jobs/ReasonSheet';
import { useJobActions } from './jobs/useJobActions';
import { dayVehicle, dvirGate, dvirToday, useDvirCritical } from '../ops/dvir';
import { useOpsItems } from '../ops/outbox';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * M3 รายละเอียดงาน (TMS Driver App.dc.html `is.job`) — P2D-ST3-T03 · docs/04 E2 M3 · spec/04 §9
 * หัว: ลูกค้า + ป้าย · เลขเที่ยว/จุดส่ง/น้ำหนัก · บรรทัดระยะถึงจุดหมาย (แทนปุ่ม "จำลองตำแหน่ง" ของต้นแบบ)
 * stepper จุด (จุดปัจจุบันขยาย: นำทาง/โทร/ผู้ติดต่อ/สินค้า/หมายเหตุ) · ปุ่มหลักตามขั้น:
 * เริ่มงาน → ออกเดินทาง → ถึงต้นทาง/จุดส่งแล้ว (geofence เตือนไม่บล็อก) → ขึ้นของ (M12) / ลงของ (M14) → จบเที่ยว (M16)
 * ทุกปุ่มบันทึกลง outbox (ออฟไลน์ได้) · งานยกเลิก/ถูกแก้ = callout (spec/04 §9 ข้อ 8, DRV-070)
 */
export function JobScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { store, jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const { tripId, notice } = useRoute<RouteProp<RootStackParamList, 'Job'>>().params;
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const actions = useJobActions(say);
  const { items: ops } = useOpsItems();
  const [crit] = useDvirCritical();
  // ข้อความจากจอก่อนหน้า (M2 "เริ่มงาน" → เปิด M3 แล้วแจ้งผลที่นี่)
  useEffect(() => {
    if (notice) say(notice.msg, notice.sub);
  }, [notice, say]);

  const trip = jobs.data?.trips.find((x) => x.id === tripId) ?? null;
  const v = useMemo(() => (trip ? deriveTrip(trip, jobs.events) : null), [trip, jobs.events]);
  // แผ่นเหตุผลเปิดค้างแต่งานเปลี่ยน (ยกเลิก/จบ/จุดปัจจุบันเปลี่ยน) → ปิดแผ่น (review P2D-ST3-T03)
  const geoStop = actions.geo ? actions.geo.v.stops[actions.geo.v.cur]?.stop.id : null;
  const curStop = v && (v.phase === 'active' || v.phase === 'waitStart') ? v.stops[v.cur] : null;
  const geoStale =
    !!geoStop && (!curStop || curStop.stop.id !== geoStop || curStop.phase !== 'enRoute');
  const { closeGeo } = actions;
  useEffect(() => {
    if (geoStale) closeGeo();
  }, [geoStale, closeGeo]);
  const back = () => nav.goBack();
  const sync = {
    pending: jobs.pending,
    online: jobs.online,
    onPress: () => nav.navigate('Soon', { title: 'common.syncQueue' }),
  } as const;
  if (!v) {
    return (
      <View style={s.root} testID="screen-job">
        <AppBar title="" onBack={back} sync={sync} />
      </View>
    );
  }
  const cur = v.stops[v.cur] ?? null;
  // M7: ตรวจรถก่อนเริ่มงาน (บริษัทบังคับ) / ข้อวิกฤตไม่ผ่าน → ระบุเหตุผลก่อนออกรถ (DR-04) — รถของเที่ยวนี้
  const gate = dvirGate(
    dvirToday(
      jobs.data,
      ops,
      crit,
      v.trip.vehicle?.id ?? dayVehicle(jobs.data, jobs.events)?.id ?? null,
    ),
  );
  const open = v.phase === 'active' || v.phase === 'waitStart' || v.phase === 'assigned';
  const changed = jobs.changed.has(v.trip.id) && v.phase !== 'cancelled';

  let primary: PrimaryAction | undefined;
  if (v.phase === 'cancelled') primary = undefined;
  else if (!cur)
    primary = {
      label: t('job.end'),
      icon: 'flag',
      onPress: () => nav.navigate('Soon', { title: 'job.end' }),
    };
  else if (v.phase === 'waitStart' && gate !== 'ok')
    primary = {
      label: t('job.dvirFirst'),
      icon: 'clipboard-check',
      onPress: () => nav.navigate('Dvir', { startTripId: v.trip.id }),
    };
  else if (v.phase === 'assigned' || v.phase === 'waitStart')
    primary = {
      label: t('job.start'),
      icon: 'play',
      ok: v.phase === 'waitStart' && !actions.busy,
      why: v.phase === 'assigned' ? t('job.waitDispatch') : undefined,
      onPress: () => void actions.depart(v, true),
    };
  else if (cur.phase === 'waiting')
    primary = {
      label: cur.stop.type === 'PICKUP' ? t('job.departPickup') : t('job.depart'),
      icon: 'navigation',
      ok: !actions.busy,
      onPress: () => void actions.depart(v, false),
    };
  else if (cur.phase === 'enRoute')
    // ต้นแบบปิดปุ่มเมื่อ GPS ปิด ("เปิด GPS ก่อนบันทึกถึงจุด") — DRV-243 ยังกดได้ แต่ต้องใส่เหตุผล (spec/12 §3)
    primary = {
      label: cur.stop.type === 'PICKUP' ? t('job.arrivePickup') : t('job.arriveDrop'),
      icon: 'map-pin',
      ok: !actions.busy,
      onPress: () => void actions.arrive(v),
    };
  else if (cur.stop.type === 'PICKUP')
    primary = {
      label: t('job.load'),
      icon: 'package',
      onPress: () => nav.navigate('Soon', { title: 'ph.load' }),
    };
  else
    primary = {
      label: t('job.unload'),
      icon: 'timer',
      onPress: () =>
        nav.navigate('Soon', {
          title: 'ph.wait',
          params: { label: t('job.delivery', { n: cur.label.n }) },
        }),
    };

  const geo = actions.geo;
  return (
    <View style={s.root} testID="screen-job">
      <AppBar title={v.no} onBack={back} sync={sync} />
      <ScrollView
        style={s.scroll}
        testID="job-scroll"
        refreshControl={
          <RefreshControl refreshing={jobs.refreshing} onRefresh={() => void store.refresh()} />
        }
      >
        {v.phase === 'cancelled' ? (
          <Callout
            tone="err"
            icon="circle-x"
            title={t('badge.cancelled')}
            desc={t('job.cancelledDesc')}
          />
        ) : changed ? (
          <Callout
            tone="warn"
            title={t('job.changedTitle')}
            desc={t('job.changedDesc')}
            action={t('common.ack')}
            onAction={() => void store.ackChanged(v.trip.id)}
          />
        ) : jobs.gps !== 'on' && open ? (
          <GpsCallout onEnable={() => void store.enableGps()} />
        ) : null}
        <View style={s.head}>
          <View style={s.headTop}>
            <Text style={s.cust}>{v.customer}</Text>
            <StatusBadge k={v.badge} />
          </View>
          <Text style={s.meta}>{jobMeta(t, v)}</Text>
          {cur && open ? (
            <GeoStatus
              site={cur.stop.site}
              gpsOn={jobs.gps === 'on'}
              position={store.position}
              defaultM={jobs.data?.appSettings?.geofenceDefaultM}
            />
          ) : null}
        </View>
        <View style={s.stops}>
          {v.stops.map((st, i) => (
            <StopStep
              key={st.stop.id}
              st={st}
              current={i === v.cur}
              last={i === v.stops.length - 1}
              hidePhone={jobs.data?.appSettings?.hideContactPhone ?? !!app.flags.hideContactPhone}
              onNav={() => void app.openUrl(mapsUrl(st.stop.site))}
              onCall={() => {
                const u = telUrl(st.stop.site.contact?.phone);
                if (u) void app.openUrl(u);
                else say(t('job.noPhone'));
              }}
            />
          ))}
        </View>
      </ScrollView>
      {primary ? <BottomBar primary={primary} onBlocked={say} /> : null}
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(primary ? { bar: 'pri' as const } : {}), inset })}
      />
      <ReasonSheet
        visible={!!geo && !geoStale}
        title={
          geo?.check.kind === 'outside'
            ? t('geo.title', { d: dist(t, geo.check.distanceM) })
            : t('geo.titleNoGps')
        }
        sub={t('geo.sub')}
        reasons={jobs.data?.vehicleChangeReasons ?? []}
        okLabel={t('geo.ok')}
        onClose={actions.closeGeo}
        onBlocked={say}
        onConfirm={actions.confirmGeo}
      />
    </View>
  );
}

/**
 * บรรทัดตำแหน่งใต้หัวงาน (แทนปุ่ม jb.geoL "จำลองตำแหน่ง" ของต้นแบบ — รูปแบบเดิม: ไอคอน 16 + 14/600 accent สูง 40)
 * ในพื้นที่จุดหมาย / ห่างจุดหมาย X / ไม่ทราบตำแหน่ง / จุดหมายยังไม่มีพิกัด — กดเพื่ออ่านพิกัดใหม่
 */
function GeoStatus({
  site,
  gpsOn,
  position,
  defaultM,
}: {
  site: Parameters<typeof checkGeofence>[0];
  gpsOn: boolean;
  position: () => Promise<Gps | null>;
  defaultM?: number;
}) {
  const { t } = useT();
  const [c, setC] = useState<GeofenceCheck | null>(null);
  const read = useCallback(() => {
    if (!gpsOn) {
      setC(checkGeofence(site, null, defaultM));
      return;
    }
    void position().then((gps) => setC(checkGeofence(site, gps, defaultM)));
  }, [site, gpsOn, position, defaultM]);
  useEffect(() => {
    read();
  }, [read]);
  const inside = c?.kind === 'inside';
  const label =
    c?.kind === 'inside'
      ? t('job.geoIn')
      : c?.kind === 'outside'
        ? t('job.geoOut', { d: dist(t, c.distanceM) })
        : c?.kind === 'noSite'
          ? t('job.geoNoSite')
          : t('job.geoUnknown');
  return (
    <Pressable
      accessibilityRole="button"
      onPress={read}
      style={s.geo}
      hitSlop={GEO_HIT}
      testID="job-geo"
    >
      <Icon n={inside ? 'locate-fixed' : 'locate-off'} s={iconSize.xs} color={color.accent} />
      <Text style={s.geoText}>{label}</Text>
    </Pressable>
  );
}

// สูง 40 ตามต้นแบบ + ขอบกด 4 บน/ล่าง = เป้าสัมผัส 48 (docs/04 J)
const GEO_HIT = { top: space[4], bottom: space[4] };

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // หัวงาน (is.job): พื้นขาว padding 14 16 เส้นล่าง gap 4
  head: {
    backgroundColor: color.surface,
    paddingVertical: space[14],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[4],
  },
  headTop: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  cust: { ...text.title, flex: 1, color: color.text },
  meta: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
  geo: {
    alignSelf: 'flex-start',
    minHeight: size.calloutAct,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[6],
  },
  geoText: { ...text.section, color: color.accent },
  // stepper: padding 16 16 8
  stops: { paddingTop: space[16], paddingHorizontal: space[16], paddingBottom: space[8] },
});
