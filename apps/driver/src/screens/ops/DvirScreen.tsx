import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom, type PrimaryAction } from '../../components/BottomBar';
import { BottomSheet, SheetTextArea } from '../../components/BottomSheet';
import { Callout } from '../../components/Callout';
import { ListGroup } from '../../components/ListRow';
import { OutlineButton } from '../../components/OutlineButton';
import { Segmented } from '../../components/Segmented';
import { TextField } from '../../components/TextField';
import { Toast, useToast } from '../../components/Toast';
import type { DriverDvirTemplate, DvirItemStatus } from '../../api/types';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { deriveTrip } from '../../jobs/derive';
import { telUrl } from '../../jobs/links';
import type { RootStackParamList } from '../../navigation/types';
import { dayVehicle, dvirToday, loadTemplate, saveCritical, useDvirCritical } from '../../ops/dvir';
import { parseKm } from '../../ops/money';
import { toNewFile, type Shot } from '../../media/pipeline';
import { recordOps, useOpsItems } from '../../ops/outbox';
import { useCamera } from '../exec/capture';
import { useApp } from '../../session/context';
import { color, radius, size, space, text } from '../../theme';
import { useJobActions } from '../jobs/useJobActions';
import { EndGap, hhmm, PhotoStrip, SectionHead, whenText } from './parts';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Mark = 'PASS' | 'FAIL' | '';

/** หมายเหตุข้อผิดปกติขั้นต่ำ (DVIR_NOTE_MIN ของ packages/domain) · เหตุผลออกรถ (DVIR_OVERRIDE_REASON_MIN) */
export const DVIR_NOTE_MIN = 3;
export const DVIR_OVERRIDE_MIN = 10;

/**
 * M7 ตรวจรถก่อนออก (ต้นแบบ `is.dvir` — P2D-ST7-T02 · docs/04 E2 M7 · DRV-130/131/133)
 * checklist จาก `GET /v1/driver/dvir/template` (เก็บในเครื่อง — ตรวจตอนออฟไลน์ได้) · ปกติทั้งหมด · ปกติ/ผิดปกติต่อข้อ
 * ผิดปกติ → รูป + หมายเหตุบังคับ · เลขไมล์เริ่มต้น · ส่งผ่าน outbox (`dvirReports[]`)
 * ข้อวิกฤตผิดปกติ: callout แดงตามต้นแบบ + "แจ้งฝ่ายจัดรถ" (server เปิดใบสั่งซ่อม) แต่ไม่บล็อก — ออกรถได้เมื่อระบุเหตุผล (DR-04)
 */
export function DvirScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { store, jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const params = useRoute<RouteProp<RootStackParamList, 'Dvir'>>().params;
  const startTripId = params?.startTripId;
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const actions = useJobActions(say);
  const notice = params?.notice;
  useEffect(() => {
    if (notice) say(notice.msg, notice.sub);
  }, [notice, say]);
  const cam = useCamera(say);
  const { items, engine } = useOpsItems();
  const [crit, reloadCrit] = useDvirCritical();
  const vehicle = dayVehicle(jobs.data, jobs.events);
  const vehicleId = vehicle?.id ?? jobs.data?.dvir?.vehicleId ?? null;
  const state = dvirToday(jobs.data, items, crit, vehicleId);

  const [tpl, setTpl] = useState<DriverDvirTemplate | null>(null);
  const [tplState, setTplState] = useState<'loading' | 'ok' | 'none'>('loading');
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [shots, setShots] = useState<Record<string, Shot[]>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [odo, setOdo] = useState('');
  const [busy, setBusy] = useState(false);
  /** กันกดซ้ำก่อนจอ render ใหม่ (state `busy` ยังเป็นค่าเดิมในรอบ render เดียวกัน — review 12 ธ.ค. L-4) */
  const lock = useRef(false);
  const [askReason, setAskReason] = useState(false);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setTplState('loading');
    try {
      const r = await loadTemplate(app.api, app.workspace()?.db ?? null, vehicleId);
      setTpl(r.template);
      setTplState(r.template ? 'ok' : 'none');
    } catch (e) {
      app.onError(e);
      setTplState('none');
    }
  }, [app, vehicleId]);
  useEffect(() => {
    void load();
  }, [load]);

  const list = tpl?.items ?? [];
  const n = list.filter((x) => marks[x.code]).length;
  const bads = list.filter((x) => marks[x.code] === 'FAIL');
  const miss = bads.filter(
    (x) => !(shots[x.code]?.length ?? 0) || (notes[x.code] ?? '').trim().length < DVIR_NOTE_MIN,
  );
  const crits = bads.filter((x) => x.critical);
  // ข้อวิกฤตที่ยังไม่ตรวจ: ส่งเป็น NA ไม่ได้ (server 422 `critical_na` → ใบค้างในคิวถาวร) — ต้องตรวจครบก่อนแจ้งฝ่ายจัดรถ
  const critLeft = list.filter((x) => x.critical && !marks[x.code]).length;
  const km = parseKm(odo);
  // ส่งแล้วและข้อวิกฤตไม่ผ่าน ยังไม่ระบุเหตุผลออกรถ = สถานะ "แจ้งฝ่ายจัดรถแล้ว" (ต้นแบบ dvSent)
  const sent = state.done && state.critical && !state.overridden;

  const call = () => {
    const u = telUrl(jobs.data?.dispatcherPhone);
    if (u) void app.openUrl(u);
    else say(t('issue.noDispatcher'));
  };
  const addPhoto = async (code: string) => {
    const shot = await cam.capture('DVIR_PHOTO');
    if (shot) setShots((x) => ({ ...x, [code]: [...(x[code] ?? []), shot] }));
  };

  /** เริ่มงานที่กดมา (ต้นแบบ dvirReq: ตรวจผ่านแล้วงานนั้น "กำลังไป") → M3 · ไม่ได้มาจากปุ่มเริ่มงาน → กลับ M2 */
  const proceed = async (msg: string, sub?: string) => {
    const trip = startTripId ? jobs.data?.trips.find((x) => x.id === startTripId) : undefined;
    if (trip) {
      const v = deriveTrip(trip, store.get().events);
      if (v.phase === 'waitStart') {
        // ผลตรวจบันทึกแล้วแต่เริ่มงานไม่ได้ (`offlineEnabled` ปิด) → M3 แสดงเหตุผลที่เริ่มไม่ได้ ไม่ใช่ข้อความสำเร็จ
        const n2 = await actions.depart(v, true, true);
        nav.replace('Job', { tripId: trip.id, notice: n2 ?? { msg, ...(sub ? { sub } : {}) } });
        return;
      }
    }
    nav.navigate('Home', { notice: { msg, ...(sub ? { sub } : {}) } });
  };

  const submit = async () => {
    if (lock.current || !tpl || km === null || !vehicleId) return;
    lock.current = true;
    setBusy(true);
    try {
      const failed = list.filter((x) => marks[x.code] === 'FAIL');
      const files = failed.flatMap((x) => (shots[x.code] ?? []).map(toNewFile));
      const r = await recordOps(engine, {
        kind: 'dvirReport',
        tripId: startTripId ?? null,
        files,
        body: (x) => ({
          clientEventId: x.clientEventId,
          vehicleId,
          tripId: startTripId ?? null,
          inspectionType: 'PRE_TRIP',
          inspectedAt: x.occurredAt,
          deviceClockOffsetMs: x.deviceClockOffsetMs,
          odometerKm: km,
          lat: x.gps?.lat ?? null,
          lng: x.gps?.lng ?? null,
          // ข้อไม่วิกฤตที่ยังไม่ได้ตรวจ (แจ้งฝ่ายจัดรถเมื่อพบข้อวิกฤต — ต้นแบบไม่บังคับครบ) = NA
          items: list.map((it) => {
            const m = marks[it.code];
            const status: DvirItemStatus = m === 'PASS' ? 'PASS' : m === 'FAIL' ? 'FAIL' : 'NA';
            return {
              itemCode: it.code,
              status,
              ...(status === 'FAIL' ? { note: (notes[it.code] ?? '').trim() } : {}),
              photoDocumentIds:
                status === 'FAIL' ? (shots[it.code] ?? []).map((s2) => s2.clientDocumentId) : [],
            };
          }),
        }),
      });
      await saveCritical(
        app.workspace()?.db ?? null,
        r.clientEventId,
        crits.map((x) => x.label),
      ).catch((e: unknown) => app.onError(e));
      reloadCrit();
      const plate = vehicle?.plate ?? '';
      const sub = r.online ? undefined : t('sync.savedOffline');
      if (crits.length) say(t('act.dvirNotify', { plate }), sub);
      else
        await proceed(
          bads.length ? t('act.dvirBad', { plate, n: bads.length }) : t('act.dvir', { plate }),
          sub,
        );
    } catch (e) {
      app.onError(e);
      say(t('job.recordFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const override = async () => {
    const why = reason.trim();
    if (lock.current || why.length < DVIR_OVERRIDE_MIN || !state.clientEventId) return;
    lock.current = true;
    setBusy(true);
    try {
      const ref = state.clientEventId;
      const r = await recordOps(engine, {
        kind: 'dvirOverride',
        tripId: startTripId ?? null,
        body: (x) => ({
          clientEventId: x.clientEventId,
          dvirClientEventId: ref,
          reason: why,
          occurredAt: x.occurredAt,
        }),
      });
      setAskReason(false);
      await proceed(t('act.dvirOverride'), r.online ? undefined : t('sync.savedOffline'));
    } catch (e) {
      app.onError(e);
      say(t('job.recordFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const names = (state.done ? state.criticalNames : crits.map((x) => x.label)).join(', ');
  let primary: PrimaryAction | undefined;
  if (sent)
    primary = {
      testID: 'dvir-primary',
      label: t('dvir.departWithReason'),
      icon: 'truck',
      ok: !!state.clientEventId && !busy,
      why: t('dvir.sentDesc'),
      onPress: () => setAskReason(true),
    };
  else if (tpl && crits.length)
    primary = {
      testID: 'dvir-primary',
      label: t('dvir.notify'),
      icon: 'send',
      ok: !critLeft && !miss.length && km !== null && !busy,
      why: critLeft
        ? t('dvir.needCrit', { left: critLeft })
        : miss.length
          ? t('dvir.needBadInfo')
          : t('dvir.needOdo'),
      onPress: () => void submit(),
    };
  else if (tpl)
    primary = {
      testID: 'dvir-primary',
      label: t('dvir.ready'),
      icon: 'truck',
      ok: n === list.length && !miss.length && km !== null && !busy,
      why:
        n < list.length
          ? t('dvir.needAll', { total: list.length, left: list.length - n })
          : miss.length
            ? t('dvir.needBadInfo')
            : t('dvir.needOdo'),
      onPress: () => void submit(),
    };
  const secondary =
    sent || (tpl && crits.length)
      ? { label: t('dvir.changeVeh'), onPress: () => nav.navigate('Home', { openVeh: true }) }
      : undefined;

  const pct = list.length ? `${Math.round((n / list.length) * 100)}%` : '0%';
  const last = tpl?.lastOdometer;

  return (
    <View style={s.root} testID="screen-dvir">
      <AppBar
        title={t('dvir.title')}
        onBack={() => nav.goBack()}
        sync={{
          pending: jobs.pending,
          online: jobs.online,
          onPress: () => nav.navigate('Queue'),
        }}
      />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled">
        {sent ? (
          <Callout
            tone="info"
            title={t('dvir.sentTitle')}
            desc={
              state.workOrderNo
                ? t('dvir.sentDescWo', { no: state.workOrderNo })
                : t('dvir.sentDesc')
            }
          />
        ) : crits.length ? (
          <Callout
            tone="err"
            icon="octagon-x"
            title={t('dvir.critTitle')}
            desc={t('dvir.critDesc', { names })}
            action={t('dvir.callDispatcher')}
            onAction={call}
          />
        ) : tplState === 'none' ? (
          <Callout
            tone="err"
            title={t('dvir.noTemplate')}
            desc={t('dvir.noTemplateDesc')}
            action={t('dvir.retry')}
            onAction={() => void load()}
          />
        ) : null}
        {!sent && tpl ? (
          <>
            <View style={s.head}>
              <View style={s.headRow}>
                <View style={s.headMid}>
                  <Text style={s.plate}>{vehicle?.plate ?? ''}</Text>
                  <Text style={s.prog} testID="dvir-prog">
                    {t('dvir.prog', { n, total: list.length })}
                  </Text>
                </View>
                <OutlineButton
                  label={t('dvir.allOk')}
                  testID="dvir-all-ok"
                  onPress={() => setMarks(Object.fromEntries(list.map((x) => [x.code, 'PASS'])))}
                />
              </View>
              <View style={s.track}>
                <View style={[s.bar, { width: pct }]} />
              </View>
            </View>
            <SectionHead label={t('dvir.items', { n: list.length })} />
            <ListGroup>
              {list.map((it) => {
                const bad = marks[it.code] === 'FAIL';
                return (
                  <View key={it.code} style={s.item} testID={`dvir-item-${it.code}`}>
                    <View style={s.itemRow}>
                      <View style={s.itemMid}>
                        <Text style={s.itemLabel}>{it.label}</Text>
                        {it.critical ? <Text style={s.crit}>{t('dvir.critical')}</Text> : null}
                      </View>
                      <Segmented
                        testID={`dvir-seg-${it.code}`}
                        options={[
                          ['PASS', t('dvir.ok')],
                          ['FAIL', t('dvir.bad')],
                        ]}
                        value={marks[it.code] ?? ''}
                        colors={{ PASS: color.ok, FAIL: color.err }}
                        onChange={(v) => setMarks((x) => ({ ...x, [it.code]: v }))}
                      />
                    </View>
                    {bad ? (
                      <View style={s.badBox}>
                        <PhotoStrip
                          testID={`dvir-photos-${it.code}`}
                          times={(shots[it.code] ?? []).map((x) => hhmm(Date.parse(x.takenAt)))}
                          label={t('photo.take')}
                          onAdd={() => void addPhoto(it.code)}
                        />
                        <TextField
                          testID={`dvir-note-${it.code}`}
                          placeholder={t('dvir.notePh')}
                          accessibilityLabel={t('dvir.notePh')}
                          value={notes[it.code] ?? ''}
                          maxLength={500}
                          onChangeText={(v) => setNotes((x) => ({ ...x, [it.code]: v }))}
                        />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </ListGroup>
            <SectionHead label={t('dvir.odoSection')} />
            <View style={s.odoBox}>
              <TextField
                testID="dvir-odo"
                placeholder={t('dvir.odoPh')}
                accessibilityLabel={t('dvir.odoPh')}
                inputMode="numeric"
                keyboardType="number-pad"
                value={odo}
                onChangeText={setOdo}
              />
              {last ? (
                <Text style={s.odoNote}>
                  {t('dvir.odoLast', {
                    km: last.km.toLocaleString('en-US'),
                    when: whenText(t, last.at),
                  })}
                </Text>
              ) : null}
            </View>
            <EndGap />
          </>
        ) : null}
      </ScrollView>
      {primary ? <BottomBar primary={primary} secondary={secondary} onBlocked={say} /> : null}
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({
          ...(primary ? { bar: secondary ? ('pri+sec' as const) : ('pri' as const) } : {}),
          inset,
        })}
      />
      <BottomSheet
        visible={askReason}
        title={t('dvir.overrideTitle')}
        sub={t('dvir.overrideSub')}
        onClose={() => setAskReason(false)}
        onBlocked={say}
        ok={{
          label: t('dvir.overrideOk'),
          ok: reason.trim().length >= DVIR_OVERRIDE_MIN && !busy,
          why: t('dvir.overrideReason'),
          onPress: () => void override(),
        }}
      >
        <SheetTextArea
          testID="dvir-reason"
          label={t('dvir.overrideReason')}
          value={reason}
          maxLength={500}
          onChangeText={setReason}
        />
      </BottomSheet>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // หัว (dv.veh / dv.prog / ปกติทั้งหมด): พื้นขาว padding 12 16 · gap 10 · แถบคืบหน้า 4 มุม 2
  head: {
    backgroundColor: color.surface,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[10],
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  headMid: { flex: 1 },
  plate: { ...text.plate, color: color.text, fontVariant: ['tabular-nums'] },
  prog: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
  track: {
    height: size.progress,
    borderRadius: radius.handle,
    backgroundColor: color.chip,
    overflow: 'hidden',
  },
  bar: { height: '100%', backgroundColor: color.accent },
  // ข้อ (dv.items): min-height 64 · padding 8 12 8 16 · gap 10 · ข้อวิกฤต 13/600 err
  item: {
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    backgroundColor: color.surface,
  },
  itemRow: {
    minHeight: size.rowTall,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[10],
    paddingVertical: space[8],
    paddingLeft: space[16],
    paddingRight: space[12],
  },
  itemMid: { flex: 1, minWidth: 0 },
  itemLabel: { ...text.rowTitle, color: color.text },
  crit: { ...text.badge, color: color.err },
  badBox: { paddingHorizontal: space[16], paddingBottom: space[14], gap: space[8] },
  odoBox: {
    backgroundColor: color.surface,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: color.lineSoft,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    gap: space[12],
  },
  odoNote: { ...text.caption, color: color.text3, fontVariant: ['tabular-nums'] },
});
