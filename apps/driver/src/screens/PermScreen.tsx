import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertDialog } from '../components/AlertDialog';
import { AppBar } from '../components/AppBar';
import { BottomBar, toastBottom } from '../components/BottomBar';
import { CheckRow } from '../components/CheckRow';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/icons.gen';
import { ListGroup, SectionLabel } from '../components/ListRow';
import { Toast, useToast } from '../components/Toast';
import { useT, type MessageKey } from '../i18n';
import type { RootStackParamList } from '../navigation/types';
import { useApp } from '../session/context';
import type { PermStatus } from '../session/permissions';
import type { PermAnswer, PermKind } from '../session/prefs';
import { color, iconSize, radius, size, space, text } from '../theme';

/** แถวสิทธิ์ตามต้นแบบ (R ใน is.perm): [kind, ไอคอน, ชื่อ, คำอธิบาย] */
const ROWS: [PermKind, IconName, MessageKey, MessageKey][] = [
  ['loc', 'map-pin', 'perm.loc', 'perm.locDesc'],
  ['cam', 'camera', 'perm.cam', 'perm.camDesc'],
  ['noti', 'bell', 'perm.noti', 'perm.notiDesc'],
];

type Answers = Record<PermKind, PermStatus>;

/** ตอบแล้ว = ให้ หรือ ปฏิเสธ (ยังไม่ถาม = ยังไม่ตอบ) */
const answered = (v: PermStatus) => v !== 'undetermined';

/**
 * "เริ่มใช้งาน" กดได้เมื่อ: ตอบเรื่องตำแหน่ง + ตอบเรื่องกล้อง + ติ๊ก PDPA
 * ต้นแบบบังคับ "อนุญาต" ตำแหน่ง — แต่ DRV-243 (spec/04) ไม่ให้ตำแหน่งยังใช้แอปได้ จึงบังคับแค่ "ตอบ" (spec/12 §3)
 */
export function permBlocker(a: Answers, pdpa: boolean): MessageKey | null {
  if (!answered(a.loc)) return 'perm.needLoc';
  if (!answered(a.cam)) return 'perm.needCam';
  if (!pdpa) return 'perm.needPdpa';
  return null;
}

/**
 * M10 สิทธิ์และ PDPA (TMS Driver App.dc.html `is.perm`) — ครั้งแรกหลังเข้าสู่ระบบ ก่อนเห็น M2
 * กด "อนุญาต" = หน้าต่างขอสิทธิ์ของระบบ (ต้นแบบจำลองด้วย dialog — ของจริงใช้ของ OS) · ปฏิเสธแล้ว = "เปิดในการตั้งค่า" (เปิดหน้าตั้งค่าเครื่อง)
 * กลับจากหน้าตั้งค่าเครื่อง → อ่านสถานะใหม่ · ประกาศความเป็นส่วนตัว = ร่าง รอทนาย (DR-27 / X-17)
 */
export function PermScreen() {
  const { t, lang } = useT();
  const { app, snap } = useApp();
  const g = app.permissions;
  const [a, setA] = useState<Answers>({
    loc: 'undetermined',
    cam: 'undetermined',
    noti: 'undetermined',
  });
  // P2D-ST6-T01 เปิดจาก M9 "สิทธิ์ของแอป" (ต้นแบบ permFrom 'me'): หัว "สิทธิ์ของแอป" + ย้อนกลับ · ไม่มีปุ่มเริ่มใช้งาน · รับทราบ PDPA แล้ว
  const fromMe = useRoute<RouteProp<RootStackParamList, 'Perm'>>().params?.fromMe === true;
  const nav = useNavigation();
  // ติ๊กผูกกับเวอร์ชันที่แสดง: ประกาศเปลี่ยนระหว่างอยู่จอนี้ = ต้องติ๊กใหม่
  const notice = snap.notice;
  const shown = notice?.version ?? '-';
  const [ticked, setTicked] = useState<string | null>(fromMe && !snap.noticeDue ? shown : null);
  const pdpa = ticked === shown;
  const [policy, setPolicy] = useState(false);
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;

  const refresh = useCallback(async () => {
    const [loc, cam, noti] = await Promise.all([g.check('loc'), g.check('cam'), g.check('noti')]);
    setA({ loc, cam, noti });
  }, [g]);

  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // ปฏิเสธแล้ว (ปุ่ม "เปิดในการตั้งค่า" ตามต้นแบบ) = เปิดหน้าตั้งค่าเครื่องจริง ตรงกับป้าย · ยังไม่เคยถาม = หน้าต่างขอสิทธิ์ของระบบ
  const ask = async (k: PermKind) => {
    if (a[k] === 'denied' || a[k] === 'blocked') {
      await g.openSettings();
      return;
    }
    const v = await g.request(k);
    setA((p) => ({ ...p, [k]: v }));
  };

  // DRV-241: แม่แบบ + ช่องที่บริษัทกรอก (ไม่กรอก = ไม่แสดงแถว)
  const company = notice?.controllerName || snap.session?.tenantName || t('policy.company');
  const fields = notice
    ? [
        t('policy.controller', { v: company }),
        notice.dpoName ? t('policy.dpo', { v: notice.dpoName }) : '',
        notice.dpoContact ? t('policy.dpoContact', { v: notice.dpoContact }) : '',
        notice.retention ? t('policy.retention', { v: notice.retention }) : '',
      ].filter(Boolean)
    : [];
  const body = t('policy.body', { company });
  const policyBody = fields.length ? `${body}\n\n${fields.join('\n')}` : body;
  const closePolicy = useCallback(() => setPolicy(false), []);
  const blocker = permBlocker(a, pdpa);
  const start = () => {
    const answers: Partial<Record<PermKind, PermAnswer>> = {};
    for (const [k] of ROWS)
      if (answered(a[k])) answers[k] = a[k] === 'granted' ? 'granted' : 'denied';
    void app.completePerm(answers, notice, lang).then((ok) => {
      if (!ok) say(t('perm.needPdpa'));
    });
  };

  return (
    <View style={s.root} testID="screen-perm">
      <AppBar
        title={t(fromMe ? 'me.perm' : 'perm.title')}
        onBack={fromMe ? () => nav.goBack() : undefined}
      />
      <ScrollView style={s.scroll}>
        <Text style={s.intro}>{t('perm.intro')}</Text>
        <SectionLabel>{t('perm.section')}</SectionLabel>
        <ListGroup>
          {ROWS.map(([k, icon, title, desc]) => {
            const v = a[k];
            return (
              <View key={k} style={s.row} testID={`perm-row-${k}`}>
                <View style={s.iconBox}>
                  <Icon n={icon} s={iconSize.lg} color={color.text2} />
                </View>
                <View style={s.mid}>
                  <Text style={s.title}>{t(title)}</Text>
                  <Text style={s.desc}>{t(desc)}</Text>
                </View>
                {v === 'granted' ? (
                  <View style={s.ok} testID={`perm-ok-${k}`}>
                    <Icon n="check" s={iconSize.sm} color={color.ok} />
                    <Text style={s.okText}>{t('perm.allowed')}</Text>
                  </View>
                ) : v === 'undetermined' ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void ask(k)}
                    style={s.allow}
                    testID={`perm-allow-${k}`}
                  >
                    <Text style={s.allowText}>{t('perm.allow')}</Text>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void ask(k)}
                    style={s.settings}
                    testID={`perm-settings-${k}`}
                  >
                    <Text style={s.settingsText}>{t('perm.openSettings')}</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
        </ListGroup>
        <SectionLabel>{t('perm.pdpaSection')}</SectionLabel>
        <ListGroup>
          <CheckRow
            testID="perm-pdpa"
            label={t('perm.pdpaAck')}
            checked={pdpa}
            onToggle={() => setTicked(pdpa ? null : shown)}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => setPolicy(true)}
            style={s.policyRow}
            testID="perm-policy"
          >
            <Text style={s.policyText}>{t('perm.policy')}</Text>
            <Icon n="chevron-right" s={iconSize.md} color={color.text3} />
          </Pressable>
        </ListGroup>
      </ScrollView>
      {fromMe ? null : (
        <BottomBar
          primary={{
            testID: 'perm-start',
            label: t('perm.start'),
            icon: 'arrow-right',
            ok: blocker === null,
            why: blocker ? t(blocker) : undefined,
            onPress: start,
          }}
          onBlocked={say}
        />
      )}
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(fromMe ? {} : { bar: 'pri' as const }), inset })}
      />
      <AlertDialog
        visible={policy}
        testID="policy-dialog"
        title={t('policy.title')}
        body={policyBody}
        buttons={[{ label: t('policy.close'), bold: true, onPress: () => setPolicy(false) }]}
        onDismiss={closePolicy}
        scroll
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // padding:16px 16px 0 · text2 · line-height 1.6
  intro: {
    ...text.body,
    color: color.text2,
    paddingTop: space[16],
    paddingHorizontal: space[16],
  },
  row: {
    minHeight: size.permRow,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[14],
    paddingVertical: space[10],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  iconBox: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mid: { flex: 1, minWidth: 0 },
  title: { ...text.rowTitle, color: color.text },
  desc: { ...text.optDesc, color: color.text2 },
  // ปุ่ม "อนุญาต": สูง 48 padding 0 16 กรอบ accentFocus มุม 999 พื้นขาว 15/600 accent
  allow: {
    height: size.touch,
    paddingHorizontal: space[16],
    borderWidth: 1,
    borderColor: color.accentFocus,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  allowText: { ...text.textButton, color: color.accent },
  ok: { flexDirection: 'row', alignItems: 'center', gap: space[4] },
  okText: { ...text.section, color: color.ok },
  // "เปิดในการตั้งค่า": ปุ่มข้อความ 48 padding 0 12 สี err
  settings: {
    minHeight: size.touch,
    paddingHorizontal: space[12],
    borderRadius: radius.pill,
    justifyContent: 'center',
    flexShrink: 0,
  },
  settingsText: { ...text.textButton, color: color.err },
  policyRow: {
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
  policyText: { ...text.rowTitle, flex: 1, color: color.accent },
});
