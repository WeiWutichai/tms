import { StyleSheet, Text, View } from 'react-native';
import { useT, type MessageKey, type Params } from '../i18n';
import { color, radius, size, space, text, tone as toneOf, type Tone, iconSize } from '../theme';
import { Icon } from './Icon';
import type { IconName } from './icons.gen';

/**
 * ป้ายสถานะตาม `BM` + `B()` ของต้นแบบ: ป้ายแต่ละแบบมีโทน (KC) + ไอคอนคงที่
 * key เป็นชื่อกลาง (ไม่ใช่ข้อความไทย) — จอที่แสดงสถานะจาก API แปลงสถานะของ docs → key นี้เอง
 */
export const BADGES = {
  waitStart: { tone: 'off', icon: 'clock', label: 'badge.waitStart' },
  enRoute: { tone: 'info', icon: 'navigation', label: 'badge.enRoute' },
  arrived: { tone: 'info', icon: 'map-pin', label: 'badge.arrived' },
  sent: { tone: 'ok', icon: 'circle-check', label: 'badge.sent' },
  failed: { tone: 'err', icon: 'circle-x', label: 'badge.failed' },
  partial: { tone: 'warn', icon: 'circle-alert', label: 'badge.partial' },
  waiting: { tone: 'off', icon: 'clock', label: 'badge.waiting' },
  loaded: { tone: 'ok', icon: 'check', label: 'badge.loaded' },
  review: { tone: 'warn', icon: 'hourglass', label: 'badge.review' },
  approved: { tone: 'ok', icon: 'check', label: 'badge.approved' },
  rejected: { tone: 'err', icon: 'x', label: 'badge.rejected' },
  paid: { tone: 'ok', icon: 'banknote', label: 'badge.paid' },
  awaitAccept: { tone: 'warn', icon: 'timer', label: 'badge.awaitAccept' },
  queued: { tone: 'warn', icon: 'cloud-upload', label: 'badge.queued' },
  sendFailed: { tone: 'err', icon: 'circle-alert', label: 'badge.sendFailed' },
  expiresIn: { tone: 'warn', icon: 'alarm-clock', label: 'badge.expiresIn' },
  accepted: { tone: 'ok', icon: 'check', label: 'badge.accepted' },
  awaitReply: { tone: 'warn', icon: 'timer', label: 'badge.awaitReply' },
  // P2D-ST3-T03 (ต้นแบบไม่มี — ประกอบจาก BM เดิม: spec/04 §9 ข้อ 8 งานยกเลิก · DRV-070 งานถูกแก้ · จุดที่ฝ่ายจัดรถข้าม)
  cancelled: { tone: 'err', icon: 'x', label: 'badge.cancelled' },
  changed: { tone: 'warn', icon: 'circle-alert', label: 'badge.changed' },
  skipped: { tone: 'off', icon: 'x', label: 'badge.skipped' },
  // P2D-ST3-T04 คิวกำลังส่ง (spec/04 §19 "กำลังส่ง xx%") · P2D-ST6-T01 ใบขับขี่หมดอายุแล้ว — ประกอบจากโทน/ไอคอนของ BM
  sending: { tone: 'info', icon: 'cloud-upload', label: 'badge.sending' },
  sendingPct: { tone: 'info', icon: 'cloud-upload', label: 'badge.sendingPct' },
  expired: { tone: 'err', icon: 'circle-alert', label: 'badge.expired' },
} as const satisfies Record<string, { tone: Tone; icon: IconName; label: MessageKey }>;

export type BadgeKey = keyof typeof BADGES;

/** ป้ายที่ต้นแบบไม่มี (ประกอบจากโทน/ไอคอนของ BM — spec/12 §3 P2D-ST3-T03) — test เทียบ BM ข้ามรายการนี้ */
export const COMPOSED_BADGES: readonly BadgeKey[] = [
  'cancelled',
  'changed',
  'skipped',
  'sending',
  'sendingPct',
  'expired',
];

/** ป้ายสถานะ: สูง 26 · padding 0 10 · มุม 999 · ไอคอน 14 + ข้อความ 13/600 · สีตามโทน */
export function StatusBadge({ k, params }: { k: BadgeKey; params?: Params }) {
  const { t } = useT();
  const b = BADGES[k];
  const c = toneOf[b.tone];
  return (
    <View style={[s.badge, { backgroundColor: c.bg }]} testID={`badge-${k}`}>
      <Icon n={b.icon} s={iconSize.badge} color={c.c} />
      <Text style={[s.text, { color: c.c }]} numberOfLines={1}>
        {t(b.label, params)}
      </Text>
    </View>
  );
}

/** ตัวเลขกลมท้ายแถว list (พื้น warnSoft ตัวอักษร warn — ต้นแบบ me.links x.n) */
export function CountPill({ n }: { n: number | string }) {
  return (
    <View style={s.count}>
      <Text style={[s.countText]}>{n}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[4],
    height: size.badge,
    paddingHorizontal: space[10],
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  text: { ...text.badge },
  count: {
    minWidth: size.countRow,
    height: size.countRow,
    paddingHorizontal: space[7],
    borderRadius: radius.pill,
    backgroundColor: color.warnSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { ...text.badge, color: color.warn, fontVariant: ['tabular-nums'] },
});
