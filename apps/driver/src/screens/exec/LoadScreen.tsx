import { useRoute, type RouteProp } from '@react-navigation/native';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { SectionLabel } from '../../components/ListRow';
import { TextField } from '../../components/TextField';
import { Toast, useToast } from '../../components/Toast';
import { useT } from '../../i18n';
import { MAX_PHOTOS_PER_STOP, toNewFile, type Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import { color, space } from '../../theme';
import { num } from '../jobs/format';
import { NOTE_MAX } from '../jobs/ReasonSheet';
import { useCamera } from './capture';
import { hhmm, qtyStr, stopLines, stopTimes } from './model';
import {
  Block,
  CamCallout,
  HeadBlock,
  PhotoStrip,
  QtyRow,
  ScanRow,
  ScanSheet,
  StepHead,
} from './parts';
import { noticeOf, useStop } from './useStop';

type Why = 'short' | 'extra' | 'other';

/**
 * M12 ขึ้นของที่ต้นทาง (TMS Driver App.dc.html `is.load` — P2D-ST4-T02 · docs/04 E2 M3 "ขึ้นของเสร็จ" · DRV-150/151/153)
 * 1 นับสินค้าที่ขึ้นรถ (+/− และพิมพ์ · สแกนบาร์โค้ดนับอัตโนมัติ ซ้ำ = เตือนไม่นับ) · 2 รูปตอนขึ้นของ (≥ 1 ตามต้นแบบ)
 * ขั้น 3 เลขซีล (custom field) ซ่อน (DR-10) · น้ำหนักชั่ง/รูปใบชั่ง ไม่มีค่าตั้ง = ไม่แสดง
 * จำนวนต่างใบสั่ง → เหตุผลบังคับ (ของไม่พอ / ลูกค้าเพิ่ม / อื่น ๆ — DRV-150) ส่งใน `note` ให้ฝ่ายจัดรถเห็น (ไม่มีหมวด reason master ของขึ้นของ)
 * ปุ่ม "ขึ้นของเสร็จ · ออกเดินทาง" = LOADED (+ `payload.lines` จำนวนจริง + รูป) แล้ว DEPART ไปจุดถัดไป — ลง outbox ทำงานออฟไลน์
 */
export function LoadScreen() {
  const { t } = useT();
  const { tripId, stopId } = useRoute<RouteProp<RootStackParamList, 'Load'>>().params;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, stopId, say);
  const cam = useCamera(say);
  const lines = useMemo(() => (x.st ? stopLines(x.st.stop) : []), [x.st]);
  const [cnt, setCnt] = useState<Record<string, number>>({});
  const [photos, setPhotos] = useState<Shot[]>([]);
  const [why, setWhy] = useState<Why | null>(null);
  const [whyNote, setWhyNote] = useState('');
  const [scanning, setScanning] = useState(false);
  const codes = useRef(new Set<string>());
  const [scanned, setScanned] = useState(0);

  if (!x.v || !x.st) {
    return (
      <View style={s.root} testID="screen-load">
        <AppBar title={t('load.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      </View>
    );
  }
  const v = x.v;
  const stop = x.st.stop;
  const q = (id: string) => cnt[id] ?? 0;
  const counted = lines.some((l) => q(l.lineId) > 0);
  const eq = lines.every((l) => q(l.lineId) === l.plan);
  const reasonOk = eq || (why !== null && (why !== 'other' || whyNote.trim().length > 0));
  const arr = hhmm(stopTimes(stop, x.jobs.events).arrived);

  function onCode(code: string) {
    if (codes.current.has(code)) {
      say(t('scan.dup'));
      return;
    }
    codes.current.add(code);
    setScanned(codes.current.size);
    const l = lines.find((y) => q(y.lineId) < y.plan);
    if (!l) {
      say(t('scan.full'));
      return;
    }
    setCnt((c) => ({ ...c, [l.lineId]: (c[l.lineId] ?? 0) + 1 }));
    say(t('scan.read', { code }));
  }

  async function addPhoto() {
    if (photos.length >= MAX_PHOTOS_PER_STOP) {
      say(t('cam.max', { n: MAX_PHOTOS_PER_STOP }));
      return;
    }
    const p = await cam.capture('POD_PHOTO');
    if (p) setPhotos((ps) => [...ps, p]);
  }

  const whyText =
    why === 'short'
      ? t('load.reasonShort')
      : why === 'extra'
        ? t('load.reasonExtra')
        : why === 'other'
          ? whyNote.trim()
          : '';
  const next = v.stops[x.st.index + 1] ?? null;
  const submit = () =>
    void x.save(async () => {
      const gps = await x.store.quickPosition();
      const r = await x.store.record({
        tripId: v.trip.id,
        tripStopId: stop.id,
        type: 'LOADED',
        gps,
        ...(!eq && whyText ? { note: whyText } : {}),
        payload: {
          lines: lines.map((l) => ({ doLineId: l.lineId, qtyLoaded: qtyStr(q(l.lineId)) })),
          ...(photos.length ? { photoDocumentIds: photos.map((p) => p.clientDocumentId) } : {}),
        },
        files: photos.map(toNewFile),
      });
      // ต้นแบบ: ขึ้นของเสร็จแล้วออกเดินทางไปจุดถัดไปทันที (จุดถัดไป "กำลังไป")
      if (next)
        await x.store.record({
          tripId: v.trip.id,
          tripStopId: next.stop.id,
          type: 'DEPART',
          gps,
          continued: true,
        });
      const n = noticeOf(r.online, t('act.loaded', { no: v.no }), t('sync.savedOffline'));
      x.nav.navigate('Job', { tripId: v.trip.id, notice: n });
    });

  const blocked =
    !counted && !eq
      ? t('load.needCount')
      : !reasonOk
        ? t('load.needReason')
        : photos.length === 0
          ? t('load.needPhoto')
          : undefined;
  return (
    <View style={s.root} testID="screen-load">
      <AppBar title={t('load.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" testID="load-scroll">
        {cam.denied ? <CamCallout onFix={() => void cam.fix()} /> : null}
        <HeadBlock
          title={stop.site.name}
          sub={arr ? t('load.sub', { time: arr, no: v.no }) : t('load.subNoTime', { no: v.no })}
        />
        <StepHead n={1} done={eq} label={t('load.count')} testID="load-step-1" />
        <View style={s.group}>
          {lines.map((l) => (
            <QtyRow
              key={l.lineId}
              name={l.name}
              sub={t('load.plan', { qty: t('qty.unit', { n: num(l.plan), unit: l.unit }) })}
              value={q(l.lineId)}
              valueColor={q(l.lineId) === l.plan ? color.ok : color.text}
              onChange={(n) => setCnt((c) => ({ ...c, [l.lineId]: n }))}
              testID={`load-line-${l.lineId}`}
            />
          ))}
          <ScanRow
            icon="scan-barcode"
            title={t('load.scanTitle')}
            sub={scanned ? t('load.scanDone', { n: scanned }) : t('load.scanIdle')}
            onScan={() =>
              void (async () => {
                if (await cam.ensure()) setScanning(true);
              })()
            }
            testID="load-scan"
          />
        </View>
        {counted && !eq ? (
          <>
            <SectionLabel>{t('load.reason')}</SectionLabel>
            <SheetOptions>
              {(
                [
                  ['short', t('load.reasonShort')],
                  ['extra', t('load.reasonExtra')],
                  ['other', t('load.reasonOther')],
                ] as const
              ).map(([k, l]) => (
                <SheetOption
                  key={k}
                  label={l}
                  selected={why === k}
                  onPress={() => setWhy(k)}
                  testID={`load-why-${k}`}
                />
              ))}
            </SheetOptions>
            {why === 'other' ? (
              <Block>
                <TextField
                  label={t('load.reasonNote')}
                  value={whyNote}
                  onChangeText={setWhyNote}
                  maxLength={NOTE_MAX}
                  testID="load-why-note"
                />
              </Block>
            ) : null}
          </>
        ) : null}
        <StepHead n={2} done={photos.length > 0} label={t('load.photos')} testID="load-step-2" />
        <Block>
          <PhotoStrip shots={photos} onAdd={() => void addPhoto()} testID="load-photos" />
        </Block>
        <View style={s.end} />
      </ScrollView>
      <BottomBar
        primary={{
          label: t('load.submit'),
          icon: 'navigation',
          ok: !blocked && !x.busy,
          why: blocked,
          testID: 'load-submit',
          onPress: submit,
        }}
        onBlocked={say}
      />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri', inset })} />
      <ScanSheet
        visible={scanning}
        onCode={onCode}
        onClose={() => setScanning(false)}
        onBlocked={say}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  end: { height: space[16] },
});
