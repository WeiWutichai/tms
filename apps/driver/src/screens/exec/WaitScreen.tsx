import { useRoute, type RouteProp } from '@react-navigation/native';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom, type PrimaryAction } from '../../components/BottomBar';
import { SectionLabel } from '../../components/ListRow';
import { Toast, useToast } from '../../components/Toast';
import { useT } from '../../i18n';
import type { RootStackParamList } from '../../navigation/types';
import { color, size, space, text } from '../../theme';
import { hhmm, minutesBetween, stopTimes, waitMinutes } from './model';
import { HeadBlock } from './parts';
import { noticeOf, useStop } from './useStop';

/** นับเวลารอใหม่ทุก 30 วินาที (แสดงเป็นนาที) */
const TICK_MS = 30_000;

/**
 * M14 เวลารอลงของ (TMS Driver App.dc.html `is.wait` — P2D-ST4-T05 · docs/04 E2 Detention · DR-15)
 * หัว: สถานที่ + เลขงาน · ตัวเลขใหญ่ "เวลารอลงของ" (ถึงจุด → เริ่มลงของ; ยังไม่เริ่ม = ถึงตอนนี้) · แถวเวลาที่บันทึก ถึงจุด / เริ่มลงของ / ลงของเสร็จ
 * ปุ่มตามขั้น: เริ่มลงของ → ลงของเสร็จ → ยืนยันการส่ง (POD) · เริ่ม/เสร็จ = event `NOTE` + `payload.marker` (DR-15 — ไม่เพิ่มชนิด event)
 * **ไม่มีปุ่มแก้ไขเวลา** ในแอป (DR-15: แก้ในเว็บ) — ค่ารอยังคิดที่ server ตามสูตร docs (ไม่ใช้เวลาเริ่มลง)
 */
export function WaitScreen() {
  const { t } = useT();
  const { tripId, stopId } = useRoute<RouteProp<RootStackParamList, 'Wait'>>().params;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, stopId, say);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(h);
  }, []);
  if (!x.v || !x.st) {
    return (
      <View style={s.root} testID="screen-wait">
        <AppBar title="" onBack={() => x.nav.goBack()} sync={x.sync} />
      </View>
    );
  }
  const v = x.v;
  const st = x.st;
  const stop = st.stop;
  const tm = stopTimes(stop, x.jobs.events);
  const wait = waitMinutes(tm, now);
  const city = stop.site.address?.province?.trim() || stop.site.address?.district?.trim() || '';
  const label = st.label.kind === 'pickup' ? t('job.pickup') : t('job.delivery', { n: st.label.n });

  const mark = (marker: 'WORK_START' | 'WORK_FINISH') =>
    void x.save(async () => {
      const r = await x.store.record({
        tripId: v.trip.id,
        tripStopId: stop.id,
        type: 'NOTE',
        payload: { marker },
      });
      const msg = t(marker === 'WORK_START' ? 'act.workStart' : 'act.workFinish', {
        place: stop.site.name,
      });
      const n = noticeOf(r.online, msg, t('sync.savedOffline'));
      say(n.msg, n.sub);
    });

  // งานถูกปิดไปแล้ว (เช่น อีกเครื่อง/ฝ่ายจัดรถ) → ไม่มีปุ่ม
  const primary: PrimaryAction | undefined =
    st.phase === 'done'
      ? undefined
      : !tm.workStart
        ? {
            label: t('wait.start'),
            icon: 'play',
            ok: !x.busy,
            testID: 'wait-primary',
            onPress: () => mark('WORK_START'),
          }
        : !tm.workFinish
          ? {
              label: t('wait.end'),
              icon: 'check',
              ok: !x.busy,
              testID: 'wait-primary',
              onPress: () => mark('WORK_FINISH'),
            }
          : {
              label: t('wait.btnPod'),
              icon: 'clipboard-check',
              testID: 'wait-primary',
              onPress: () => x.nav.navigate('Pod', { tripId, stopId }),
            };
  const rows: [string, string | null][] = [
    [t('wait.arr'), tm.arrived],
    [t('wait.start'), tm.workStart],
    [t('wait.end'), tm.workFinish],
  ];
  return (
    <View style={s.root} testID="screen-wait">
      <AppBar title={t('wait.title', { label })} onBack={() => x.nav.goBack()} sync={x.sync} />
      <ScrollView style={s.scroll}>
        <HeadBlock title={stop.site.name} sub={[v.no, city].filter(Boolean).join(' · ')} />
        <View style={s.big}>
          <Text style={s.bigLabel}>{t('wait.dur')}</Text>
          <Text style={s.bigNum} testID="wait-dur">
            {wait === null ? t('common.dash') : t('wait.min', { n: wait })}
          </Text>
          <Text style={s.bigNote}>
            {!tm.workStart
              ? t('wait.waiting')
              : tm.workFinish
                ? t('wait.unloaded', { n: minutesBetween(tm.workStart, tm.workFinish) })
                : t('wait.unloading')}
          </Text>
        </View>
        <SectionLabel>{t('wait.section')}</SectionLabel>
        <View style={s.group}>
          {rows.map(([l, at], i) => (
            <View key={l} style={s.row} testID={`wait-row-${i}`}>
              <View style={s.flex}>
                <Text style={s.rowTitle}>{l}</Text>
                <Text style={s.rowSub}>{t('wait.srcApp')}</Text>
              </View>
              <Text style={s.time}>
                {at ? t('common.timeHm', { t: hhmm(at) ?? '' }) : t('common.dash')}
              </Text>
            </View>
          ))}
        </View>
        <Text style={s.foot}>{t('wait.foot')}</Text>
      </ScrollView>
      {primary ? <BottomBar primary={primary} onBlocked={say} /> : null}
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(primary ? { bar: 'pri' as const } : {}), inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  flex: { flex: 1 },
  // wt: พื้นขาว padding 20 16 เส้นล่าง · กลาง · gap 2 · 14 text2 / 34/600 navy 1.35 / 14 text3
  big: {
    backgroundColor: color.surface,
    paddingVertical: space[20],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    alignItems: 'center',
    gap: space[2],
  },
  bigLabel: { ...text.caption, color: color.text2 },
  bigNum: { ...text.timer, color: color.navy, fontVariant: ['tabular-nums'] },
  bigNote: { ...text.caption, color: color.text3 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  row: {
    minHeight: size.rowTall,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  rowTitle: { ...text.rowTitle, color: color.text },
  rowSub: { ...text.rowSub, color: color.text2 },
  time: { ...text.title, color: color.text, fontVariant: ['tabular-nums'] },
  foot: {
    ...text.caption,
    color: color.text3,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
  },
});
