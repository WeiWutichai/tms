import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppBar } from '../components/AppBar';
import { BottomBar } from '../components/BottomBar';
import { BottomSheet, SheetOption, SheetOptions } from '../components/BottomSheet';
import { BottomTabs, type TabKey } from '../components/BottomTabs';
import { Callout } from '../components/Callout';
import { ListGroup, ListRow, SectionLabel } from '../components/ListRow';
import { OutlineButton } from '../components/OutlineButton';
import { Segmented } from '../components/Segmented';
import { BADGES, StatusBadge, type BadgeKey } from '../components/StatusBadge';
import { TextField } from '../components/TextField';
import { Toast, useToast } from '../components/Toast';
import { LANGS, useT, type Lang } from '../i18n';
import { color, radius, size, space, text } from '../theme';

/** กรอบหนึ่งชิ้นแบบโหมด gallery ของต้นแบบ: ป้ายรหัส (พื้น accentSoft มุม 8 สูง 26 14/600) + ชื่อ 16/600 แล้วตามด้วยพื้นจอ */
function Frame({ code, name, children }: { code: string; name: string; children: ReactNode }) {
  return (
    <View style={s.frame} testID={`gallery-${code}`}>
      <View style={s.label}>
        <View style={s.code}>
          <Text style={s.codeText}>{code}</Text>
        </View>
        <Text style={s.name}>{name}</Text>
      </View>
      <View style={s.screen}>{children}</View>
    </View>
  );
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={s.row}>
      <Text style={s.h2} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const noop = () => {};

/**
 * จอ gallery ของ component พื้นฐาน (dev เท่านั้น — P2D-ST1-T02) เรียงแบบโหมด "ภาพรวมทุกจอ" ของต้นแบบ:
 * พื้น canvas · หัวข้อ 22/600 + คำอธิบาย · กลุ่ม (h2 15/600 text2) · แต่ละชิ้นมีป้ายรหัส + ชื่อ
 * เปิดด้วย EXPO_PUBLIC_DRIVER_GALLERY=1 ตอน `start` (ไม่อยู่ใน release — RootNavigator ตรวจ __DEV__)
 */
export function GalleryScreen() {
  const { t, lang, setLang } = useT();
  const [toast, say, toastSub] = useToast();
  const [tab, setTab] = useState<TabKey>('home');
  const [dv, setDv] = useState<'ok' | 'bad' | ''>('bad');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState(false);
  const [veh, setVeh] = useState('');
  const langs = LANGS.map((l) => [l, t(`lang.${l}`)] as const);
  return (
    <View style={s.root}>
      <ScrollView contentContainerStyle={s.page} testID="gallery">
        <View style={s.head}>
          <Text style={s.h1}>{t('gallery.title')}</Text>
          <Text style={s.hdr}>{t('gallery.hdr')}</Text>
          <Segmented<Lang> options={langs} value={lang} onChange={setLang} testID="gallery-lang" />
        </View>

        <Row title={t('gallery.row.bars')}>
          <Frame code="C1" name={t('gallery.c.appBar')}>
            <AppBar
              title={t('gallery.demo.home')}
              bell={{ count: 2, onPress: noop }}
              sync={{ pending: 3, online: true, onPress: noop }}
            />
            <View style={s.gap} />
            <AppBar
              title={t('gallery.demo.pod')}
              onBack={noop}
              sync={{ pending: 0, online: true, onPress: noop }}
            />
            <View style={s.gap} />
            <AppBar
              title={t('common.syncQueue')}
              onBack={noop}
              sync={{ pending: 0, online: false, onPress: noop }}
            />
          </Frame>
          <Frame code="C2" name={t('gallery.c.bottomBar')}>
            <BottomBar
              primary={{
                label: t('login.requestOtp'),
                icon: 'message-square',
                ok: false,
                why: t('login.phoneIncomplete'),
                onPress: noop,
              }}
              onBlocked={say}
            />
            <View style={s.gap} />
            <BottomBar
              primary={{
                label: t('gallery.demo.accept'),
                icon: 'check',
                onPress: () => say(t('gallery.demo.accept')),
              }}
              secondary={{ label: t('gallery.demo.decline'), danger: true, onPress: noop }}
              onBlocked={say}
            />
            <View style={s.gap} />
            <BottomBar
              primary={{
                label: t('gallery.demo.reject'),
                icon: 'x',
                danger: true,
                ok: false,
                why: t('gallery.demo.rejectWhy'),
                onPress: noop,
              }}
              secondary={{ label: t('common.back'), onPress: noop }}
              onBlocked={say}
            />
          </Frame>
          <Frame code="C3" name={t('gallery.c.tabs')}>
            <BottomTabs current={tab} onChange={setTab} />
          </Frame>
        </Row>

        <Row title={t('gallery.row.content')}>
          <Frame code="C4" name={t('gallery.c.list')}>
            <SectionLabel>{t('gallery.demo.docs')}</SectionLabel>
            <ListGroup>
              <ListRow
                icon="id-card"
                title={t('gallery.demo.license')}
                sub={t('gallery.demo.licenseSub')}
                right={<StatusBadge k="expiresIn" params={{ n: 25 }} />}
              />
            </ListGroup>
            <SectionLabel>{t('gallery.demo.settings')}</SectionLabel>
            <ListGroup>
              <ListRow
                title={t('me.lang')}
                right={<Segmented<Lang> options={langs} value={lang} onChange={setLang} />}
              />
              <ListRow title={t('gallery.demo.perm')} chevron onPress={noop} />
              <ListRow title={t('common.syncQueue')} count={3} chevron onPress={noop} />
            </ListGroup>
          </Frame>
          <Frame code="C5" name={t('gallery.c.callout')}>
            <Callout
              tone="err"
              icon="locate-off"
              title={t('gallery.demo.gpsOff')}
              desc={t('gallery.demo.gpsOffDesc')}
              action={t('gallery.demo.gpsOn')}
              onAction={noop}
            />
            <Callout
              tone="warn"
              icon="clipboard-check"
              title={t('gallery.demo.dvir')}
              desc={t('gallery.demo.dvirDesc')}
              action={t('gallery.demo.dvirAct')}
              onAction={noop}
            />
            <Callout
              tone="warn"
              icon="cloud-off"
              title={t('gallery.demo.offline')}
              desc={t('gallery.demo.offlineDesc')}
            />
            <View style={s.gap} />
          </Frame>
          <Frame code="C6" name={t('gallery.c.badge')}>
            <View style={s.badges}>
              {(Object.keys(BADGES) as BadgeKey[]).map((k) => (
                <StatusBadge key={k} k={k} params={{ n: 25 }} />
              ))}
            </View>
          </Frame>
          <Frame code="C7" name={t('gallery.c.seg')}>
            <View style={s.pad}>
              <Segmented
                options={[
                  ['ok', t('gallery.demo.ok')],
                  ['bad', t('gallery.demo.bad')],
                ]}
                value={dv}
                onChange={setDv}
                colors={{ ok: color.ok, bad: color.err }}
                testID="gallery-seg"
              />
            </View>
          </Frame>
          <Frame code="C8" name={t('gallery.c.input')}>
            <View style={[s.pad, s.fields]}>
              <TextField
                label={t('login.phone')}
                prefix={t('login.phoneCc')}
                hint={t('login.phoneHint')}
                placeholder={t('login.phonePh')}
                value={phone}
                onChangeText={setPhone}
                keyboardType="phone-pad"
              />
              <TextField placeholder={t('gallery.demo.note')} value={note} onChangeText={setNote} />
            </View>
          </Frame>
        </Row>

        <Row title={t('gallery.row.overlay')}>
          <Frame code="C9" name={t('gallery.c.sheet')}>
            <View style={s.pad}>
              <OutlineButton
                label={t('gallery.openSheet')}
                onPress={() => setSheet(true)}
                testID="gallery-open-sheet"
              />
            </View>
          </Frame>
          <Frame code="C10" name={t('gallery.c.toast')}>
            <View style={s.pad}>
              <OutlineButton
                label={t('gallery.showToast')}
                onPress={() => say(t('gallery.demo.accept'), t('sync.savedOffline'))}
                testID="gallery-show-toast"
              />
            </View>
          </Frame>
        </Row>
      </ScrollView>
      <BottomSheet
        visible={sheet}
        title={t('gallery.demo.sheetTitle')}
        sub={t('gallery.demo.sheetSub')}
        ok={{
          label: t('gallery.demo.sheetOk'),
          ok: !!veh,
          onPress: () => setSheet(false),
        }}
        onClose={() => setSheet(false)}
        onBlocked={say}
      >
        <SheetOptions>
          <SheetOption
            label={t('gallery.demo.veh1')}
            desc={t('gallery.demo.veh1Sub')}
            selected={veh === '1'}
            onPress={() => setVeh('1')}
            testID="sheet-opt-1"
          />
          <SheetOption
            label={t('gallery.demo.veh2')}
            desc={t('gallery.demo.veh2Sub')}
            selected={veh === '2'}
            onPress={() => setVeh('2')}
            testID="sheet-opt-2"
          />
        </SheetOptions>
      </BottomSheet>
      <Toast message={toast} sub={toastSub} bottom={space[16]} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  // ต้นแบบ: padding 28 40 56 · gap 24 — จอมือถือใช้ขอบข้าง 16 (กรอบ 390 เต็มจอ)
  page: { paddingTop: space[28], paddingBottom: space[56], gap: space[24] },
  head: { paddingHorizontal: space[16], gap: space[4] },
  h1: { ...text.h1, color: color.text },
  hdr: { ...text.body, color: color.text2, marginBottom: space[8] },
  row: { gap: space[12] },
  h2: { ...text.galleryH2, color: color.text2, paddingHorizontal: space[16] },
  frame: { gap: space[12], width: '100%', maxWidth: size.frame.w, alignSelf: 'center' },
  label: { flexDirection: 'row', alignItems: 'center', gap: space[10], paddingLeft: space[10] },
  code: {
    height: size.badge,
    paddingHorizontal: space[10],
    borderRadius: radius.label,
    backgroundColor: color.accentSoft,
    justifyContent: 'center',
  },
  codeText: { ...text.galleryCode, color: color.accent },
  name: { ...text.galleryName, color: color.text },
  screen: { backgroundColor: color.screenBg, overflow: 'hidden' },
  gap: { height: space[12] },
  pad: { padding: space[16] },
  fields: { gap: space[20] },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space[8], padding: space[16] },
});
