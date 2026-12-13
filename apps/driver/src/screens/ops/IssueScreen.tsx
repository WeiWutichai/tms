import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { BottomTabs } from '../../components/BottomTabs';
import { Icon } from '../../components/Icon';
import { ListGroup } from '../../components/ListRow';
import { OutlineButton } from '../../components/OutlineButton';
import { Toast, useToast } from '../../components/Toast';
import type { IssueCategory } from '../../api/types';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { deriveTrip } from '../../jobs/derive';
import { telUrl } from '../../jobs/links';
import type { RootStackParamList } from '../../navigation/types';
import type { Gps } from '../../offline/sync';
import { toNewFile, type Shot } from '../../media/pipeline';
import { issuesOf, recordOps, useOpsItems } from '../../ops/outbox';
import { useCamera } from '../exec/capture';
import { useApp } from '../../session/context';
import { color, iconSize, radius, size, space, text } from '../../theme';
import { Box, EndGap, goTab, hhmm, KvRow, PhotoStrip, SectionHead, TextArea } from './parts';

type Nav = NativeStackNavigationProp<RootStackParamList>;

export const ISSUE_TYPES: readonly IssueCategory[] = [
  'BREAKDOWN',
  'ACCIDENT',
  'DELAY',
  'CUSTOMER',
  'OTHER',
];
/** ต้นแบบ `need`: รถเสีย / อุบัติเหตุ ต้องมีรูป ≥ 1 (plan/14 P2D-ST5-T03 "อุบัติเหตุไม่มีรูป → ส่งไม่ได้") */
export const PHOTO_REQUIRED: readonly IssueCategory[] = ['BREAKDOWN', 'ACCIDENT'];
/** docs/01 §5.5 ไม่กำหนด — ตาม ≤ 10 ใบของ POD (docs/04 J) */
export const ISSUE_PHOTOS_MAX = 10;
const DESC_MAX = 2000;

/**
 * M6 แจ้งปัญหา (ต้นแบบ `is.issue` — P2D-ST5-T03 · docs/04 E2 M6 · DRV-190–193)
 * ประเภท 5 แบบ · รูป (บังคับเมื่อรถเสีย/อุบัติเหตุ) · รายละเอียด · ตำแหน่งแนบอัตโนมัติ · เที่ยว/จุดที่กำลังทำแนบอัตโนมัติ
 * ส่งผ่าน outbox (`issues[]` ของ `POST /v1/driver/events`) — ออฟไลน์ได้ · ปุ่มโทรฝ่ายจัดรถใช้ได้โดยไม่ต้องมีเน็ต
 */
export function IssueScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { store, jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const cam = useCamera(say);
  const { items, engine } = useOpsItems();
  const [type, setType] = useState<IssueCategory | null>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [desc, setDesc] = useState('');
  const [gps, setGps] = useState<Gps | null>(null);
  const [busy, setBusy] = useState(false);
  /** กันกดซ้ำก่อนจอ render ใหม่ (state `busy` ยังเป็นค่าเดิมในรอบ render เดียวกัน — review 12 ธ.ค. L-4) */
  const lock = useRef(false);
  const [sent, setSent] = useState<{ clientEventId: string } | null>(null);

  const gpsOn = jobs.gps === 'on';
  useEffect(() => {
    let live = true;
    if (gpsOn)
      void store.position().then((g) => {
        if (live) setGps(g);
      });
    else setGps(null);
    return () => {
      live = false;
    };
  }, [gpsOn, store]);

  // เที่ยว/จุดที่กำลังทำ (แนบอัตโนมัติ — ต้นแบบไม่มีตัวเลือก)
  const related = useMemo(() => {
    const data = jobs.data;
    if (!data) return null;
    const v = data.trips
      .map((x) => deriveTrip(x, jobs.events))
      .find((x) => x.phase === 'active' || x.phase === 'waitStart');
    if (!v) return null;
    return { tripId: v.trip.id, stopId: v.cur >= 0 ? (v.stops[v.cur]?.stop.id ?? null) : null };
  }, [jobs.data, jobs.events]);

  const need = !!type && PHOTO_REQUIRED.includes(type);
  const call = () => {
    const u = telUrl(jobs.data?.dispatcherPhone);
    if (u) void app.openUrl(u);
    else say(t('issue.noDispatcher'));
  };
  const addPhoto = async () => {
    if (shots.length >= ISSUE_PHOTOS_MAX) return;
    // กล้องกลาง (P2D-ST4-T01): บีบอัด ≤ 1 MB + EXIF + ลายน้ำ · ไม่ได้สิทธิ์ = toast ของกล้องเอง
    const shot = await cam.capture('ISSUE_PHOTO');
    if (shot) setShots((x) => [...x, shot]);
  };
  const reset = () => {
    setType(null);
    setShots([]);
    setDesc('');
    setSent(null);
  };

  const submit = async () => {
    if (!type || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const files = shots.map(toNewFile);
      const text = desc.trim();
      const r = await recordOps(engine, {
        kind: 'issue',
        tripId: related?.tripId ?? null,
        gps,
        files,
        body: (x) => ({
          clientEventId: x.clientEventId,
          category: type,
          tripId: related?.tripId ?? null,
          tripStopId: related?.stopId ?? null,
          description: text || null,
          photoDocumentIds: shots.map((s) => s.clientDocumentId),
          lat: x.gps?.lat ?? null,
          lng: x.gps?.lng ?? null,
          accuracyM: x.gps?.accuracyM ?? null,
          occurredAt: x.occurredAt,
          deviceClockOffsetMs: x.deviceClockOffsetMs,
        }),
      });
      setSent({ clientEventId: r.clientEventId });
      say(
        t('act.issue', { type: t(`issue.${type}`) }),
        r.online ? undefined : t('sync.savedOffline'),
      );
    } catch (e) {
      app.onError(e);
      say(t('job.recordFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const mine = sent ? issuesOf(items).find((x) => x.clientEventId === sent.clientEventId) : null;
  const refs = mine?.extra?.issue;
  const queued = t('badge.queued');

  return (
    <View style={s.root} testID="screen-issue">
      <AppBar
        title={t('issue.title')}
        sync={{
          pending: jobs.pending,
          online: jobs.online,
          onPress: () => nav.navigate('Queue'),
        }}
      />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled">
        {sent ? (
          <>
            <View style={s.done} testID="issue-sent">
              <View style={s.doneIcon}>
                <Icon n="check" s={iconSize.lg} color={color.ok} />
              </View>
              <View style={s.doneMid}>
                <Text style={s.doneTitle}>{t('issue.sentTitle')}</Text>
                <Text style={s.doneDesc}>{t('issue.sentDesc')}</Text>
              </View>
            </View>
            <SectionHead label={t('issue.refs')} />
            <ListGroup>
              <KvRow
                k={t('issue.refIssue')}
                v={refs?.issueNo ?? queued}
                valueColor={color.accent}
                testID="issue-ref"
              />
              {refs?.workOrderNo ? (
                <KvRow k={t('issue.refWo')} v={refs.workOrderNo} valueColor={color.accent} />
              ) : null}
              {refs?.incidentNo ? (
                <KvRow k={t('issue.refAcc')} v={refs.incidentNo} valueColor={color.accent} />
              ) : null}
            </ListGroup>
            <View style={s.again}>
              <OutlineButton grow label={t('issue.again')} onPress={reset} testID="issue-again" />
            </View>
          </>
        ) : (
          <>
            <SectionHead label={t('issue.types')} />
            <SheetOptions>
              {ISSUE_TYPES.map((k) => (
                <SheetOption
                  key={k}
                  testID={`issue-type-${k}`}
                  label={t(`issue.${k}`)}
                  desc={t(`issue.${k}.d`)}
                  selected={type === k}
                  onPress={() => setType(k)}
                />
              ))}
            </SheetOptions>
            <SectionHead
              label={t('issue.photos')}
              right={need ? t('issue.photoReq') : t('issue.photoOpt')}
              rightColor={need ? color.err : color.text3}
            />
            <Box>
              <PhotoStrip
                testID="issue-photos"
                times={shots.map((x) => hhmm(Date.parse(x.takenAt)))}
                label={t('photo.take')}
                onAdd={() => void addPhoto()}
              />
            </Box>
            <SectionHead label={t('issue.detail')} />
            <Box>
              <TextArea
                testID="issue-desc"
                value={desc}
                onChangeText={setDesc}
                placeholder={t('issue.detailPh')}
                maxLength={DESC_MAX}
              />
            </Box>
            <SectionHead label={t('issue.loc')} />
            <ListGroup>
              <View style={s.loc} testID="issue-loc">
                <View style={s.locIcon}>
                  <Icon
                    n={gpsOn ? 'map-pin' : 'locate-off'}
                    s={iconSize.lg}
                    color={gpsOn ? color.accent : color.err}
                  />
                </View>
                <View style={s.doneMid}>
                  <Text style={s.locTitle}>
                    {gpsOn && gps
                      ? t('issue.locCoords', { lat: gps.lat.toFixed(5), lng: gps.lng.toFixed(5) })
                      : t('issue.locUnknown')}
                  </Text>
                  <Text style={s.locSub}>
                    {!gpsOn
                      ? t('issue.locHint')
                      : gps?.accuracyM != null
                        ? t('issue.locAuto', { m: Math.round(gps.accuracyM) })
                        : t('issue.locAutoNoAcc')}
                  </Text>
                </View>
                {!gpsOn ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void store.enableGps()}
                    style={s.gpsBtn}
                    testID="issue-gps-on"
                  >
                    <Text style={s.gpsBtnText}>{t('gps.enable')}</Text>
                  </Pressable>
                ) : null}
              </View>
            </ListGroup>
            <EndGap />
          </>
        )}
      </ScrollView>
      {!sent ? (
        <BottomBar
          withTabs
          onBlocked={say}
          primary={{
            testID: 'issue-send',
            label: t('issue.send'),
            icon: 'send',
            ok: !!type && (!need || shots.length > 0) && !busy,
            why: !type ? t('issue.pickType') : t('issue.needPhoto'),
            onPress: () => void submit(),
          }}
          secondary={{ label: t('issue.call'), onPress: call }}
        />
      ) : null}
      <BottomTabs current="issue" onChange={(k) => goTab(nav, k, 'issue')} bottomInset={inset} />
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(!sent ? { bar: 'pri+sec' as const } : {}), tabs: true, inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // ส่งแล้ว (ix.sent): พื้นขาว padding 20 16 · วง 40 okSoft · หัว 22/600 · รอง text2
  done: {
    backgroundColor: color.surface,
    paddingVertical: space[20],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    flexDirection: 'row',
    gap: space[14],
    alignItems: 'center',
  },
  doneIcon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.pill,
    backgroundColor: color.okSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneMid: { flex: 1 },
  doneTitle: { ...text.h1, color: color.text },
  doneDesc: { ...text.body, color: color.text2 },
  again: { padding: space[16], flexDirection: 'row' },
  // แถวตำแหน่ง (ix.loc): min-height 64 · วง 40 มุม 12 chip
  loc: {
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
  locIcon: {
    width: size.iconBox,
    height: size.iconBox,
    borderRadius: radius.md,
    backgroundColor: color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locTitle: { ...text.rowTitle, color: color.text, fontVariant: ['tabular-nums'] },
  locSub: { ...text.rowSub, color: color.text2 },
  gpsBtn: { minHeight: size.touch, paddingHorizontal: space[12], justifyContent: 'center' },
  gpsBtnText: { ...text.textButton, color: color.accent },
});
