import { useIsFocused, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertDialog } from '../components/AlertDialog';
import { AppBar } from '../components/AppBar';
import { BottomBar, toastBottom, type PrimaryAction } from '../components/BottomBar';
import { BottomSheet, SheetOption, SheetOptions } from '../components/BottomSheet';
import { BottomTabs } from '../components/BottomTabs';
import { Callout } from '../components/Callout';
import { Icon } from '../components/Icon';
import { Toast, useToast } from '../components/Toast';
import { ApiProblemError, NetworkError } from '../api/errors';
import type { DriverTodayVehicle } from '../api/types';
import { useT } from '../i18n';
import { useJobs } from '../jobs/context';
import { useAccount } from '../me/context';
import { deriveTrip, hasOpenJob, homeTrips, type TripView } from '../jobs/derive';
import type { RootStackParamList } from '../navigation/types';
import { useApp } from '../session/context';
import { color, iconSize, radius, size, space, text } from '../theme';
import { GpsCallout, JobCard } from './jobs/parts';
import { splitOffers } from '../ops/accept';
import { dvirGate, dvirToday, useDvirCritical } from '../ops/dvir';
import { useOpsItems } from '../ops/outbox';
import { OfferCard } from './ops/NewJobScreen';
import { goTab, hhmm } from './ops/parts';
import { ReasonSheet } from './jobs/ReasonSheet';
import { useJobActions } from './jobs/useJobActions';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** รถวันนี้: รถของงานแรกที่ยังทำอยู่ (คนขับหลัก) — ไม่มี = รถประจำ */
function todayVehicle(trips: readonly TripView[], fallback: DriverTodayVehicle | null) {
  const v = trips.find(
    (x) =>
      x.trip.vehicle && x.trip.role === 'PRIMARY' && x.phase !== 'cancelled' && x.phase !== 'done',
  );
  return v?.trip.vehicle ?? fallback;
}

/**
 * M2 งานวันนี้ (TMS Driver App.dc.html `is.home` + S1 `s_empty` + S2 `s_gps`) — P2D-ST3-T03
 * แถบหัว: กระดิ่ง (M18 — P2D-ST6-T02) + sync (M17 — P2D-ST3-T04) · callout S2 · แถวรถวันนี้ (+ เปลี่ยน + เหตุผล) · การ์ดงาน
 * ดึงลงรีเฟรช · ปุ่มหลัก: เริ่มงาน / ทำงานต่อ งานแรกที่ยังไม่จบ · แท็บล่าง 4 ปุ่ม (DR-02)
 * สถานะตรวจรถ (DVIR — P2D-ST7-T02): แสดงเมื่อบริษัทบังคับตรวจ (callout "ยังไม่ได้ตรวจรถวันนี้" + เริ่มงานต้องตรวจก่อน)
 * งานใหม่รอตอบรับ (M11 — P2D-ST6-T03): แสดงเมื่อบริษัทเปิด `requireAcceptance` (ค่าเริ่ม false — DR-03)
 */
export function HomeScreen() {
  const { t } = useT();
  const { app, snap } = useApp();
  const { store, jobs } = useJobs();
  const { acc } = useAccount();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const actions = useJobActions(say);
  // ข้อความจากจอก่อนหน้า (M16 ปิดใบคุมรถ → กลับ M2 แล้วแจ้งผลที่นี่ — P2D-ST4-T05)
  const notice = useRoute<RouteProp<RootStackParamList, 'Home'>>().params?.notice;
  useEffect(() => {
    if (notice) say(notice.msg, notice.sub);
  }, [notice, say]);
  const [vehSheet, setVehSheet] = useState<{ pick: string } | null>(null);
  const [vehReason, setVehReason] = useState<DriverTodayVehicle | null>(null);
  // Idempotency-Key ต่อการเปลี่ยนรถหนึ่งครั้ง (กดซ้ำ/ลองใหม่หลังเน็ตหลุด = คีย์เดิม)
  const [vehKey, setVehKey] = useState('');
  const [vehBusy, setVehBusy] = useState(false);
  const [cancelled, setCancelled] = useState<TripView | null>(null);
  const [pulling, setPulling] = useState(false);
  const params = useRoute<RouteProp<RootStackParamList, 'Home'>>().params;
  const { items: ops } = useOpsItems();
  const [crit] = useDvirCritical();

  const data = jobs.data;
  // M11: เที่ยวที่รอตอบรับแยกเป็น "งานใหม่รอตอบรับ" · ปฏิเสธแล้วไม่แสดง
  const split = useMemo(() => splitOffers(data, ops), [data, ops]);
  const all = useMemo(
    () => (data ? homeTrips(data, jobs.events, jobs.ackedCancelled) : []),
    [data, jobs.events, jobs.ackedCancelled],
  );
  const trips = all.filter((v) => !split.offers.has(v.trip.id) && !split.hidden.has(v.trip.id));
  const offers = all.filter((v) => split.offers.has(v.trip.id) && v.phase !== 'cancelled');
  const counted = trips.filter((v) => v.phase !== 'cancelled');
  // ปุ่มหลัก: งานแรกที่ทำต่อ/เริ่มได้ก่อน · งานที่ยังไม่ปล่อยรถ (ASSIGNED) เฉพาะเมื่อไม่มีงานอื่น
  const first =
    counted.find((v) => v.phase === 'active' || v.phase === 'waitStart') ??
    counted.find((v) => v.phase === 'assigned');
  const vehicle = data ? todayVehicle(trips, data.defaultVehicle) : null;
  const canChange =
    !!data && data.vehicleOptions.length > 0 && data.trips.some((x) => x.vehicleChangeable);
  const gpsOff = jobs.gps !== 'on' && hasOpenJob(trips);
  // M7 ตรวจรถวันนี้ของรถคันนี้ (server + ใบในเครื่อง)
  const dvir = dvirToday(data, ops, crit, vehicle?.id ?? null);
  const gate = dvirGate(dvir);

  // DRV-241 ประกาศความเป็นส่วนตัวเปลี่ยน → M10 ใหม่ เฉพาะที่ M2 ว่าง ๆ: ไม่มีเที่ยวที่กำลังทำ (รวมที่เริ่มแล้วยังไม่ส่ง) ไม่มีแผ่น/กล่องเปิดค้าง
  const focused = useIsFocused();
  const idle =
    focused &&
    jobs.queueLoaded &&
    !!data &&
    !data.trips.some((x) => deriveTrip(x, jobs.events).phase === 'active') &&
    !vehSheet &&
    !vehReason &&
    !cancelled &&
    !actions.busy;
  useEffect(() => {
    if (snap.noticeDue && idle) app.reviewNotice();
  }, [app, snap.noticeDue, idle]);

  useEffect(() => {
    // M7 "เปลี่ยนรถ" → เปิดแผ่นเลือกรถ (ครั้งเดียวต่อการนำทาง — params เปลี่ยน = มาใหม่)
    if (params?.openVeh) setVehSheet({ pick: vehicle?.id ?? '' });
  }, [params]);
  const openTrip = (v: TripView) => {
    if (v.phase === 'cancelled') setCancelled(v);
    else nav.navigate('Job', { tripId: v.trip.id });
  };
  const onPull = async () => {
    setPulling(true);
    await store.refresh();
    setPulling(false);
    const e = store.get().error;
    if (e) say(t(e));
  };

  let primary: PrimaryAction | undefined;
  if (first) {
    if (first.phase === 'active')
      primary = {
        testID: 'home-primary',
        label: t('home.continue', { no: first.no }),
        icon: 'arrow-right',
        onPress: () => nav.navigate('Job', { tripId: first.trip.id }),
      };
    else
      primary = {
        testID: 'home-primary',
        label: t('home.start', { no: first.no }),
        icon: 'play',
        ok: first.phase === 'waitStart' && !actions.busy,
        why: first.phase === 'assigned' ? t('job.waitDispatch') : undefined,
        onPress: () => {
          // ต้นแบบ start(): ยังไม่ได้ตรวจรถ → M7 (ตรวจเสร็จเริ่มงานต่อ) · ข้อวิกฤตไม่ผ่าน → M7 ระบุเหตุผลออกรถ (DR-04)
          if (gate !== 'ok') {
            nav.navigate('Dvir', {
              startTripId: first.trip.id,
              ...(gate === 'check' ? { notice: { msg: t('home.dvirFirst') } } : {}),
            });
            return;
          }
          void actions.depart(first, true, true).then((n) => {
            if (n && !n.refused) nav.navigate('Job', { tripId: first.trip.id, notice: n });
          });
        },
      };
  }

  const changeVehicle = async (reason: { id: string } | null, note: string) => {
    const target = vehReason;
    if (!target || !reason) return;
    setVehBusy(true);
    try {
      await store.changeVehicle(
        {
          vehicleId: target.id,
          reasonCodeId: reason.id,
          ...(note ? { note } : {}),
        },
        vehKey,
      );
      setVehReason(null);
      say(t('veh.changed', { plate: target.plate }));
    } catch (e) {
      if (e instanceof NetworkError) say(t('veh.needOnline'));
      else if (e instanceof ApiProblemError) say(t(e.messageKey));
      else {
        app.noteError(e);
        say(t('apiErr.generic'));
      }
    } finally {
      setVehBusy(false);
    }
  };

  const pickPlate = vehSheet?.pick ?? vehicle?.id ?? '';

  return (
    <View style={s.root} testID="screen-home">
      <AppBar
        title={t('home.title')}
        bell={{ count: acc.unread, onPress: () => nav.navigate('Notif') }}
        sync={{
          pending: jobs.pending,
          online: jobs.online,
          onPress: () => nav.navigate('Queue'),
        }}
      />
      <ScrollView
        style={s.scroll}
        testID="home-scroll"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void onPull()} />}
      >
        {gpsOff ? (
          <GpsCallout onEnable={() => void store.enableGps()} />
        ) : jobs.staleHours !== null ? (
          <Callout
            tone="warn"
            icon="cloud-off"
            title={t('sync.staleTitle', { h: jobs.staleHours })}
            desc={t('sync.staleDesc')}
          />
        ) : gate === 'check' && first ? (
          <Callout
            tone="warn"
            icon="clipboard-check"
            title={t('home.dvirTitle')}
            desc={t('home.dvirDesc')}
            action={t('home.dvirAct')}
            onAction={() => nav.navigate('Dvir')}
          />
        ) : null}
        {data && (vehicle || canChange) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              canChange
                ? setVehSheet({ pick: vehicle?.id ?? '' })
                : say(t('problem.driver_vehicle_change_unavailable'))
            }
            style={s.veh}
            testID="home-vehicle"
          >
            <View style={s.vehIcon}>
              <Icon n="truck" s={iconSize.lg} color={color.accent} />
            </View>
            <View style={s.vehMid}>
              <Text style={s.plate}>{vehicle?.plate ?? t('home.noVehicle')}</Text>
              {vehicle?.vehicleType || dvir.required ? (
                <Text style={s.vehSub} testID="home-vehicle-sub">
                  {[
                    vehicle?.vehicleType,
                    !dvir.required
                      ? null
                      : dvir.done && dvir.doneAt
                        ? t('home.dvirDone', { time: hhmm(Date.parse(dvir.doneAt)) })
                        : t('home.dvirNone'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              ) : null}
            </View>
            <Text style={s.change}>{t('home.change')}</Text>
          </Pressable>
        ) : null}
        {offers.length > 0 ? (
          <>
            <View style={s.secHead}>
              <Text style={s.secTitle} accessibilityRole="header">
                {t('home.offers')}
              </Text>
            </View>
            <View style={s.offers}>
              {offers.map((v) => (
                <OfferCard
                  key={v.trip.id}
                  v={v}
                  onPress={() => nav.navigate('NewJob', { tripId: v.trip.id })}
                />
              ))}
            </View>
          </>
        ) : null}
        {trips.length > 0 ? (
          <>
            <View style={s.secHead}>
              <Text style={s.secTitle} accessibilityRole="header">
                {t('home.section')}
              </Text>
              <Text style={s.secSum}>
                {t('home.sum', {
                  done: counted.filter((v) => v.phase === 'done').length,
                  total: counted.length,
                })}
              </Text>
            </View>
            <View style={s.cards}>
              {trips.map((v) => (
                <JobCard
                  key={v.trip.id}
                  v={v}
                  changed={jobs.changed.has(v.trip.id)}
                  onPress={() => openTrip(v)}
                />
              ))}
            </View>
          </>
        ) : jobs.loaded && offers.length === 0 ? (
          <View style={s.empty} testID="home-empty">
            <Icon n="calendar-check" s={iconSize.empty} color={color.muted} />
            <Text style={s.emptyTitle}>{t('home.emptyTitle')}</Text>
            <Text style={s.emptyDesc}>{t('home.emptyDesc')}</Text>
          </View>
        ) : null}
      </ScrollView>
      {primary ? <BottomBar withTabs primary={primary} onBlocked={say} /> : null}
      <BottomTabs current="home" onChange={(k) => goTab(nav, k, 'home')} bottomInset={inset} />
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(primary ? { bar: 'pri' as const } : {}), tabs: true, inset })}
      />
      <BottomSheet
        visible={!!vehSheet}
        title={t('veh.title')}
        sub={t('veh.sub')}
        onClose={() => setVehSheet(null)}
        onBlocked={say}
        ok={{
          label: t('veh.use'),
          onPress: () => {
            const v = data?.vehicleOptions.find((x) => x.id === pickPlate);
            setVehSheet(null);
            if (v && v.id !== vehicle?.id) {
              setVehKey(store.newKey());
              setVehReason(v);
            }
          },
        }}
      >
        <SheetOptions>
          {(data?.vehicleOptions ?? []).map((v) => (
            <SheetOption
              key={v.id}
              testID={`veh-${v.id}`}
              label={v.plate}
              desc={[
                v.vehicleType,
                v.id === data?.defaultVehicle?.id ? t('veh.default') : t('veh.spare'),
              ]
                .filter(Boolean)
                .join(' · ')}
              selected={pickPlate === v.id}
              onPress={() => setVehSheet({ pick: v.id })}
            />
          ))}
        </SheetOptions>
      </BottomSheet>
      <ReasonSheet
        visible={!!vehReason}
        title={t('veh.reasonTitle')}
        sub={vehReason ? t('veh.reasonSub', { plate: vehReason.plate }) : undefined}
        reasons={data?.vehicleChangeReasons ?? []}
        okLabel={t('veh.use')}
        busy={vehBusy}
        onClose={() => setVehReason(null)}
        onBlocked={say}
        onConfirm={(r) => void changeVehicle(r.reason, r.note)}
      />
      <AlertDialog
        visible={!!cancelled}
        testID="dialog-cancelled"
        title={t('cancel.title')}
        body={cancelled ? t('cancel.body', { no: cancelled.no }) : ''}
        onDismiss={() => setCancelled(null)}
        buttons={[
          {
            label: t('cancel.ack'),
            bold: true,
            testID: 'dialog-cancelled-ack',
            onPress: () => {
              const v = cancelled;
              setCancelled(null);
              if (v) void store.ackCancelled(v.trip.id);
            },
          },
        ]}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // แถวรถวันนี้ (hm.openVeh): min-height 56 · padding 10 16 · gap 14 · เส้นล่าง · พื้นขาว
  veh: {
    minHeight: size.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  vehIcon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vehMid: { flex: 1 },
  plate: { ...text.plate, color: color.text, fontVariant: ['tabular-nums'] },
  vehSub: { ...text.optDesc, color: color.text2 },
  change: { ...text.button, color: color.accent },
  // หัวกลุ่ม "งานวันนี้" + "ส่งแล้ว x/y": padding 20 16 8
  secHead: {
    paddingTop: space[20],
    paddingHorizontal: space[16],
    paddingBottom: space[8],
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  secTitle: { ...text.section, color: color.text3 },
  secSum: { ...text.caption, color: color.text3, fontVariant: ['tabular-nums'] },
  cards: { gap: space[12], paddingHorizontal: space[16], paddingBottom: space[16] },
  // งานใหม่รอตอบรับ (hm.offers): padding 0 16
  offers: { gap: space[12], paddingHorizontal: space[16] },
  // S1 (hm.empty): padding 56 24 · gap 8 · กึ่งกลาง
  empty: {
    paddingVertical: space[56],
    paddingHorizontal: space[24],
    alignItems: 'center',
    gap: space[8],
  },
  emptyTitle: { ...text.emptyTitle, color: color.text, textAlign: 'center' },
  emptyDesc: { ...text.body, color: color.text2, textAlign: 'center' },
});
