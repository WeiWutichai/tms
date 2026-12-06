import { useRoute, type RouteProp } from '@react-navigation/native';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { CheckRow } from '../../components/CheckRow';
import { SectionLabel } from '../../components/ListRow';
import { Segmented } from '../../components/Segmented';
import { TextField } from '../../components/TextField';
import { Toast, useToast } from '../../components/Toast';
import { useT, type T } from '../../i18n';
import { MAX_PHOTOS_PER_STOP, saveSignature, toNewFile, type Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import { color, radius, size, space, text } from '../../theme';
import { nowHhmm, num } from '../jobs/format';
import { NOTE_MAX } from '../jobs/ReasonSheet';
import { useCamera } from './capture';
import {
  buildPods,
  loadedQty,
  podProgress,
  podRules,
  podShots,
  stopLines,
  stopTimes,
  waitMinutes,
  type PodDraft,
  type PodNeed,
} from './model';
import {
  Block,
  CamCallout,
  PhotoStrip,
  QtyRow,
  ScanRow,
  ScanSheet,
  StepHead,
  TextArea,
} from './parts';
import { SignaturePad, type SignaturePadHandle } from './SignaturePad';
import { noticeOf, useStop } from './useStop';

function needText(t: T, n: PodNeed): string {
  switch (n.k) {
    case 'photo':
      return t('pod.needPhoto', { n: n.n });
    case 'sig':
      return t('pod.needSig');
    case 'paper':
      return t('pod.needPaper');
    case 'name':
      return t('pod.needName');
    case 'check':
      return t('pod.needCheck', { label: n.label });
    case 'choice':
      return t('pod.needChoice', { label: n.label });
    case 'note':
      return t('pod.needNote');
    case 'scan':
      return t('pod.needScan');
    case 'pin':
      return t('pod.needPin');
    case 'rating':
      return t('pod.needRating');
  }
}

/**
 * M4 ยืนยันการส่ง (TMS Driver App.dc.html `is.pod` — P2D-ST4-T03 · docs/04 E2 M4 + POD checklist · DRV-160/161/164)
 * หัว: สถานที่ + เลขงาน · ลำดับจุด + "ครบ n/N" + แถบความคืบหน้า · 1 รูปสินค้าที่ส่ง · 2 หลักฐานผู้รับ (ลายเซ็นดิจิทัล | รูปใบส่งของ + ชื่อผู้รับ)
 * · 3 จำนวนที่ส่งจริง (ค่าเริ่ม = ขึ้นจริงจาก M12 / แผน — DRV-153) · [4 ข้อที่ลูกค้ากำหนด: BOOLEAN / SINGLE_CHOICE / NOTE / PIN / RATING]
 * · สแกนและชั่งน้ำหนัก (BARCODE + น้ำหนักชั่ง) · แถว COD ซ่อน (DR-08)
 * บังคับตาม `podRequirements` ชุดสำเร็จของลูกค้า (รวมทุก DO ที่จุดนี้ — ข้อเข้มสุดชนะ) · หลาย DO = หลักฐานชุดเดียวใช้ร่วม แยก POD ต่อ DO (DRV-160)
 * ส่งน้อยกว่าแผน → "บันทึกส่งบางส่วน" ไป M13 (DRV-161) · "ยืนยันส่งแล้ว" = COMPLETE DELIVERED + pods[] + ไฟล์ ลง outbox → M5 (แก้จากแอปไม่ได้ — DRV-164)
 */
export function PodScreen() {
  const { t } = useT();
  const { tripId, stopId } = useRoute<RouteProp<RootStackParamList, 'Pod'>>().params;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, stopId, say);
  const cam = useCamera(say);
  const stop = x.st?.stop ?? null;
  const lines = useMemo(() => (stop ? stopLines(stop) : []), [stop]);
  const rules = useMemo(
    () => podRules(stop ? stop.deliveryOrders.map((d) => d.podRequirements?.success) : []),
    [stop],
  );
  const loaded = useMemo(() => loadedQty(x.jobs.events), [x.jobs.events]);
  const [photos, setPhotos] = useState<Shot[]>([]);
  const [proof, setProof] = useState<'sig' | 'paper'>('sig');
  const [hasSig, setHasSig] = useState(false);
  const [paper, setPaper] = useState<Shot[]>([]);
  const [name, setName] = useState('');
  const [qtyEdit, setQtyEdit] = useState<Record<string, number>>({});
  const [weight, setWeight] = useState('');
  const [barcodes, setBarcodes] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState('');
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [pin, setPin] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const pad = useRef<SignaturePadHandle | null>(null);

  if (!x.v || !x.st || !stop) {
    return (
      <View style={s.root} testID="screen-pod">
        <AppBar title={t('pod.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      </View>
    );
  }
  const v = x.v;
  const st = x.st;
  // ค่าเริ่มจำนวนส่งจริง = ขึ้นรถจริง (M12) ไม่เกินแผน / แผน (DRV-153)
  const qtyOf = (lineId: string, plan: number) =>
    qtyEdit[lineId] ?? Math.min(plan, loaded.get(lineId) ?? plan);
  const qty: Record<string, number> = Object.fromEntries(
    lines.map((l) => [l.lineId, qtyOf(l.lineId, l.plan)]),
  );
  const short = lines.some((l) => qty[l.lineId]! < l.plan);
  const draftBase = {
    photos,
    proof,
    paper,
    name,
    qty,
    weight,
    barcodes,
    note,
    checks,
    choices,
    pin,
    rating,
  };
  const prog = podProgress({ ...draftBase, hasSig }, rules);
  const label = st.label.kind === 'pickup' ? t('job.pickup') : t('job.delivery', { n: st.label.n });
  const multiDo = stop.deliveryOrders.length > 1;
  const pct = `${Math.round((prog.done / prog.total) * 100)}%` as const;

  /** รูปสินค้า / รูปใบส่งของ — รวมไม่เกิน 10 ใบต่อจุด (docs/04 J) */
  async function add(set: (f: (p: Shot[]) => Shot[]) => void) {
    if (photos.length + paper.length >= MAX_PHOTOS_PER_STOP) {
      say(t('cam.max', { n: MAX_PHOTOS_PER_STOP }));
      return;
    }
    const p = await cam.capture('POD_PHOTO', set === setPaper ? 'cam.titlePaper' : 'cam.title');
    if (p) set((ps) => [...ps, p]);
  }

  /** ลายเซ็นบนจอ → PNG ในที่เก็บของแอป (ตอนกดยืนยันเท่านั้น) */
  async function exportSig(): Promise<Shot | null> {
    if (proof !== 'sig' || !hasSig || !pad.current || !x.app.media) return null;
    const png = await x.app.media.signaturePng(pad.current.svg(), pad.current.size());
    return saveSignature(x.app.media.codec, png, {
      clientDocumentId: x.app.newId?.() ?? globalThis.crypto.randomUUID(),
      takenAt: new Date(),
      gps: null,
    });
  }

  const confirm = () =>
    void x.save(async () => {
      const sig = await exportSig();
      const draft: PodDraft = { ...draftBase, sig };
      if (short) {
        x.nav.navigate('Fail', { tripId, stopId, mode: 'part', draft });
        return;
      }
      const gps = await x.store.quickPosition();
      const r = await x.store.record({
        tripId: v.trip.id,
        tripStopId: stop.id,
        type: 'COMPLETE',
        outcome: 'DELIVERED',
        gps,
        pods: buildPods(stop, draft),
        files: podShots(draft).map(toNewFile),
      });
      const tm = stopTimes(stop, x.store.get().events);
      const n = noticeOf(
        r.online,
        t('act.delivered', { no: v.no, place: stop.site.name }),
        t('sync.savedOffline'),
      );
      x.nav.reset({
        index: 2,
        routes: [
          { name: 'Home' },
          { name: 'Job', params: { tripId, notice: n } },
          {
            name: 'Done',
            params: {
              tripId,
              stopId,
              summary: {
                kind: 'ok',
                at: nowHhmm(),
                place: stop.site.name,
                receiver: name.trim() || t('common.dash'),
                photos: photos.length + paper.length,
                items: lines.length,
                qty: lines.reduce((a, l) => a + qty[l.lineId]!, 0),
                waitMin: tm.workStart ? waitMinutes(tm, Date.now()) : null,
              },
            },
          },
        ],
      });
    });

  const showExtra =
    rules.checks.length > 0 ||
    rules.choices.length > 0 ||
    rules.note !== 'DISABLED' ||
    rules.pin.level !== 'DISABLED' ||
    rules.rating.level !== 'DISABLED';
  const why = prog.need ? needText(t, prog.need) : undefined;
  return (
    <View style={s.root} testID="screen-pod">
      <AppBar title={t('pod.title')} onBack={() => x.nav.goBack()} sync={x.sync} />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" testID="pod-scroll">
        {cam.denied ? <CamCallout onFix={() => void cam.fix()} /> : null}
        <View style={s.head}>
          <View style={s.headRow}>
            <View style={s.flex}>
              <Text style={s.headTitle}>{stop.site.name}</Text>
              <Text style={s.headSub}>{`${v.no} · ${label}`}</Text>
            </View>
            <Text
              style={[s.prog, { color: prog.done === prog.total ? color.ok : color.text2 }]}
              testID="pod-progress"
            >
              {t('pod.progress', { n: prog.done, total: prog.total })}
            </Text>
          </View>
          <View style={s.bar}>
            <View style={[s.barFill, { width: pct }]} />
          </View>
        </View>

        <StepHead n={1} done={prog.s1} label={t('pod.photos')} testID="pod-step-1" />
        <Block>
          <PhotoStrip shots={photos} onAdd={() => void add(setPhotos)} testID="pod-photos" />
        </Block>

        <StepHead n={2} done={prog.s2} label={t('pod.proof')} testID="pod-step-2" />
        <Block>
          <Segmented
            full
            options={[
              ['sig', t('pod.sig')],
              ['paper', t('pod.paper')],
            ]}
            value={proof}
            onChange={setProof}
            testID="pod-proof"
          />
          {proof === 'sig' ? (
            <SignaturePad ref={pad} onChange={setHasSig} testID="pod-sig" />
          ) : (
            <>
              <PhotoStrip
                shots={paper}
                onAdd={() => void add(setPaper)}
                addLabel={t('photo.addPaper')}
                testID="pod-paper"
              />
              <Text style={s.hint}>{t('pod.paperHint')}</Text>
            </>
          )}
          <TextField
            label={t('pod.name')}
            placeholder={t('pod.namePh')}
            value={name}
            onChangeText={setName}
            maxLength={NOTE_MAX}
            testID="pod-name"
          />
        </Block>

        <StepHead n={3} done label={t('pod.qty')} testID="pod-step-3" />
        <View style={s.group}>
          {lines.map((l) => {
            const planText = t('qty.unit', { n: num(l.plan), unit: l.unit });
            return (
              <QtyRow
                key={l.lineId}
                name={l.name}
                sub={
                  multiDo && l.doNo
                    ? t('pod.planDo', { qty: planText, doNo: l.doNo })
                    : t('pod.plan', { qty: planText })
                }
                value={qty[l.lineId]!}
                max={l.plan}
                valueColor={qty[l.lineId]! < l.plan ? color.err : color.text}
                onChange={(n) => setQtyEdit((q) => ({ ...q, [l.lineId]: n }))}
                testID={`pod-line-${l.lineId}`}
              />
            );
          })}
        </View>
        {short ? <Text style={s.short}>{t('pod.short')}</Text> : null}

        {showExtra ? (
          <>
            <StepHead n={4} done={prog.s4} label={t('pod.checklist')} testID="pod-step-4" />
            <View style={s.group}>
              {rules.checks.map((c) => (
                <CheckRow
                  key={c.key}
                  label={c.label}
                  checked={!!checks[c.key]}
                  onToggle={() => setChecks((v2) => ({ ...v2, [c.key]: !v2[c.key] }))}
                  testID={`pod-check-${c.key}`}
                />
              ))}
            </View>
            {rules.choices.map((c) => (
              <View key={c.key}>
                <SectionLabel>{c.label}</SectionLabel>
                <SheetOptions>
                  {c.options.map((o) => (
                    <SheetOption
                      key={o}
                      label={o}
                      selected={choices[c.key] === o}
                      onPress={() => setChoices((v2) => ({ ...v2, [c.key]: o }))}
                      testID={`pod-choice-${c.key}-${o}`}
                    />
                  ))}
                </SheetOptions>
              </View>
            ))}
            {rules.note !== 'DISABLED' ||
            rules.pin.level !== 'DISABLED' ||
            rules.rating.level !== 'DISABLED' ? (
              <Block>
                {rules.note !== 'DISABLED' ? (
                  <View style={s.field}>
                    <Text style={s.label}>{t('pod.note')}</Text>
                    <TextArea
                      value={note}
                      onChangeText={setNote}
                      maxLength={NOTE_MAX}
                      testID="pod-note"
                    />
                  </View>
                ) : null}
                {rules.pin.level !== 'DISABLED' ? (
                  <TextField
                    label={t('pod.pin', { n: rules.pin.length })}
                    value={pin}
                    onChangeText={(p) => setPin(p.replace(/\D/g, '').slice(0, rules.pin.length))}
                    keyboardType="number-pad"
                    secureTextEntry
                    testID="pod-pin"
                  />
                ) : null}
                {rules.rating.level !== 'DISABLED' ? (
                  <View style={s.field}>
                    <Text style={s.label}>{t('pod.rating')}</Text>
                    <Segmented
                      full
                      options={Array.from(
                        { length: rules.rating.max },
                        (_, i) => [String(i + 1), String(i + 1)] as const,
                      )}
                      value={rating ? String(rating) : ''}
                      onChange={(k) => setRating(Number(k))}
                      testID="pod-rating"
                    />
                  </View>
                ) : null}
              </Block>
            ) : null}
          </>
        ) : null}

        <SectionLabel>
          {rules.barcode === 'REQUIRED' ? t('pod.extraReq') : t('pod.extra')}
        </SectionLabel>
        <View style={s.group}>
          <ScanRow
            icon="scan-qr-code"
            title={t('pod.scan')}
            sub={barcodes.length ? t('pod.scanDone', { n: barcodes.length }) : t('pod.scanIdle')}
            onScan={() =>
              void (async () => {
                if (await cam.ensure()) setScanning(true);
              })()
            }
            testID="pod-scan"
          />
          <View style={s.row}>
            <Text style={s.rowLabel}>{t('pod.weight')}</Text>
            <TextInput
              value={weight}
              onChangeText={(w) => setWeight(w.replace(/[^0-9.]/g, ''))}
              keyboardType="decimal-pad"
              placeholder="0"
              placeholderTextColor={color.text3}
              style={s.weight}
              testID="pod-weight"
            />
          </View>
        </View>
        <View style={s.end} />
      </ScrollView>
      <BottomBar
        primary={{
          label: short ? t('pod.partial') : t('pod.confirm'),
          icon: short ? 'circle-alert' : 'circle-check',
          ok: !why && !x.busy,
          why,
          testID: 'pod-confirm',
          onPress: confirm,
        }}
        secondary={{
          label: t('pod.fail'),
          onPress: () => x.nav.navigate('Fail', { tripId, stopId, mode: 'fail' }),
        }}
        onBlocked={say}
      />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri+sec', inset })} />
      <ScanSheet
        visible={scanning}
        onCode={(c) => {
          if (barcodes.includes(c)) say(t('scan.dup'));
          else {
            setBarcodes((b) => [...b, c]);
            say(t('scan.read', { code: c }));
          }
        }}
        onClose={() => setScanning(false)}
        onBlocked={say}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  flex: { flex: 1 },
  // pd: พื้นขาว padding 12 16 gap 8 · ชื่อ 17/600 + เลขงาน 14 text2 · "ครบ n/N" 600 (ครบ = ok) · แถบ 4 มุม 2 พื้น chip เติม ok
  head: {
    backgroundColor: color.surface,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[8],
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: space[12] },
  headTitle: { ...text.title, color: color.text },
  headSub: { ...text.caption, color: color.text2, fontVariant: ['tabular-nums'] },
  prog: { ...text.button, fontVariant: ['tabular-nums'] },
  bar: {
    height: space[4],
    borderRadius: radius.handle,
    backgroundColor: color.chip,
    overflow: 'hidden',
  },
  barFill: { height: '100%', backgroundColor: color.ok },
  hint: { ...text.caption, color: color.text3 },
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  short: { ...text.label, color: color.err, paddingTop: space[8], paddingHorizontal: space[16] },
  field: { gap: space[6] },
  label: { ...text.label, color: color.text2 },
  row: {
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
  rowLabel: { ...text.rowTitle, flex: 1, color: color.text },
  weight: {
    ...text.body,
    lineHeight: undefined,
    width: size.weightInput,
    height: size.input,
    paddingHorizontal: space[14],
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.surface,
    color: color.text,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  end: { height: space[16] },
});
