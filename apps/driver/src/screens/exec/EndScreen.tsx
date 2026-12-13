import { useRoute, type RouteProp } from '@react-navigation/native';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom, type PrimaryAction } from '../../components/BottomBar';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/ListRow';
import { Toast, useToast } from '../../components/Toast';
import { useT } from '../../i18n';
import type { LocalEvent } from '../../jobs/derive';
import { toNewFile, type Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import { color, iconSize, radius, size, space, text } from '../../theme';
import { num } from '../jobs/format';
import { useCamera } from './capture';
import { hhmm, minutesBetween } from './model';
import { Block, PhotoThumb, SumRow } from './parts';
import { noticeOf, useStop } from './useStop';

/**
 * M16 จบเที่ยว (TMS Driver App.dc.html `is.end` — P2D-ST4-T05 · docs/04 E2 M5 "จบจุดสุดท้าย → สรุปเที่ยว" · DR-16)
 * สรุปเที่ยว: ใบคุมรถ · จุดส่งสำเร็จ x/y (+ บางส่วน / ไม่สำเร็จ / ของค้างบนรถ เมื่อมี — plan/14) · ออกรถ · เวลารอลงของรวม
 * เลขไมล์: เริ่ม (จาก /today) + ช่องเลขไมล์ปิด + ปุ่มกล้อง (รูปหน้าปัด — ไม่อ่านตัวเลขด้วย AI: D-48) · ระยะทาง
 * กฎ DR-16: ปิด ≥ เริ่ม (เท่ากันได้ — ข้อความตามต้นแบบ) · server ตรวจซ้ำกับเลขไมล์ล่าสุดของรถ · ส่งเป็น `odometerReadings[]` ผ่าน outbox
 * **ไม่เปลี่ยนสถานะเที่ยว** (state machine เดิม — DR-16) · เงินเบิก/คืนเงินทอน ซ่อนจน P2D-ST5-T04 · มีคิวค้าง = เตือนไม่ให้ลบแอป
 */
export function EndScreen() {
  const { t } = useT();
  const { tripId } = useRoute<RouteProp<RootStackParamList, 'End'>>().params;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, null, say);
  const cam = useCamera(say);
  const [odo, setOdo] = useState('');
  const [photo, setPhoto] = useState<Shot | null>(null);
  if (!x.v) {
    return (
      <View style={s.root} testID="screen-end">
        <AppBar title={t('end.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      </View>
    );
  }
  const v = x.v;
  const trip = v.trip;
  const events = x.jobs.events.filter((e) => trip.stops.some((st) => st.id === e.tripStopId));
  const drops = v.stops.filter((st) => st.stop.type === 'DELIVERY');
  const okN = drops.filter((st) => st.result === 'delivered').length;
  const partN = drops.filter((st) => st.result === 'partial').length;
  const failN = drops.filter((st) => st.result === 'failed').length;
  const retained = (sid: string) =>
    events.some((e) => e.tripStopId === sid && e.outcome === 'UNDELIVERED_RETAIN') ||
    trip.stops.some((st) => st.id === sid && st.outcome === 'UNDELIVERED_RETAIN');
  const retainN = drops.filter((st) => retained(st.stop.id)).length;
  const departs = events
    .filter((e) => e.type === 'DEPART')
    .map((e) => e.occurredAt)
    .sort();
  const waits = drops
    .map((st) => {
      const mine = events.filter((e: LocalEvent) => e.tripStopId === st.stop.id);
      const arr = mine.find((e) => e.type === 'ARRIVE')?.occurredAt ?? st.stop.arrivedAt;
      const ws = mine.find((e) => e.type === 'NOTE' && e.marker === 'WORK_START')?.occurredAt;
      return arr && ws ? minutesBetween(arr, ws) : null;
    })
    .filter((n): n is number => n !== null);
  const startKm = trip.odometer?.startKm ?? null;
  const recorded =
    x.jobs.odometers.filter((o) => o.tripId === trip.id).at(-1)?.readingKm ??
    trip.odometer?.endKm ??
    null;
  const km = Number(odo.replace(/\D/g, ''));
  const dist = startKm !== null && km > startKm ? km - startKm : 0;
  const odoOk = km > 0 && (startKm === null || km >= startKm);
  const vehicleId = trip.vehicle?.id ?? null;

  const close = () =>
    void x.save(async () => {
      if (!vehicleId) return;
      const r = await x.store.recordOdometer({
        tripId: trip.id,
        vehicleId,
        readingKm: km,
        ...(photo ? { file: toNewFile(photo) } : {}),
      });
      const no = trip.tripNo ?? v.no;
      const msg = dist ? t('end.closed', { no, n: num(dist) }) : t('end.closedNoDist', { no });
      x.nav.navigate('Home', { notice: noticeOf(r.online, msg, t('sync.savedOffline')) });
    });

  const primary: PrimaryAction =
    recorded !== null || !vehicleId
      ? {
          label: t('done.home'),
          icon: 'check',
          testID: 'end-primary',
          onPress: () => x.nav.navigate('Home'),
        }
      : {
          label: t('end.close'),
          icon: 'lock',
          ok: odoOk && !x.busy,
          why: startKm !== null ? t('end.needOdo') : t('end.needOdoAny'),
          testID: 'end-primary',
          onPress: close,
        };
  return (
    <View style={s.root} testID="screen-end">
      <AppBar title={t('end.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled">
        {x.jobs.pending > 0 ? (
          <Callout
            tone="warn"
            icon="cloud-upload"
            title={t('end.pendingTitle', { n: x.jobs.pending })}
            desc={t('end.pendingDesc')}
          />
        ) : null}
        <SectionLabel>{t('end.sum')}</SectionLabel>
        <View style={s.group}>
          <SumRow k={t('end.trip')} v={trip.tripNo ?? t('common.dash')} />
          <SumRow
            k={t('end.drops')}
            v={t('end.dropsV', { ok: okN, n: drops.length })}
            testID="end-drops"
          />
          {partN ? <SumRow k={t('end.partial')} v={t('end.stopsV', { n: partN })} /> : null}
          {failN ? <SumRow k={t('end.failed')} v={t('end.stopsV', { n: failN })} /> : null}
          {retainN ? (
            <SumRow
              k={t('end.retained')}
              v={t('end.stopsV', { n: retainN })}
              tint={color.warn}
              strong
              testID="end-retained"
            />
          ) : null}
          <SumRow
            k={t('end.depart')}
            v={departs[0] ? t('common.timeHm', { t: hhmm(departs[0]) ?? '' }) : t('common.dash')}
          />
          <SumRow
            k={t('end.waitTotal')}
            v={
              waits.length
                ? t('wait.min', { n: waits.reduce((a, b) => a + b, 0) })
                : t('common.dash')
            }
          />
        </View>
        {vehicleId ? (
          <>
            <SectionLabel>{t('end.odo')}</SectionLabel>
            <View style={s.group}>
              <SumRow
                k={t('end.odoStart')}
                v={startKm === null ? t('common.dash') : t('end.km', { n: num(startKm) })}
                testID="end-odo-start"
              />
            </View>
            <Block>
              <Text style={s.label}>{t('end.odoClose')}</Text>
              <View style={s.odoRow}>
                <TextInput
                  value={recorded !== null ? num(recorded) : odo}
                  editable={recorded === null}
                  onChangeText={(o) => setOdo(o.replace(/[^0-9,]/g, ''))}
                  keyboardType="number-pad"
                  placeholder={t('end.odoPh')}
                  placeholderTextColor={color.text3}
                  style={s.odo}
                  testID="end-odo"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('end.readOdo')}
                  style={s.camBtn}
                  disabled={recorded !== null}
                  onPress={() =>
                    void cam.capture('ODOMETER_PHOTO', 'cam.titleOdo').then((p) => {
                      if (p) {
                        setPhoto(p);
                        say(t('end.photoTaken'));
                      }
                    })
                  }
                  testID="end-odo-photo"
                >
                  <Icon n="camera" s={iconSize.lg} color={color.accent} />
                </Pressable>
              </View>
              {photo && recorded === null ? (
                // UAT 13 ธ.ค.: ถ่ายแล้วต้องเห็นว่ารูปติด — รูปย่อ + เวลา (ชิ้นเดียวกับ M4/M12) · ถ่ายใหม่ = กดปุ่มกล้องอีกครั้ง (แทนรูปเดิม)
                <View style={s.photoRow} testID="end-odo-photo-done">
                  <PhotoThumb shot={photo} testID="end-odo-photo-thumb" />
                  <Text style={s.photoNote}>{t('end.photoTaken')}</Text>
                </View>
              ) : null}
              {recorded !== null ? (
                <Text style={s.dist}>{t('end.recorded')}</Text>
              ) : dist ? (
                <Text style={s.dist} testID="end-dist">
                  {t('end.dist', { n: num(dist) })}
                </Text>
              ) : null}
            </Block>
          </>
        ) : null}
        <View style={s.end} />
      </ScrollView>
      <BottomBar primary={primary} onBlocked={say} />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri', inset })} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  label: { ...text.label, color: color.text2 },
  odoRow: { flexDirection: 'row', gap: space[8] },
  odo: {
    ...text.body,
    lineHeight: undefined,
    flex: 1,
    height: size.input,
    paddingHorizontal: space[14],
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    color: color.text,
    fontVariant: ['tabular-nums'],
  },
  // ปุ่มกล้อง 52×52 กรอบ accentFocus มุม 12 (en.readOdo)
  camBtn: {
    width: size.input,
    height: size.input,
    borderWidth: 1,
    borderColor: color.accentFocus,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoRow: { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  photoNote: { ...text.body, flex: 1, color: color.text2 },
  dist: { ...text.body, color: color.text2, fontVariant: ['tabular-nums'] },
  end: { height: space[16] },
});
