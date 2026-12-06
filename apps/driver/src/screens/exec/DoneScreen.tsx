import { useRoute, type RouteProp } from '@react-navigation/native';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/ListRow';
import { Toast, useToast } from '../../components/Toast';
import { useT } from '../../i18n';
import type { RootStackParamList } from '../../navigation/types';
import { color, iconSize, radius, size, space, text, tone } from '../../theme';
import { num } from '../jobs/format';
import { useJobActions } from '../jobs/useJobActions';
import { SumRow } from './parts';
import { useStop } from './useStop';

/**
 * M5 สรุปการส่ง (TMS Driver App.dc.html `is.done` — P2D-ST4-T03 · docs/04 E2 M5)
 * วงไอคอน 40 (สำเร็จ = ok check · บางส่วน = warn minus · ไม่สำเร็จ = err x) + หัว 22/600 + สถานที่ · สรุป · จุดถัดไป
 * ออฟไลน์ = callout warn "บันทึกแล้ว จะส่งเมื่อมีสัญญาณ" + จำนวนรอส่ง · ไม่มีปุ่มย้อนกลับ (ยืนยันแล้วแก้จากแอปไม่ได้ — DRV-164)
 * "ไปจุดถัดไป" = DEPART จุดถัดไป → M3 · ไม่มีจุดเหลือ = "จบเที่ยว" → M16 · ปุ่มรอง "กลับหน้างานวันนี้"
 */
export function DoneScreen() {
  const { t } = useT();
  const { tripId, stopId, summary: d } = useRoute<RouteProp<RootStackParamList, 'Done'>>().params;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, stopId, say);
  const actions = useJobActions(say);
  const v = x.v;
  const next = v && v.phase !== 'cancelled' ? (v.stops[v.cur] ?? null) : null;
  const k = d.kind === 'ok' ? 'ok' : d.kind === 'part' ? 'warn' : 'err';
  const rows: [string, string][] =
    d.kind === 'ok'
      ? [
          [t('done.time'), t('common.timeHm', { t: d.at })],
          [t('done.receiver'), d.receiver ?? t('common.dash')],
          [t('done.photos'), t('done.photosN', { n: d.photos })],
          [t('done.items'), t('done.itemsV', { n: d.items, q: num(d.qty) })],
          [t('done.wait'), d.waitMin === null ? t('common.dash') : t('wait.min', { n: d.waitMin })],
        ]
      : [
          [t('done.time'), t('common.timeHm', { t: d.at })],
          [t('done.reason'), d.reason ?? t('common.dash')],
          [t('done.delivered'), t('done.unitsV', { q: num(d.qty) })],
          [t('done.left'), d.after ?? t('common.dash')],
          [t('done.photos'), t('done.photosN', { n: d.photos })],
        ];
  const addr = next?.stop.site.address;
  const nextAd = addr ? [addr.line1, addr.district, addr.province].filter(Boolean).join(' ') : '';
  const goNext = () =>
    void (async () => {
      if (!v) return;
      const n = await actions.depart(v, false, true);
      x.nav.navigate('Job', n ? { tripId, notice: n } : { tripId });
    })();
  return (
    <View style={s.root} testID="screen-done">
      <AppBar title={t('done.title')} sync={x.sync} />
      <ScrollView style={s.scroll}>
        {!x.jobs.online ? (
          <Callout
            tone="warn"
            icon="cloud-off"
            title={t('done.offline')}
            desc={t('done.offlineDesc', { n: x.jobs.pending })}
          />
        ) : null}
        <View style={s.head}>
          <View style={[s.icon, { backgroundColor: tone[k].bg }]}>
            <Icon
              n={d.kind === 'ok' ? 'check' : d.kind === 'part' ? 'minus' : 'x'}
              s={iconSize.lg}
              color={tone[k].c}
            />
          </View>
          <View>
            <Text style={s.title}>
              {t(d.kind === 'ok' ? 'done.ok' : d.kind === 'part' ? 'done.part' : 'done.fail')}
            </Text>
            <Text style={s.place}>{d.place}</Text>
          </View>
        </View>
        <SectionLabel>{t('done.sum')}</SectionLabel>
        <View style={s.group}>
          {rows.map(([a, b]) => (
            <SumRow key={a} k={a} v={b} />
          ))}
        </View>
        {next ? (
          <>
            <SectionLabel>{t('done.next')}</SectionLabel>
            <View style={s.group}>
              <View style={s.nextRow} testID="done-next">
                <View style={s.nextIcon}>
                  <Icon n="map-pin" s={iconSize.lg} color={color.accent} />
                </View>
                <View style={s.flex}>
                  <Text style={s.nextName}>{next.stop.site.name}</Text>
                  {nextAd ? <Text style={s.nextAd}>{nextAd}</Text> : null}
                </View>
              </View>
            </View>
          </>
        ) : null}
      </ScrollView>
      <BottomBar
        primary={
          next
            ? {
                label: t('done.goNext'),
                icon: 'navigation',
                ok: !actions.busy,
                testID: 'done-primary',
                onPress: goNext,
              }
            : {
                label: t('job.end'),
                icon: 'flag',
                testID: 'done-primary',
                onPress: () => x.nav.navigate('End', { tripId }),
              }
        }
        secondary={{ label: t('done.home'), onPress: () => x.nav.navigate('Home') }}
        onBlocked={say}
      />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri+sec', inset })} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  flex: { flex: 1 },
  // dn: พื้นขาว padding 20 16 เส้นล่าง gap 14 · วง 40 · หัว 22/600 1.35 + สถานที่ text2
  head: {
    backgroundColor: color.surface,
    paddingVertical: space[20],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
  },
  icon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { ...text.h1, color: color.text },
  place: { ...text.body, color: color.text2 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  nextRow: {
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
  nextIcon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nextName: { ...text.button, color: color.text },
  nextAd: { ...text.rowSub, color: color.text2 },
});
