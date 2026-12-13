import { useFocusEffect, useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { BottomTabs } from '../../components/BottomTabs';
import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/icons.gen';
import { ListGroup } from '../../components/ListRow';
import { StatusBadge, type BadgeKey } from '../../components/StatusBadge';
import { Toast, useToast } from '../../components/Toast';
import { NetworkError, SessionExpiredError } from '../../api/errors';
import type { DriverExpenses, ExpenseEntryType, ExpenseStatus } from '../../api/types';
import { useT, type MessageKey, type T } from '../../i18n';
import { useJobs } from '../../jobs/context';
import type { RootStackParamList } from '../../navigation/types';
import { getMeta, setMeta } from '../../offline/db';
import { syncErrorKey } from '../../offline/errorText';
import { moneyNum } from '../../ops/money';
import { expensesOf, useOpsItems } from '../../ops/outbox';
import { useApp } from '../../session/context';
import { color, iconSize, radius, size, space, text } from '../../theme';
import { EndGap, goTab, KvRow, SectionHead, whenText } from './parts';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** ไอคอนตามประเภท (ต้นแบบ IC) */
export const EXP_ICON: Record<ExpenseEntryType, IconName> = {
  FUEL: 'fuel',
  TOLL: 'milestone',
  PARKING: 'square-parking',
  FINE: 'receipt',
  OTHER: 'receipt',
};
const STATUS_BADGE: Record<ExpenseStatus, BadgeKey> = {
  PENDING: 'review',
  APPROVED: 'approved',
  REJECTED: 'rejected',
};
const CACHE_KEY = 'ops.expenses';

export interface ExpRow {
  key: string;
  type: ExpenseEntryType;
  amount: string;
  badge: BadgeKey;
  occurredAt: string;
  liters: string | null;
  odometerKm: number | null;
  note: string | null;
  /** รายการในเครื่องที่ server ไม่รับ: เหตุผล (เจาะจงถ้า server บอกรหัส — UAT 13 ธ.ค. 2569) · แก้/นำออกที่คิวส่งข้อมูล */
  why: MessageKey | null;
}

/**
 * รายการที่แสดง: ในเครื่องที่ยังไม่ถึง server (รอส่ง / ส่งไม่ได้ / ส่งแล้วแต่ยังไม่อยู่ในรายการที่ดึงมา) + รายการจาก server
 * เรียงใหม่สุดก่อน
 */
export function expenseRows(
  server: DriverExpenses | null,
  local: ReturnType<typeof expensesOf>,
): ExpRow[] {
  const seen = new Set((server?.expenses ?? []).map((x) => x.clientEventId).filter(Boolean));
  const rows: ExpRow[] = [];
  for (const x of local) {
    if (seen.has(x.clientEventId)) continue;
    const st = x.extra?.expense?.status;
    rows.push({
      key: x.clientEventId,
      type: x.body.entryType,
      amount: x.body.amount,
      badge:
        x.state === 'failed'
          ? 'sendFailed'
          : x.state === 'synced'
            ? STATUS_BADGE[st ?? 'PENDING']
            : 'queued',
      occurredAt: x.body.occurredAt,
      liters: x.body.liters ?? null,
      odometerKm: x.body.odometerKm ?? null,
      note: x.body.note ?? null,
      why: x.state === 'failed' ? syncErrorKey(x.error) : null,
    });
  }
  for (const x of server?.expenses ?? [])
    rows.push({
      key: x.id,
      type: x.entryType,
      amount: x.amount,
      badge: STATUS_BADGE[x.status],
      occurredAt: x.occurredAt,
      liters: x.liters,
      odometerKm: x.odometerKm,
      note: x.status === 'REJECTED' ? x.rejectReason : null,
      why: null,
    });
  return rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export const baht = (t: T, s: string) => t('money.baht', { v: moneyNum(s) });

/**
 * M8 เบิกเงิน / น้ำมัน (ต้นแบบ `is.adv` — P2D-ST5-T05 · docs/04 E2 M8 · F7 Cash advance)
 * เงินเบิกคงเหลือ + ได้รับ/ใช้ไป · ค่าใช้จ่ายที่ส่ง (รอส่ง/รอตรวจ/อนุมัติ/ปฏิเสธ + เหตุผล) · "บันทึกค่าใช้จ่าย" → M15
 * ข้อมูลจาก `GET /v1/driver/expenses` (เก็บในเครื่องไว้แสดงตอนออฟไลน์) + รายการในคิว · "ขอเบิกเพิ่ม" ต้นแบบไม่มี (DR-21)
 */
export function AdvScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const { items } = useOpsItems();
  const [data, setData] = useState<DriverExpenses | null>(null);
  const notice = useRoute<RouteProp<RootStackParamList, 'Adv'>>().params?.notice;
  useEffect(() => {
    if (notice) say(notice.msg, notice.sub);
  }, [notice, say]);

  const load = useCallback(async () => {
    const db = app.workspace()?.db ?? null;
    try {
      const d = await app.api.expenses();
      setData(d);
      if (db) await setMeta(db, CACHE_KEY, JSON.stringify(d)).catch(() => undefined);
    } catch (e) {
      if (e instanceof SessionExpiredError) app.noteError(e);
      else if (!(e instanceof NetworkError)) app.onError(e);
      const v = db ? await getMeta(db, CACHE_KEY).catch(() => null) : null;
      if (v) setData(JSON.parse(v) as DriverExpenses);
    }
  }, [app]);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const rows = useMemo(() => expenseRows(data, expensesOf(items)), [data, items]);
  const sum = data?.summary ?? { received: '0', used: '0', balance: '0' };
  const cur = data?.current ?? null;

  return (
    <View style={s.root} testID="screen-adv">
      <AppBar
        title={t('adv.title')}
        sync={{
          pending: jobs.pending,
          online: jobs.online,
          onPress: () => nav.navigate('Queue'),
        }}
      />
      <ScrollView style={s.scroll}>
        <View style={s.top}>
          <Text style={s.topLabel}>{t('adv.remain')}</Text>
          <Text style={s.remain} testID="adv-remain">
            {baht(t, sum.balance)}
          </Text>
          <Text style={s.topRef}>
            {!cur
              ? t('adv.noAdvance')
              : cur.tripNo
                ? t('adv.ref', { adv: cur.advanceNo, trip: cur.tripNo })
                : cur.advanceNo}
          </Text>
        </View>
        <ListGroup>
          <KvRow k={t('adv.received')} v={baht(t, sum.received)} testID="adv-received" />
          <KvRow k={t('adv.used')} v={baht(t, sum.used)} testID="adv-used" />
        </ListGroup>
        <SectionHead label={t('adv.expenses')} />
        <ListGroup>
          {rows.length === 0 ? (
            <View style={s.empty}>
              <Text style={s.emptyText}>{t('adv.empty')}</Text>
            </View>
          ) : (
            rows.map((r) => (
              <View key={r.key} style={s.row} testID={`exp-row-${r.key}`}>
                <View style={s.icon}>
                  <Icon n={EXP_ICON[r.type]} s={iconSize.lg} color={color.text2} />
                </View>
                <View style={s.mid}>
                  <Text style={s.rowTitle}>{t(`exp.${r.type}`)}</Text>
                  <Text style={s.rowSub}>
                    {[
                      whenText(t, r.occurredAt),
                      r.liters ? t('adv.metaL', { v: r.liters }) : null,
                      r.odometerKm != null
                        ? t('adv.metaOdo', { v: r.odometerKm.toLocaleString('en-US') })
                        : null,
                      r.note,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  {r.why ? (
                    <Text style={s.rowErr} testID={`exp-row-why-${r.key}`}>
                      {t(r.why)}
                    </Text>
                  ) : null}
                </View>
                <View style={s.right}>
                  <Text style={s.amt}>{baht(t, r.amount)}</Text>
                  <StatusBadge k={r.badge} />
                </View>
              </View>
            ))
          )}
        </ListGroup>
        <EndGap />
      </ScrollView>
      <BottomBar
        withTabs
        onBlocked={say}
        primary={{
          testID: 'adv-add',
          label: t('adv.add'),
          icon: 'plus',
          onPress: () => nav.navigate('Exp'),
        }}
      />
      <BottomTabs current="adv" onChange={(k) => goTab(nav, k, 'adv')} bottomInset={inset} />
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ bar: 'pri', tabs: true, inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // ยอดคงเหลือ (ad.remain): พื้นขาว padding 20 16 16 · gap 2 · ป้าย 14 text2 · ยอด 28/600 accent · อ้างอิง 14 text3
  top: {
    backgroundColor: color.surface,
    paddingTop: space[20],
    paddingHorizontal: space[16],
    paddingBottom: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[2],
  },
  topLabel: { ...text.caption, color: color.text2 },
  remain: { ...text.balance, color: color.accent, fontVariant: ['tabular-nums'] },
  topRef: { ...text.caption, color: color.text3, fontVariant: ['tabular-nums'] },
  // แถวค่าใช้จ่าย (ad.exps): min-height 72 · วง 40 มุม 12 chip · ขวา ยอด 600 + ป้าย
  row: {
    minHeight: size.row + space[16],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  icon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mid: { flex: 1, minWidth: 0 },
  rowTitle: { ...text.rowTitle, color: color.text },
  rowSub: { ...text.rowSub, color: color.text2, fontVariant: ['tabular-nums'] },
  // เหตุผลที่ส่งไม่ได้ — แบบเดียวกับแถวคิวส่งข้อมูล (qu.pend: บรรทัดรองสีแดง)
  rowErr: { ...text.rowSub, color: color.err },
  right: { alignItems: 'flex-end', gap: space[4] },
  amt: { ...text.button, color: color.text, fontVariant: ['tabular-nums'] },
  empty: {
    minHeight: size.row,
    justifyContent: 'center',
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  emptyText: { ...text.body, color: color.text3 },
});
