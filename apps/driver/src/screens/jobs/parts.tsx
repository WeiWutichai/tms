import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Callout } from '../../components/Callout';
import { Icon } from '../../components/Icon';
import type { IconName } from '../../components/icons.gen';
import { OutlineButton } from '../../components/OutlineButton';
import { StatusBadge } from '../../components/StatusBadge';
import { useT } from '../../i18n';
import type { StopView, TripView } from '../../jobs/derive';
import { addressText } from '../../jobs/links';
import { color, iconSize, radius, size, space, text } from '../../theme';
import { cardMeta, num } from './format';

/** S2 GPS ปิด (ต้นแบบ `CO('err', 'GPS ปิดอยู่', …, 'เปิด GPS', …, 'locate-off')`) — แสดงบนทุกจอของงานเมื่อมีงานค้าง (DRV-251) */
export function GpsCallout({ onEnable }: { onEnable: () => void }) {
  const { t } = useT();
  return (
    <Callout
      tone="err"
      icon="locate-off"
      title={t('gps.title')}
      desc={t('gps.desc')}
      action={t('gps.enable')}
      onAction={onEnable}
    />
  );
}

/**
 * การ์ดงานใน M2 (`hm.cards`): กำลังทำ = พื้น accentSoft กรอบ 2 accent · อื่น = พื้นขาว กรอบ 1 line · มุม 16 · padding 14/16 · gap 6
 * เลขงาน 16/500 accent + ป้าย · ลูกค้า 17/600 · ต้นทาง → ปลายทาง 16/500 · นัด/จุดส่ง/น้ำหนัก 14 text2
 * งานยกเลิก: ขีดฆ่า + ป้าย "ยกเลิกโดยฝ่ายจัดรถ" (spec/04 §9 ข้อ 8) · งานถูกแก้: ป้าย "มีการแก้ไข" จนกว่าจะรับทราบใน M3 (DRV-070)
 */
export function JobCard({
  v,
  changed,
  onPress,
}: {
  v: TripView;
  changed: boolean;
  onPress: () => void;
}) {
  const { t } = useT();
  const active = v.phase === 'active';
  const strike = v.phase === 'cancelled' ? s.strike : null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[s.card, active ? s.cardActive : s.cardIdle]}
      testID={`job-card-${v.trip.id}`}
    >
      <View style={s.cardTop}>
        <Text style={[s.cardNo, strike]} numberOfLines={1}>
          {v.no}
        </Text>
        <StatusBadge k={changed && v.phase !== 'cancelled' ? 'changed' : v.badge} />
      </View>
      {v.customer ? <Text style={[s.cardCust, strike]}>{v.customer}</Text> : null}
      <View style={s.route}>
        <Text style={[s.routeText, strike]} numberOfLines={1}>
          {v.from}
        </Text>
        <Icon n="arrow-right" s={iconSize.sm} color={color.text3} />
        <Text style={[s.routeText, strike]} numberOfLines={1}>
          {v.to}
        </Text>
      </View>
      <Text style={s.meta}>{cardMeta(t, v)}</Text>
    </Pressable>
  );
}

/** วงจุดใน stepper (`p.di/dbg/dbd/dfg` ของต้นแบบ) */
function dotLook(
  st: StopView,
  current: boolean,
): { icon: IconName; bg: string; bd: string; fg: string } {
  if (st.phase === 'done') {
    const bg =
      st.result === 'partial'
        ? color.warn
        : st.result === 'failed'
          ? color.err
          : st.result === 'skipped'
            ? color.off
            : color.ok;
    const icon: IconName =
      st.result === 'partial'
        ? 'minus'
        : st.result === 'failed' || st.result === 'skipped'
          ? 'x'
          : 'check';
    return { icon, bg, bd: 'transparent', fg: color.onAccent };
  }
  if (current)
    return { icon: 'navigation', bg: color.accent, bd: 'transparent', fg: color.onAccent };
  return { icon: 'circle', bg: color.surface, bd: color.muted, fg: color.muted };
}

/**
 * จุดหนึ่งใน M3 (`jb.stops`): คอลัมน์ 32 (วง 28 + เส้นเชื่อม 2) | การ์ด มุม 16 padding 14 gap 6 (จุดปัจจุบันกรอบ 2 accent)
 * ป้ายลำดับ 14/600 text2 + ป้ายสถานะ · ชื่อ 17/600 · ที่อยู่ 15 text2
 * จุดปัจจุบัน: ปุ่ม นำทาง/โทร (grid 2) · ผู้ติดต่อ + เบอร์ · รายการสินค้า + จำนวนแผน · หมายเหตุหน้างาน
 */
export function StopStep({
  st,
  current,
  last,
  hidePhone,
  onNav,
  onCall,
}: {
  st: StopView;
  current: boolean;
  last: boolean;
  hidePhone: boolean;
  onNav: () => void;
  onCall: () => void;
}) {
  const { t } = useT();
  const d = dotLook(st, current);
  const site = st.stop.site;
  const addr = addressText(site.address);
  const items = st.stop.deliveryOrders.flatMap((o) => o.lines);
  const label = st.label.kind === 'pickup' ? t('job.pickup') : t('job.delivery', { n: st.label.n });
  return (
    <View style={s.step} testID={`stop-${st.stop.id}`}>
      <View style={s.rail}>
        <View style={[s.dot, { backgroundColor: d.bg, borderColor: d.bd }]}>
          <Icon n={d.icon} s={iconSize.badge} color={d.fg} />
        </View>
        <View
          style={[
            s.line,
            { backgroundColor: last ? 'transparent' : st.phase === 'done' ? color.ok : color.line },
          ]}
        />
      </View>
      <View style={s.stepBody}>
        <View style={[s.stopCard, current ? s.stopCur : s.stopIdle]}>
          <View style={s.cardTop}>
            <Text style={s.stopKey}>{label}</Text>
            <StatusBadge k={st.badge} />
          </View>
          <Text style={s.stopName}>{site.name}</Text>
          {addr ? <Text style={s.addr}>{addr}</Text> : null}
          {current ? (
            <>
              <View style={s.btns}>
                <OutlineButton
                  grow
                  icon="navigation"
                  label={t('job.nav')}
                  onPress={onNav}
                  testID="job-nav"
                />
                <OutlineButton
                  grow
                  icon="phone"
                  label={t('job.call')}
                  onPress={onCall}
                  testID="job-call"
                />
              </View>
              {site.contact ? (
                <View style={s.contact}>
                  <Icon n="user-round" s={iconSize.sm} color={color.text3} />
                  <Text style={[s.item, s.flex]}>{site.contact.name}</Text>
                  {site.contact.phone && !hidePhone ? (
                    <Text style={s.phone} testID="job-contact-phone">
                      {site.contact.phone}
                    </Text>
                  ) : null}
                </View>
              ) : null}
              {items.map((it) => (
                <View key={it.id} style={s.itemRow}>
                  <Text style={[s.item, s.flex]}>{it.description}</Text>
                  <Text style={s.qty}>{`${num(it.qtyPlanned)} ${it.unit}`}</Text>
                </View>
              ))}
              {site.notes ? (
                <View style={s.note}>
                  <View style={s.noteIcon}>
                    <Icon n="message-square-text" s={iconSize.sm} color={color.text3} />
                  </View>
                  <Text style={[s.noteText, s.flex]}>{site.notes}</Text>
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  strike: { textDecorationLine: 'line-through' },
  card: {
    borderRadius: radius.lg,
    paddingVertical: space[14],
    paddingHorizontal: space[16],
    gap: space[6],
  },
  cardIdle: { backgroundColor: color.surface, borderWidth: 1, borderColor: color.line },
  cardActive: { backgroundColor: color.accentSoft, borderWidth: 2, borderColor: color.accent },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  cardNo: { ...text.cardNo, flex: 1, color: color.accent, fontVariant: ['tabular-nums'] },
  cardCust: { ...text.title, color: color.text },
  route: { flexDirection: 'row', alignItems: 'center', gap: space[6] },
  routeText: { ...text.cardNo, color: color.text, flexShrink: 1 },
  meta: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
  // stepper
  step: { flexDirection: 'row', gap: space[10] },
  rail: { width: size.stepCol, alignItems: 'center' },
  dot: {
    width: size.stepDot,
    height: size.stepDot,
    borderRadius: radius.pill,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  line: { flex: 1, width: size.stepLine, minHeight: size.stepLineMin },
  stepBody: { flex: 1, minWidth: 0, paddingBottom: space[12] },
  stopCard: {
    backgroundColor: color.surface,
    borderRadius: radius.lg,
    padding: space[14],
    gap: space[6],
  },
  stopIdle: { borderWidth: 1, borderColor: color.line },
  stopCur: { borderWidth: 2, borderColor: color.accent },
  stopKey: { ...text.section, flex: 1, color: color.text2 },
  stopName: { ...text.stopName, color: color.text },
  addr: { ...text.addr, color: color.text2 },
  btns: { flexDirection: 'row', gap: space[8], marginTop: space[4] },
  contact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[8],
    paddingVertical: space[8],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
  },
  phone: { ...text.addr, color: color.text2, fontVariant: ['tabular-nums'] },
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: space[10],
    paddingVertical: space[6],
  },
  item: { ...text.addr, color: color.text },
  qty: { ...text.addrStrong, color: color.text, fontVariant: ['tabular-nums'] },
  note: {
    flexDirection: 'row',
    gap: space[8],
    paddingTop: space[6],
    borderTopWidth: 1,
    borderTopColor: color.lineSoft,
  },
  noteIcon: { marginTop: space[3] },
  noteText: { ...text.addr, color: color.text2 },
});
