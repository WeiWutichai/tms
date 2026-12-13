import { useRoute, type RouteProp } from '@react-navigation/native';
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { SectionLabel } from '../../components/ListRow';
import { Segmented } from '../../components/Segmented';
import { TextField } from '../../components/TextField';
import { Toast, useToast } from '../../components/Toast';
import { useT, type T } from '../../i18n';
import { MAX_PHOTOS_PER_STOP, saveSignature, toNewFile, type Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import { color, space, text } from '../../theme';
import { nowHhmm, num } from '../jobs/format';
import { NOTE_MAX } from '../jobs/ReasonSheet';
import { useCamera } from './capture';
import {
  buildPods,
  failOutcome,
  nextDays,
  podProgress,
  podRules,
  podShots,
  reasonsFor,
  stopLines,
  type After,
  type PodDraft,
} from './model';
import { ChecklistFields, hasChecklist, needText, type ChecklistValue } from './Checklist';
import {
  Block,
  CamCallout,
  HeadBlock,
  PhotoStrip,
  QtyRow,
  ScanRow,
  ScanSheet,
  TextArea,
} from './parts';
import { SignaturePad, type SignaturePadHandle } from './SignaturePad';
import { noticeOf, useStop } from './useStop';

/** "4 พ.ย." */
export function dayMonth(t: T, d: Date): string {
  const m = t('date.months').split(',')[d.getMonth()] ?? String(d.getMonth() + 1);
  return t('date.dm', { d: d.getDate(), m });
}

const EMPTY_DRAFT: PodDraft = {
  photos: [],
  proof: 'sig',
  sig: null,
  paper: [],
  name: '',
  qty: {},
  weight: '',
  barcodes: [],
  note: '',
  checks: {},
  choices: {},
  pin: '',
  rating: null,
};

/**
 * M13 ส่งไม่สำเร็จ / บางส่วน (TMS Driver App.dc.html `is.fail` — P2D-ST4-T04 · docs/04 E2 M4 "ส่งไม่สำเร็จ" + Undelivered-retain · DRV-170–173)
 * โหมด ส่งไม่สำเร็จ | ส่งบางส่วน · เหตุผลจาก reason master (`stopReasons` — snapshot ข้อความที่ server: DRV-170; ต้องหมายเหตุ = ช่อง "ระบุเหตุผล")
 * · จำนวน: ส่งได้/คืน (คืน = แผน − ส่งได้ อัตโนมัติ) · รูปหลักฐาน — บังคับตามธงของเหตุผล / checklist ชุดไม่สำเร็จ (docs/spec — ต้นแบบบังคับเสมอ)
 * · สินค้าที่ไม่ได้ส่ง: นัดส่งใหม่ (ของยังอยู่บนรถ → UNDELIVERED_RETAIN · วันที่ผู้รับขอ = ข้อเสนอในหมายเหตุ ไม่จัดรถ) / คืนคลังต้นทาง / รอฝ่ายจัดรถ
 * จุดรับ (DRV-173 รับไม่สำเร็จ): โหมดส่งไม่สำเร็จเท่านั้น รูปแนบใน `payload.photoDocumentIds` (pods ใช้ได้เฉพาะจุดส่ง)
 */
export function FailScreen() {
  const { t } = useT();
  const p = useRoute<RouteProp<RootStackParamList, 'Fail'>>().params;
  const { tripId, stopId } = p;
  const [toast, say, toastSub] = useToast();
  const inset = useSafeAreaInsets().bottom;
  const x = useStop(tripId, stopId, say);
  const cam = useCamera(say);
  const stop = x.st?.stop ?? null;
  const lines = useMemo(() => (stop ? stopLines(stop) : []), [stop]);
  const draft = p.draft ?? EMPTY_DRAFT;
  const isPickup = stop?.type === 'PICKUP';
  const [mode, setMode] = useState<'fail' | 'part'>(isPickup ? 'fail' : p.mode);
  const delFor = (m: 'fail' | 'part'): Record<string, number> =>
    Object.fromEntries(
      lines.map((l) => {
        if (m === 'fail') return [l.lineId, 0];
        const q = draft.qty[l.lineId] ?? l.plan;
        // ต้นแบบ: เข้าโหมดบางส่วน = จำนวนจาก M4 (ครบแผน → ลด 1)
        return [l.lineId, q < l.plan ? q : Math.max(0, q - 1)];
      }),
    );
  const [del, setDel] = useState<Record<string, number>>(() =>
    p.mode === 'part' && !isPickup
      ? Object.fromEntries(lines.map((l) => [l.lineId, draft.qty[l.lineId] ?? l.plan]))
      : delFor('fail'),
  );
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [reasonNote, setReasonNote] = useState('');
  const [photos, setPhotos] = useState<Shot[]>([]);
  const [after, setAfter] = useState<After>('res');
  const [day, setDay] = useState('0');
  const [note, setNote] = useState('');
  // หลักฐานชุดไม่สำเร็จที่ลูกค้าบังคับ (ลายเซ็น/ชื่อ/ข้อของลูกค้า/สแกน — review MAJOR 4)
  const [hasSig, setHasSig] = useState(false);
  const [name, setName] = useState('');
  const [cl, setCl] = useState<ChecklistValue>({
    checks: {},
    choices: {},
    note: '',
    pin: '',
    rating: null,
  });
  const [barcodes, setBarcodes] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const pad = useRef<SignaturePadHandle | null>(null);
  // นิ้วอยู่ในช่องลายเซ็น = จอไม่เลื่อน (UAT 13 ธ.ค. — ลากเฉียง/แนวตั้งแล้วจอแย่งนิ้ว เส้นขาด)
  const [signing, setSigning] = useState(false);
  const days = useMemo(() => nextDays(new Date()), []);
  const failRules = useMemo(
    () => podRules(stop ? stop.deliveryOrders.map((d) => d.podRequirements?.failure) : []),
    [stop],
  );
  const successRules = useMemo(
    () => podRules(stop ? stop.deliveryOrders.map((d) => d.podRequirements?.success) : []),
    [stop],
  );

  if (!x.v || !x.st || !stop) {
    return (
      <View style={s.root} testID="screen-fail">
        <AppBar title={t('fail.modeFail')} onBack={() => x.nav.goBack()} sync={x.sync} />
      </View>
    );
  }
  const v = x.v;
  const part = mode === 'part';
  const reasons = reasonsFor(mode, x.jobs.data?.stopReasons ?? []);
  const reason = reasons.find((r) => r.id === reasonId) ?? null;
  const dq = (id: string) => del[id] ?? 0;
  const failChecklist = !part && !isPickup;
  const photoMin = Math.max(
    reason?.requiresPhoto ? 1 : 0,
    failChecklist && failRules.photo.level === 'REQUIRED' ? Math.max(1, failRules.photo.min) : 0,
  );
  // ไม่สำเร็จ (จุดส่ง): ครบชุดไม่สำเร็จของลูกค้า — หมายเหตุใช้ช่อง "หมายเหตุ" ของจอ · รูปตรวจแยก (ข้อความของ M13)
  const failNeed = failChecklist
    ? podProgress(
        {
          photos: [],
          proof: 'sig',
          paper: [],
          name,
          qty: {},
          weight: '',
          barcodes,
          ...cl,
          note,
          hasSig,
        },
        { ...failRules, photo: { level: 'DISABLED', min: 0 } },
      ).need
    : null;
  // บางส่วน: หลักฐานชุดสำเร็จต้องครบ (จาก M4 + รูปที่เพิ่มที่นี่) — ขาด = กลับไปกรอกที่ M4 (review MAJOR 3)
  const partNeed = part
    ? podProgress(
        { ...draft, photos: [...draft.photos, ...photos], hasSig: !!draft.sig },
        successRules,
      ).need
    : null;
  const why = !reason
    ? t('fail.needReason')
    : reason.requiresNote && !reasonNote.trim()
      ? t('fail.needNote')
      : photos.length < photoMin
        ? t('fail.needPhoto')
        : part && !lines.some((l) => dq(l.lineId) > 0)
          ? t('fail.needQty')
          : partNeed
            ? `${needText(t, partNeed)} · ${t('fail.backToPod')}`
            : failNeed
              ? needText(t, failNeed)
              : undefined;
  const dayText = (i: number) =>
    i === 0 ? t('fail.tomorrow', { d: dayMonth(t, days[0]!) }) : dayMonth(t, days[i]!);
  const afterText =
    after === 'res'
      ? t('fail.noteRes', { d: dayMonth(t, days[Number(day)]!) })
      : after === 'ret'
        ? t('fail.afterRet')
        : t('fail.afterWait');
  const reasonText = reason
    ? reason.requiresNote && reasonNote.trim()
      ? `${reason.label}: ${reasonNote.trim()}`
      : reason.label
    : '';

  async function addPhoto() {
    if (photos.length + draft.photos.length + draft.paper.length >= MAX_PHOTOS_PER_STOP) {
      say(t('cam.max', { n: MAX_PHOTOS_PER_STOP }));
      return;
    }
    const s2 = await cam.capture('POD_PHOTO');
    if (s2) setPhotos((ps) => [...ps, s2]);
  }

  /** ลายเซ็นของชุดไม่สำเร็จ → PNG (ตอนกดบันทึกเท่านั้น) */
  async function exportSig(): Promise<Shot | null> {
    if (!failChecklist || !hasSig || !pad.current || !x.app.media) return null;
    const png = await x.app.media.signaturePng(pad.current.svg(), pad.current.size());
    return saveSignature(x.app.media.codec, png, {
      clientDocumentId: x.app.newId?.() ?? globalThis.crypto.randomUUID(),
      takenAt: new Date(),
      gps: null,
    });
  }

  const submit = () =>
    void x.save(async () => {
      if (!reason) return;
      const gps = await x.store.quickPosition();
      const sig = await exportSig();
      const noteAll = [
        reason.requiresNote ? reasonNote.trim() : '',
        isPickup ? '' : afterText,
        note.trim(),
      ]
        .filter(Boolean)
        .join(' · ')
        .slice(0, NOTE_MAX);
      const ids = photos.map((ph) => ph.clientDocumentId);
      const r = part
        ? await x.store.record({
            tripId: v.trip.id,
            tripStopId: stop.id,
            type: 'COMPLETE',
            outcome: 'PARTIAL',
            reasonCodeId: reason.id,
            ...(noteAll ? { note: noteAll } : {}),
            gps,
            pods: buildPods(stop, draft, {
              qty: del,
              rejectReasonId: reason.id,
              extraPhotos: photos,
            }),
            files: podShots(draft, photos).map(toNewFile),
          })
        : await x.store.record({
            tripId: v.trip.id,
            tripStopId: stop.id,
            type: 'FAIL',
            outcome: isPickup ? 'FAILED' : failOutcome(after, reason),
            reasonCodeId: reason.id,
            ...(noteAll ? { note: noteAll } : {}),
            gps,
            ...(isPickup
              ? ids.length
                ? { payload: { photoDocumentIds: ids } }
                : {}
              : {
                  pods: stop.deliveryOrders.map((d) => ({
                    deliveryOrderId: d.id,
                    photoDocumentIds: ids,
                    ...(note.trim() ? { note: note.trim().slice(0, NOTE_MAX) } : {}),
                    ...(name.trim() ? { receiverName: name.trim() } : {}),
                    ...(sig ? { signatureDocumentId: sig.clientDocumentId } : {}),
                    ...(Object.keys(cl.checks).length ? { checks: cl.checks } : {}),
                    ...(Object.keys(cl.choices).length ? { choices: cl.choices } : {}),
                    ...(cl.pin ? { pin: cl.pin } : {}),
                    ...(cl.rating ? { rating: cl.rating } : {}),
                    ...(barcodes.length ? { barcodes } : {}),
                  })),
                }),
            files: [...photos, ...(sig ? [sig] : [])].map(toNewFile),
          });
      const msg = t(part ? 'act.partial' : 'act.failed', { no: v.no, reason: reasonText });
      const n = noticeOf(r.online, msg, t('sync.savedOffline'));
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
                kind: part ? 'part' : 'fail',
                at: nowHhmm(),
                place: stop.site.name,
                photos: photos.length + (part ? draft.photos.length + draft.paper.length : 0),
                items: lines.length,
                qty: lines.reduce((a, l) => a + dq(l.lineId), 0),
                waitMin: null,
                reason: reasonText,
                after: isPickup ? t('common.dash') : afterText,
              },
            },
          },
        ],
      });
    });

  return (
    <View style={s.root} testID="screen-fail">
      <AppBar
        title={part ? t('fail.modePart') : t('fail.modeFail')}
        onBack={() => x.nav.goBack()}
        sync={x.sync}
      />
      <ScrollView
        style={s.scroll}
        keyboardShouldPersistTaps="handled"
        scrollEnabled={!signing}
        testID="fail-scroll"
      >
        {cam.denied ? <CamCallout onFix={() => void cam.fix()} /> : null}
        <HeadBlock title={stop.site.name}>
          {isPickup ? null : (
            <Segmented
              full
              options={[
                ['fail', t('fail.modeFail')],
                ['part', t('fail.modePart')],
              ]}
              value={mode}
              onChange={(m) => {
                setMode(m);
                setDel(delFor(m));
                setReasonId(null);
              }}
              testID="fail-mode"
            />
          )}
        </HeadBlock>

        <SectionLabel>{t('fail.reason')}</SectionLabel>
        <SheetOptions>
          {reasons.map((r) => (
            <SheetOption
              key={r.id}
              label={r.label}
              selected={reasonId === r.id}
              onPress={() => setReasonId(r.id)}
              testID={`fail-reason-${r.id}`}
            />
          ))}
        </SheetOptions>
        {reasons.length === 0 ? <Text style={s.empty}>{t('fail.noReasons')}</Text> : null}
        {reason?.requiresNote ? (
          <Block>
            <TextField
              label={t('fail.reasonNote')}
              value={reasonNote}
              onChangeText={setReasonNote}
              maxLength={NOTE_MAX}
              testID="fail-reason-note"
            />
          </Block>
        ) : null}

        <SectionLabel>{t('fail.qty')}</SectionLabel>
        <View style={s.group}>
          {lines.map((l) => (
            <QtyRow
              key={l.lineId}
              name={l.name}
              sub={t('fail.qtySub', {
                d: num(dq(l.lineId)),
                r: num(l.plan - dq(l.lineId)),
                unit: l.unit,
              })}
              value={dq(l.lineId)}
              max={l.plan}
              editable={part}
              onChange={(n) => setDel((d) => ({ ...d, [l.lineId]: n }))}
              testID={`fail-line-${l.lineId}`}
            />
          ))}
        </View>

        <SectionLabel>{photoMin > 0 ? t('fail.photosReq') : t('fail.photos')}</SectionLabel>
        <Block>
          <PhotoStrip shots={photos} onAdd={() => void addPhoto()} testID="fail-photos" />
        </Block>

        {failChecklist && failRules.signature !== 'DISABLED' ? (
          <>
            <SectionLabel>{t('pod.proof')}</SectionLabel>
            <Block>
              <SignaturePad
                ref={pad}
                onChange={setHasSig}
                onSigning={setSigning}
                testID="fail-sig"
              />
              <TextField
                label={t('pod.name')}
                placeholder={t('pod.namePh')}
                value={name}
                onChangeText={setName}
                maxLength={NOTE_MAX}
                testID="fail-name"
              />
            </Block>
          </>
        ) : null}
        {failChecklist && hasChecklist(failRules, false) ? (
          <>
            <SectionLabel>{t('pod.checklist')}</SectionLabel>
            <ChecklistFields
              rules={failRules}
              value={cl}
              onChange={setCl}
              idPrefix="fail"
              withNote={false}
            />
          </>
        ) : null}
        {failChecklist && failRules.barcode !== 'DISABLED' ? (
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
              testID="fail-scan"
            />
          </View>
        ) : null}
        {isPickup ? null : (
          <>
            <SectionLabel>{t('fail.after')}</SectionLabel>
            <SheetOptions>
              <SheetOption
                label={t('fail.afterRes')}
                desc={t('fail.afterResDesc')}
                selected={after === 'res'}
                onPress={() => setAfter('res')}
                testID="fail-after-res"
              />
              <SheetOption
                label={t('fail.afterRet')}
                selected={after === 'ret'}
                onPress={() => setAfter('ret')}
                testID="fail-after-ret"
              />
              <SheetOption
                label={t('fail.afterWait')}
                selected={after === 'wait'}
                onPress={() => setAfter('wait')}
                testID="fail-after-wait"
              />
            </SheetOptions>
            {after === 'res' ? (
              <View style={s.days}>
                <Text style={s.label}>{t('fail.day')}</Text>
                <Segmented
                  full
                  options={[0, 1, 2].map((i) => [String(i), dayText(i)] as const)}
                  value={day}
                  onChange={setDay}
                  testID="fail-day"
                />
              </View>
            ) : null}
          </>
        )}

        <SectionLabel>{t('fail.note')}</SectionLabel>
        <Block>
          <TextArea
            value={note}
            onChangeText={setNote}
            placeholder={t('fail.notePh')}
            maxLength={NOTE_MAX}
            testID="fail-note"
          />
        </Block>
        <View style={s.end} />
      </ScrollView>
      <BottomBar
        primary={{
          label: part ? t('fail.savePart') : t('fail.saveFail'),
          icon: 'save',
          ok: !why && !x.busy,
          why,
          testID: 'fail-submit',
          onPress: submit,
        }}
        onBlocked={say}
      />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri', inset })} />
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
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  empty: {
    ...text.caption,
    color: color.text3,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
  },
  label: { ...text.label, color: color.text2 },
  // fl.isRes: พื้นขาว padding 12 16 เส้นล่าง gap 8
  days: {
    backgroundColor: color.surface,
    paddingVertical: space[12],
    paddingHorizontal: space[16],
    borderBottomWidth: 1,
    borderBottomColor: color.lineSoft,
    gap: space[8],
  },
  end: { height: space[16] },
});
