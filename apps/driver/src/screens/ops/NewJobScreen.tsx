import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import {
  BottomSheet,
  SheetOption,
  SheetOptions,
  SheetTextArea,
} from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import { ListGroup } from '../../components/ListRow';
import { StatusBadge } from '../../components/StatusBadge';
import { Toast, useToast } from '../../components/Toast';
import type { DriverTodayTrip, TripRejectReason } from '../../api/types';
import { sayRecordError } from '../../offline/recordError';
import { useT, type T } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { deriveTrip, type TripView } from '../../jobs/derive';
import type { RootStackParamList } from '../../navigation/types';
import { recordOps, useOpsItems } from '../../ops/outbox';
import { useApp } from '../../session/context';
import { color, iconSize, radius, space, text } from '../../theme';
import { num } from '../jobs/format';
import { hhmm, KvRow, SectionHead } from './parts';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** เหตุผลปฏิเสธตามต้นแบบ (sheet kind 'decl') */
export const REJECT_REASONS: readonly TripRejectReason[] = [
  'NOT_AVAILABLE',
  'TOO_FAR',
  'WRONG_VEHICLE',
  'OTHER',
];

/** เวลารับสินค้า: เวลาเริ่มเที่ยวตามแผน → เวลาถึงจุดแรก */
function pickupTime(v: TripView): string | null {
  const at = v.trip.plannedStartAt ?? v.stops[0]?.stop.plannedArrival ?? null;
  return at ? hhmm(Date.parse(at)) : null;
}

/** "ตอบภายใน 14:52" */
function respondBy(t: T, trip: DriverTodayTrip): string | null {
  const by = trip.acceptance?.respondBy;
  return by ? t('nj.respondBy', { time: hhmm(Date.parse(by)) }) : null;
}

/** การ์ดงานรอตอบรับใน M2 (`hm.offers`): พื้นขาว กรอบ line มุม 16 · เลข accent + ป้าย "รอตอบรับ" · ต้นทาง → ปลายทาง 17/600 · meta */
export function OfferCard({ v, onPress }: { v: TripView; onPress: () => void }) {
  const { t } = useT();
  const time = pickupTime(v);
  const meta = [
    time ? t('nj.metaWhen', { time }) : null,
    v.trip.vehicle?.vehicleType ?? null,
    v.weightKg !== null ? t('home.metaKg', { kg: num(v.weightKg) }) : null,
    respondBy(t, v.trip),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={s.card}
      testID={`offer-card-${v.trip.id}`}
    >
      <View style={s.cardTop}>
        <Text style={s.no} numberOfLines={1}>
          {v.no}
        </Text>
        <StatusBadge k="awaitAccept" />
      </View>
      <View style={s.route}>
        <Text style={s.routeText}>{v.from}</Text>
        <Icon n="arrow-right" s={iconSize.sm} color={color.text3} />
        <Text style={s.routeText}>{v.to}</Text>
      </View>
      <Text style={s.meta}>{meta}</Text>
    </Pressable>
  );
}

/**
 * M11 งานใหม่ (ต้นแบบ `is.newjob` — P2D-ST6-T03 · spec/04 §10 · DRV-120–122 · DR-03 [OPEN — PO])
 * แสดงเฉพาะเมื่อบริษัทเปิด `driverApp.requireAcceptance` · สรุปเที่ยว + เวลาที่ต้องตอบ · รับงาน / ปฏิเสธ (เหตุผลบังคับ)
 * ส่งผ่าน outbox (`tripResponses[]`) — ออฟไลน์ได้ · ไม่เปลี่ยนสถานะเที่ยว (DR-03) · ค่าเที่ยวต้นแบบมีแต่ /today ไม่มี (ไม่แสดง)
 */
export function NewJobScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const { tripId } = useRoute<RouteProp<RootStackParamList, 'NewJob'>>().params;
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const { engine } = useOpsItems();
  const [sheet, setSheet] = useState<{ r: TripRejectReason | null; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** กันกดซ้ำก่อนจอ render ใหม่ (state `busy` ยังเป็นค่าเดิมในรอบ render เดียวกัน — review 12 ธ.ค. L-4) */
  const lock = useRef(false);
  const trip = jobs.data?.trips.find((x) => x.id === tripId);
  const v = trip ? deriveTrip(trip, jobs.events) : null;

  const respond = async (response: 'ACCEPT' | 'REJECT', r?: TripRejectReason, note?: string) => {
    if (lock.current || !v) return;
    lock.current = true;
    setBusy(true);
    try {
      const res = await recordOps(engine, {
        kind: 'tripResponse',
        tripId: v.trip.id,
        body: (x) => ({
          clientEventId: x.clientEventId,
          tripId: v.trip.id,
          response,
          ...(response === 'REJECT' ? { reasonCode: r ?? null, note: note?.trim() || null } : {}),
          occurredAt: x.occurredAt,
        }),
      });
      setSheet(null);
      const msg =
        response === 'ACCEPT'
          ? t('act.accept', { no: v.no })
          : t('act.reject', { no: v.no, reason: t(`nj.r.${r!}`) });
      nav.navigate('Home', {
        notice: { msg, ...(res.online ? {} : { sub: t('sync.savedOffline') }) },
      });
    } catch (e) {
      app.onError(e);
      sayRecordError(say, t, e);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const time = v ? pickupTime(v) : null;
  const pickup = v?.stops.find((x) => x.stop.type === 'PICKUP') ?? v?.stops[0];
  const drop = v ? [...v.stops].reverse().find((x) => x.stop.type === 'DELIVERY') : undefined;
  const phone = jobs.data?.dispatcherPhone;
  const by = trip ? respondBy(t, trip) : null;

  return (
    <View style={s.root} testID="screen-newjob">
      <AppBar title={t('nj.title')} onBack={() => nav.goBack()} />
      <ScrollView style={s.scroll}>
        {v ? (
          <>
            <View style={s.head}>
              <View style={s.headTop}>
                <StatusBadge k="awaitAccept" />
                <View style={s.flex} />
                {by ? (
                  <View style={s.timer}>
                    <Icon n="timer" s={iconSize.sm} color={color.warn} />
                    <Text style={s.timerText}>{by}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={s.no}>{v.no}</Text>
              <View style={s.route}>
                <Text style={s.bigRoute}>{v.from}</Text>
                <Icon n="arrow-right" s={iconSize.md} color={color.text3} />
                <Text style={s.bigRoute}>{v.to}</Text>
              </View>
              {v.customer ? <Text style={s.cust}>{v.customer}</Text> : null}
            </View>
            <SectionHead label={t('nj.details')} />
            <ListGroup>
              {time ? <KvRow strong k={t('nj.pickupAt')} v={t('nj.metaWhen', { time })} /> : null}
              {pickup ? <KvRow strong k={t('nj.pickup')} v={pickup.stop.site.name} /> : null}
              {drop ? <KvRow strong k={t('nj.drop')} v={drop.stop.site.name} /> : null}
              {v.trip.vehicle?.vehicleType ? (
                <KvRow strong k={t('nj.vehType')} v={v.trip.vehicle.vehicleType} />
              ) : null}
              {v.weightKg !== null ? (
                <KvRow strong k={t('nj.weight')} v={t('home.metaKg', { kg: num(v.weightKg) })} />
              ) : null}
              {phone ? (
                <KvRow strong k={t('nj.dispatcher')} v={t('nj.dispatcherVal', { phone })} />
              ) : null}
            </ListGroup>
          </>
        ) : null}
      </ScrollView>
      {v ? (
        <BottomBar
          onBlocked={say}
          primary={{
            testID: 'nj-accept',
            label: t('nj.accept'),
            icon: 'check',
            ok: !busy,
            onPress: () => void respond('ACCEPT'),
          }}
          secondary={{
            label: t('nj.reject'),
            danger: true,
            onPress: () => setSheet({ r: null, note: '' }),
          }}
        />
      ) : null}
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri+sec', inset })} />
      <BottomSheet
        visible={!!sheet}
        title={v ? t('nj.rejectTitle', { no: v.no }) : ''}
        onClose={() => setSheet(null)}
        onBlocked={say}
        ok={{
          label: t('nj.confirmReject'),
          danger: true,
          ok: !!sheet?.r && !busy,
          why: t('common.pickReason'),
          onPress: () => void respond('REJECT', sheet!.r!, sheet!.note),
        }}
      >
        <SheetOptions>
          {REJECT_REASONS.map((r) => (
            <SheetOption
              key={r}
              testID={`nj-reason-${r}`}
              label={t(`nj.r.${r}`)}
              selected={sheet?.r === r}
              onPress={() => setSheet((x) => (x ? { ...x, r } : x))}
            />
          ))}
        </SheetOptions>
        <SheetTextArea
          testID="nj-note"
          label={t('common.noteOptional')}
          value={sheet?.note ?? ''}
          maxLength={500}
          onChangeText={(note) => setSheet((x) => (x ? { ...x, note } : x))}
        />
      </BottomSheet>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  flex: { flex: 1 },
  // หัว (nj): พื้นขาว padding 16 · gap 6 · นับถอยหลัง warn 600 · เลข accent 500 · เส้นทาง 20/600 · ลูกค้า text2
  head: {
    backgroundColor: color.surface,
    padding: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[6],
  },
  headTop: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  timer: { flexDirection: 'row', alignItems: 'center', gap: space[6] },
  timerText: { ...text.button, color: color.warn, fontVariant: ['tabular-nums'] },
  no: { ...text.cardNo, flex: 1, color: color.accent, fontVariant: ['tabular-nums'] },
  route: { flexDirection: 'row', alignItems: 'center', gap: space[6], flexWrap: 'wrap' },
  bigRoute: { ...text.route, color: color.text },
  cust: { ...text.body, color: color.text2 },
  // การ์ด (hm.offers)
  card: {
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.lg,
    paddingVertical: space[14],
    paddingHorizontal: space[16],
    gap: space[6],
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  routeText: { ...text.title, color: color.text },
  meta: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
});
