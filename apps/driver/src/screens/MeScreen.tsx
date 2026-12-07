import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AlertDialog } from '../components/AlertDialog';
import { AppBar } from '../components/AppBar';
import { toastBottom } from '../components/BottomBar';
import { BottomTabs, type TabKey } from '../components/BottomTabs';
import { Icon } from '../components/Icon';
import { ListGroup, ListRow, SectionLabel } from '../components/ListRow';
import { Segmented } from '../components/Segmented';
import { StatusBadge } from '../components/StatusBadge';
import { Toast, useToast } from '../components/Toast';
import { resolveAppVersion } from '../config';
import { LANGS, useT, type MessageKey } from '../i18n';
import { useJobs } from '../jobs/context';
import { useAccount } from '../me/context';
import type { RootStackParamList } from '../navigation/types';
import type { SignOutCheck } from '../offline/sync';
import { useApp } from '../session/context';
import { color, iconSize, size, space, text } from '../theme';
import { daysUntil, thaiDate } from './me/format';
import { goTab } from './ops/parts';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** plan/14 P2D-ST6-T01: เตือนใบขับขี่เมื่อเหลือ ≤ 30 วัน (ต้นแบบ "หมดใน 25 วัน" สีส้ม) */
export const LICENCE_WARN_DAYS = 30;

/** อักษรย่อในวงกลม (ต้นแบบ "สช" จาก "สมชาย ใจดี") */
export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? '')
    .join('');
}

const unsent = (c: SignOutCheck) => c.pending + c.failed + c.pendingFiles + c.failedFiles;

type Dialog =
  | { kind: 'logout' }
  | { kind: 'switch' }
  | { kind: 'blocked'; n: number; failed: number; switching: boolean }
  | null;

/**
 * M9 ของฉัน (TMS Driver App.dc.html `is.me`) — P2D-ST6-T01 · แท็บล่าง "ของฉัน"
 * หัว: วงชื่อย่อ + ชื่อ + ประเภทคนขับ · บริษัท · เดือนนี้ (เที่ยว / กม. / จุดส่งสำเร็จ — ค่าเที่ยวซ่อนตาม DR-17) · ใบจ่ายค่าเที่ยวซ่อน (DR-17) ·
 * รถประจำ · เอกสาร: ใบขับขี่ (เลขปิดบางส่วน + วันหมด + เตือน ≤ 30 วัน) · ตั้งค่า: ภาษา / สิทธิ์ของแอป / ข้อความ / คิวส่งข้อมูล /
 * การส่งตำแหน่ง (DRV-242) · สลับบริษัท (> 1 บริษัท) · ออกจากระบบ (DRV-246 คิวค้าง = ไม่ออก) + เวอร์ชัน
 * ส่วนที่ต้นแบบไม่มี (รถประจำ / บริษัท / การส่งตำแหน่ง) ประกอบจากแถวรายการเดิม — [DECISION] spec/12 §3 P2D-ST6-T01
 */
export function MeScreen() {
  const { t, lang, setLang } = useT();
  const { app, snap } = useApp();
  const { jobs } = useJobs();
  const { store, acc } = useAccount();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [tenants, setTenants] = useState(1);
  const [tracking, setTracking] = useState(app.gps()?.status().tracking ?? false);

  useEffect(() => {
    void store.refreshMe();
    void app.tenantCount().then(setTenants, () => undefined);
    const g = app.gps();
    if (!g) return;
    setTracking(g.status().tracking);
    return g.onChange(() => setTracking(g.status().tracking));
  }, [app, store]);

  const me = acc.me;
  const name = me?.driver.name ?? '';
  const company = me?.tenant.name ?? snap.session?.tenantName ?? '';
  const emp = me ? t(`me.emp.${me.driver.employmentType}` as MessageKey) : '';
  const now = app.now();

  const go = (k: TabKey) => goTab(nav, k, 'me');

  // ใบขับขี่
  const lic = me?.driver;
  const licDays = lic?.licenceExpiresOn ? daysUntil(lic.licenceExpiresOn, now) : null;
  const licTitle = lic?.licenceClass
    ? t('me.licence', { cls: t(`licence.${lic.licenceClass}` as MessageKey) })
    : t('me.licenceAny');
  const licSub = lic?.licenceExpiresOn
    ? me?.licenceNoMasked
      ? t('me.licenceSub', { no: me.licenceNoMasked, date: thaiDate(t, lic.licenceExpiresOn) })
      : t('me.licenceNoNo', { date: thaiDate(t, lic.licenceExpiresOn) })
    : t('me.licenceUnknown');

  const m = me?.month;
  const stats: [string, string][] = m
    ? [
        [String(m.trips), t('me.stTrips')],
        [Number(m.km).toLocaleString('en-US', { maximumFractionDigits: 1 }), t('me.stKm')],
        [
          t('me.stStopsV', { done: m.stopsDone, total: m.stopsDone + m.stopsFailed }),
          t('me.stStops'),
        ],
      ]
    : [];

  /** DRV-246: ส่งคิวก่อน · ยังค้าง = ไม่ออก (บอกจำนวน + ปุ่ม "ส่งตอนนี้" → M17) */
  const leave = async (switching: boolean) => {
    setDialog(null);
    setBusy(true);
    try {
      const r = switching ? await app.switchCompany() : await app.signOut();
      if (!r.ok)
        setDialog({
          kind: 'blocked',
          n: unsent(r.check),
          failed: r.check.failed + r.check.failedFiles,
          switching,
        });
    } catch (e) {
      app.noteError(e);
      say(t('apiErr.generic'));
    } finally {
      setBusy(false);
    }
  };

  /** ก่อนเปิด dialog ยืนยัน: มีคิวค้าง = บอกทันที (ไม่ต้องรอกดยืนยัน) */
  const ask = async (kind: 'logout' | 'switch') => {
    const c = await app
      .engine()
      ?.signOutCheck()
      .catch(() => null);
    if (c && !c.safe)
      setDialog({
        kind: 'blocked',
        n: unsent(c),
        failed: c.failed + c.failedFiles,
        switching: kind === 'switch',
      });
    else setDialog({ kind });
  };

  return (
    <View style={s.root} testID="screen-me">
      <AppBar
        title={t('me.title')}
        sync={{ pending: jobs.pending, online: jobs.online, onPress: () => nav.navigate('Queue') }}
      />
      <ScrollView style={s.scroll}>
        <View style={s.head}>
          <View style={s.avatar}>
            <Text style={s.avatarText}>{initials(name)}</Text>
          </View>
          <View style={s.headMid}>
            <Text style={s.name}>{name}</Text>
            <Text style={s.headSub}>{[emp, company].filter(Boolean).join(' · ')}</Text>
          </View>
        </View>

        {m ? (
          <>
            <SectionLabel>{t('me.month')}</SectionLabel>
            <View style={s.grid} testID="me-month">
              {stats.map(([v, l], i) => (
                <View key={l} style={[s.cell, i < stats.length - 1 ? s.cellLine : null]}>
                  <Text style={s.cellV}>{v}</Text>
                  <Text style={s.cellL}>{l}</Text>
                </View>
              ))}
            </View>
          </>
        ) : null}

        <SectionLabel>{t('me.vehicleSec')}</SectionLabel>
        <ListGroup>
          <ListRow
            icon="truck"
            title={me?.driver.defaultVehiclePlate ?? t('me.noVehicle')}
            sub={me?.defaultVehicleType ?? undefined}
            testID="me-vehicle"
          />
        </ListGroup>

        <SectionLabel>{t('me.docs')}</SectionLabel>
        <ListGroup>
          <ListRow
            icon="id-card"
            title={licTitle}
            sub={licSub}
            testID="me-licence"
            right={
              licDays === null ? null : licDays < 0 ? (
                <StatusBadge k="expired" />
              ) : licDays <= LICENCE_WARN_DAYS ? (
                <StatusBadge k="expiresIn" params={{ n: licDays }} />
              ) : null
            }
          />
        </ListGroup>

        <SectionLabel>{t('me.settings')}</SectionLabel>
        <ListGroup>
          <View style={s.langRow}>
            <Text style={s.langLabel}>{t('me.lang')}</Text>
            <Segmented
              testID="me-lang"
              options={LANGS.map((l) => [l, t(`lang.${l}` as MessageKey)] as const)}
              value={lang}
              onChange={setLang}
            />
          </View>
          <ListRow
            title={t('me.perm')}
            chevron
            onPress={() => nav.navigate('Perm', { fromMe: true })}
            testID="me-perm"
          />
          <ListRow
            title={t('me.notif')}
            count={acc.unread || undefined}
            chevron
            onPress={() => nav.navigate('Notif')}
            testID="me-notif"
          />
          <ListRow
            title={t('me.queue')}
            count={jobs.pending || undefined}
            chevron
            onPress={() => nav.navigate('Queue')}
            testID="me-queue"
          />
          <ListRow
            title={t('me.gps')}
            sub={t(tracking ? 'me.gpsOn' : 'me.gpsOff')}
            testID="me-gps"
          />
          {tenants > 1 ? (
            <ListRow
              title={t('me.switch')}
              sub={company}
              chevron
              onPress={() => void ask('switch')}
              testID="me-switch"
            />
          ) : null}
        </ListGroup>

        <View style={s.foot}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void ask('logout')}
            style={s.logout}
            testID="me-logout"
          >
            <Icon n="log-out" s={iconSize.md} color={color.err} />
            <Text style={s.logoutText}>{t('me.logout')}</Text>
          </Pressable>
          <Text style={s.version}>{t('me.version', { v: resolveAppVersion() })}</Text>
        </View>
      </ScrollView>
      <BottomTabs current="me" onChange={go} bottomInset={inset} />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ tabs: true, inset })} />
      <AlertDialog
        visible={dialog?.kind === 'logout'}
        testID="dialog-logout"
        title={t('logout.title')}
        body={t('logout.body')}
        onDismiss={() => setDialog(null)}
        buttons={[
          {
            label: t('me.logout'),
            danger: true,
            bold: true,
            testID: 'dialog-logout-ok',
            onPress: () => void leave(false),
          },
          { label: t('common.cancel'), onPress: () => setDialog(null) },
        ]}
      />
      <AlertDialog
        visible={dialog?.kind === 'switch'}
        testID="dialog-switch"
        title={t('switch.title')}
        body={t('switch.body', { company })}
        onDismiss={() => setDialog(null)}
        buttons={[
          {
            label: t('switch.title'),
            bold: true,
            testID: 'dialog-switch-ok',
            onPress: () => void leave(true),
          },
          { label: t('common.cancel'), onPress: () => setDialog(null) },
        ]}
      />
      <AlertDialog
        visible={dialog?.kind === 'blocked'}
        testID="dialog-logout-blocked"
        title={t(dialog?.kind === 'blocked' && dialog.switching ? 'switch.title' : 'logout.title')}
        body={
          dialog?.kind === 'blocked'
            ? [
                t(dialog.switching ? 'switch.blockedBody' : 'logout.blockedBody', { n: dialog.n }),
                dialog.failed ? t('logout.refused') : '',
              ]
                .filter(Boolean)
                .join('\n')
            : ''
        }
        onDismiss={() => setDialog(null)}
        buttons={[
          {
            label: t('logout.sendNow'),
            bold: true,
            testID: 'dialog-logout-send',
            onPress: () => {
              setDialog(null);
              nav.navigate('Queue');
            },
          },
          { label: t('common.cancel'), onPress: () => setDialog(null) },
        ]}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // หัว (me): พื้นขาว · padding 16 · เส้นล่าง · gap 14 · วง 52 accent ตัวอักษร 18/600 ขาว
  head: {
    backgroundColor: color.surface,
    padding: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    flexDirection: 'row',
    gap: space[14],
    alignItems: 'center',
  },
  avatar: {
    width: size.avatar,
    height: size.avatar,
    borderRadius: size.avatar / 2,
    backgroundColor: color.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { ...text.appBar, color: color.onAccent },
  headMid: { flex: 1 },
  name: { ...text.appBar, color: color.text },
  headSub: { ...text.rowSub, color: color.text2 },
  // เดือนนี้: grid 3 ช่อง · พื้นขาว · เส้นบน/ล่าง · ช่อง padding 14 16 gap 2 · ค่า 20/600 · ป้าย 13 text2
  grid: {
    flexDirection: 'row',
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.lineSoft,
  },
  cell: {
    flex: 1,
    paddingVertical: space[14],
    paddingHorizontal: space[16],
    gap: space[2],
  },
  cellLine: { borderRightWidth: 1, borderRightColor: color.lineSoft },
  cellV: { ...text.stat, color: color.text, fontVariant: ['tabular-nums'] },
  cellL: { ...text.badge, fontFamily: text.rowSub.fontFamily, color: color.text2 },
  // ภาษา: แถว 56 · ชื่อ 16/500 · segmented ชิดขวา
  langRow: {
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
  langLabel: { ...text.rowTitle, color: color.text, flex: 1 },
  // ท้ายจอ: padding 16 · gap 4 · ปุ่มออก 48 เต็มกว้าง 16/600 err + ไอคอน 20 · เวอร์ชัน 13 text3
  foot: { padding: space[16], alignItems: 'center', gap: space[4] },
  logout: {
    minHeight: size.touch,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[8],
  },
  logoutText: { ...text.button, color: color.err },
  version: { ...text.badge, fontFamily: text.rowSub.fontFamily, color: color.text3 },
});
