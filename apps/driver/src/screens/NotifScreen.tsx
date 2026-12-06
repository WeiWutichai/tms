import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DriverNotification } from '../api/me';
import { AppBar } from '../components/AppBar';
import { toastBottom } from '../components/BottomBar';
import { Icon } from '../components/Icon';
import { Toast, useToast } from '../components/Toast';
import { useT } from '../i18n';
import { useJobs } from '../jobs/context';
import { useApp } from '../session/context';
import { useAccount } from '../me/context';
import type { RootStackParamList } from '../navigation/types';
import { color, iconSize, size, space, text } from '../theme';
import { notifAt, notifText } from './me/format';
import { offerState } from '../ops/accept';
import { useOpsItems } from '../ops/outbox';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** ชนิดที่แตะแล้วเปิดงาน (M3) — งานยกเลิก/ถูกถอนไม่เปิด (การ์ดบน M2 แสดงสถานะยกเลิกเอง) */
const OPENS_TRIP = new Set(['NEW_JOB', 'TRIP_CHANGED', 'MESSAGE']);

/**
 * M18 ข้อความจากฝ่ายจัดรถ (TMS Driver App.dc.html `is.notif`) — P2D-ST6-T02
 * แถบหัว "ข้อความ" + ย้อนกลับ + "อ่านทั้งหมด" (ไม่มีไอคอน sync — ต้นแบบ noSync) · แถว: จุดยังไม่อ่าน 8 · หัวข้อ (600 ยังไม่อ่าน / 500) ·
 * รายละเอียด 15 text2 · เวลา 13 text3 · แตะ = อ่านแล้ว + เปิดงาน (ถ้ามีในงานวันนี้)
 * ตอบด่วน (spec/04 §20) ต้นแบบไม่มี — ยังไม่ทำ ([OPEN] spec/12 §3 P2D-ST6-T02)
 */
export function NotifScreen() {
  const { t } = useT();
  const nav = useNavigation<Nav>();
  const { jobs } = useJobs();
  const { app } = useApp();
  const { store, acc } = useAccount();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const now = app.now();
  const { items: ops } = useOpsItems();

  useEffect(() => {
    void store.refreshInbox();
  }, [store]);

  const open = (n: DriverNotification) => {
    if (!n.readAt) void store.markRead([n.id]);
    if (!n.tripId || !OPENS_TRIP.has(n.kind)) return;
    const trip = jobs.data?.trips.find((x) => x.id === n.tripId && x.status !== 'CANCELLED');
    // งานใหม่ที่ยังรอตอบรับ (M11 — ค่าตั้ง requireAcceptance) → เปิด M11 ตามต้นแบบ (`n.go === 'newjob'`)
    if (trip && n.kind === 'NEW_JOB' && offerState(jobs.data, trip, ops) === 'offer')
      nav.navigate('NewJob', { tripId: trip.id });
    else if (trip) nav.navigate('Job', { tripId: n.tripId });
    else say(t('notif.tripGone'));
  };

  return (
    <View style={s.root} testID="screen-notif">
      <AppBar
        title={t('common.notifications')}
        onBack={() => nav.goBack()}
        action={{ label: t('notif.readAll'), onPress: () => void store.markRead() }}
      />
      <ScrollView style={s.scroll}>
        {acc.items.length ? (
          <View style={s.group}>
            {acc.items.map((n) => {
              const x = notifText(t, n, now);
              const unread = !n.readAt;
              return (
                <Pressable
                  key={n.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: unread }}
                  onPress={() => open(n)}
                  style={s.row}
                  testID={`notif-${n.id}`}
                >
                  <View
                    style={[s.dot, unread ? s.dotOn : null]}
                    testID={unread ? `notif-unread-${n.id}` : undefined}
                  />
                  <View style={s.mid}>
                    <Text style={[s.title, unread ? s.titleUnread : null]}>{x.title}</Text>
                    {x.desc ? <Text style={s.desc}>{x.desc}</Text> : null}
                    <Text style={s.at}>{notifAt(t, n.createdAt, now)}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : acc.loaded ? (
          <View style={s.empty} testID="notif-empty">
            <Icon n="bell" s={iconSize.empty} color={color.muted} />
            <Text style={s.emptyTitle}>{t('notif.emptyTitle')}</Text>
            <Text style={s.emptyDesc}>{t('notif.emptyDesc')}</Text>
          </View>
        ) : null}
      </ScrollView>
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ inset })} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  // แถว (nt.list): min-height 72 · padding 12 16 · gap 14 · align flex-start · พื้นขาว · เส้นล่าง
  row: {
    minHeight: size.permRow,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space[14],
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  // จุดยังไม่อ่าน 8×8 accent (อ่านแล้ว = โปร่งใส) margin-top 9
  dot: {
    width: space[8],
    height: space[8],
    borderRadius: space[4],
    marginTop: space[8] + 1,
    backgroundColor: 'transparent',
  },
  dotOn: { backgroundColor: color.accent },
  mid: { flex: 1 },
  title: { ...text.rowTitle, color: color.text, lineHeight: text.rowTitle.fontSize * 1.5 },
  titleUnread: { ...text.button, lineHeight: text.button.fontSize * 1.5 },
  desc: { ...text.calloutDesc, color: color.text2 },
  at: {
    ...text.badge,
    fontFamily: text.rowSub.fontFamily,
    color: color.text3,
    fontVariant: ['tabular-nums'],
    lineHeight: text.badge.fontSize * 1.5,
  },
  empty: {
    paddingVertical: space[56],
    paddingHorizontal: space[24],
    alignItems: 'center',
    gap: space[8],
  },
  emptyTitle: { ...text.emptyTitle, color: color.text, textAlign: 'center' },
  emptyDesc: { ...text.body, color: color.text2, textAlign: 'center' },
});
