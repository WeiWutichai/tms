import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { Callout } from '../../components/Callout';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { TextField } from '../../components/TextField';
import { Toast, useToast } from '../../components/Toast';
import type { ExpenseEntryType } from '../../api/types';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import { useAccount } from '../../me/context';
import { deriveTrip } from '../../jobs/derive';
import type { RootStackParamList } from '../../navigation/types';
import {
  amountMismatch,
  exceedsTank,
  litersTimesPrice,
  parseDecimal,
  parseKm,
} from '../../ops/money';
import { toNewFile, type Shot } from '../../media/pipeline';
import { recordOps, useOpsItems } from '../../ops/outbox';
import { useCamera } from '../exec/capture';
import { useApp } from '../../session/context';
import { color, space, text } from '../../theme';
import { baht } from './AdvScreen';
import { Box, EndGap, hhmm, PhotoStrip, SectionHead, thaiDate } from './parts';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** ประเภทตามต้นแบบ (ex.types: น้ำมัน · ทางด่วน · ค่าจอด · อื่นๆ) — ค่าปรับ (FINE) ของ docs ต้นแบบไม่มี */
export const EXP_TYPES: readonly ExpenseEntryType[] = ['FUEL', 'TOLL', 'PARKING', 'OTHER'];

type Form = {
  type: ExpenseEntryType;
  receipt: Shot | null;
  st: string;
  L: string;
  ppl: string;
  amt: string;
  odo: string;
  note: string;
};
const empty = (type: ExpenseEntryType): Form => ({
  type,
  receipt: null,
  st: '',
  L: '',
  ppl: '',
  amt: '',
  odo: '',
  note: '',
});

/** ตรวจฟอร์ม M15 — คืนเหตุผลข้อแรกที่ยังส่งไม่ได้ (null = ส่งได้) · ค่าที่ parse แล้วเป็น string ทศนิยม */
export function checkExpense(
  f: Form,
  tankCapacityL: string | null | undefined,
): {
  why: 'exp.needRc' | 'exp.needAmt' | 'exp.needFuel' | 'exp.mis' | 'exp.overTank' | null;
  amount: string | null;
  liters: string | null;
  ppl: string | null;
  km: number | null;
  mismatch: boolean;
  overTank: boolean;
} {
  const fuel = f.type === 'FUEL';
  const amount = parseDecimal(f.amt);
  const liters = fuel ? parseDecimal(f.L) : null;
  const ppl = fuel ? parseDecimal(f.ppl) : null;
  const km = fuel ? parseKm(f.odo) : null;
  const mismatch = !!(liters && ppl && amount && amountMismatch(liters, ppl, amount));
  const overTank = !!(liters && exceedsTank(liters, tankCapacityL));
  const why = !f.receipt
    ? 'exp.needRc'
    : !amount
      ? 'exp.needAmt'
      : fuel && (!liters || km === null)
        ? 'exp.needFuel'
        : overTank
          ? 'exp.overTank'
          : mismatch
            ? 'exp.mis'
            : null;
  return { why, amount, liters, ppl, km, mismatch, overTank };
}

/**
 * M15 บันทึกค่าใช้จ่าย (ต้นแบบ `is.exp` — P2D-ST5-T05 · docs/04 E2 M8 · DRV-202/204)
 * ประเภท · ใบเสร็จ (บังคับ — รูปในแอป) · รายละเอียด (น้ำมัน: ลิตร + ราคา/ลิตร + เลขไมล์) · หมายเหตุ
 * กฎ (plan/14): ลิตร ≤ ความจุถัง × 1.05 · ยอด ≈ ลิตร × ราคา ± 1.00 · เงินเป็น string ทศนิยม · ส่งผ่าน outbox (ออฟไลน์ได้)
 * AI อ่านใบเสร็จซ่อน (DR-09): ถ่ายใบเสร็จแล้วกรอกเอง
 */
export function ExpScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const cam = useCamera(say);
  const { engine } = useOpsItems();
  const [f, setF] = useState<Form>(empty('FUEL'));
  const [busy, setBusy] = useState(false);
  /** กันกดซ้ำก่อนจอ render ใหม่ (state `busy` ยังเป็นค่าเดิมในรอบ render เดียวกัน — review 12 ธ.ค. L-4) */
  const lock = useRef(false);
  const set = (o: Partial<Form>) => setF((x) => ({ ...x, ...o }));
  const fuel = f.type === 'FUEL';

  // รถ/เที่ยวที่ใช้อยู่: เที่ยวที่กำลังทำ (รถของเที่ยว) ไม่งั้นรถประจำ — ความจุถังของรถคันนั้น
  const ctx = useMemo(() => {
    const data = jobs.data;
    const v = data?.trips
      .map((x) => deriveTrip(x, jobs.events))
      .find((x) => x.phase === 'active' || x.phase === 'waitStart');
    const veh = v?.trip.vehicle ?? data?.defaultVehicle ?? null;
    return {
      tripId: v?.trip.id ?? null,
      tank: veh?.tankCapacityL ?? null,
      tripVehicle: !!v?.trip.vehicle,
    };
  }, [jobs.data, jobs.events]);
  const c = checkExpense(f, ctx.tank);

  // UAT 13 ธ.ค. 2569: server ผูกค่าใช้จ่ายกับรถของเที่ยวที่ส่งไป ไม่งั้นรถประจำ — ไม่มีทั้งคู่ = 422 `vehicle_required`
  // บอกก่อนกรอกและไม่ให้ส่ง **เฉพาะเมื่อรู้จริง**: ออนไลน์ + โปรไฟล์ (/driver/me) เพิ่งมาจาก server ว่าไม่มีรถประจำ + ไม่มีเที่ยวที่มีรถ
  // ออฟไลน์ / ดึงโปรไฟล์ไม่ได้ = ไม่รู้ → บันทึกได้ตามเดิม (server ตัดสิน เหตุผลขึ้นที่คิวส่งข้อมูล)
  const { store: account, acc } = useAccount();
  useFocusEffect(
    useCallback(() => {
      void account.refreshMe();
    }, [account]),
  );
  const noVehicle =
    jobs.online &&
    acc.meFresh &&
    !!acc.me &&
    acc.me.driver.defaultVehiclePlate === null &&
    !ctx.tripVehicle;

  const shoot = async () => {
    // docs/01 §5.5 `receiptDocumentId` = 1 ใบ → ถ่ายใหม่ = แทนใบเดิม
    const shot = await cam.capture('RECEIPT', 'exp.takeReceipt');
    if (shot) set({ receipt: shot });
  };

  const submit = async () => {
    if (lock.current || noVehicle || c.why || !f.receipt || !c.amount) return;
    lock.current = true;
    setBusy(true);
    try {
      const rc = f.receipt;
      const r = await recordOps(engine, {
        kind: 'expense',
        tripId: ctx.tripId,
        occurredAt: Date.parse(rc.takenAt),
        files: [toNewFile(rc)],
        body: (x) => ({
          clientEventId: x.clientEventId,
          entryType: f.type,
          amount: c.amount!,
          ...(fuel
            ? {
                liters: c.liters,
                pricePerLiter: c.ppl,
                odometerKm: c.km,
                isFullTank: false,
              }
            : {}),
          stationName: f.st.trim() || null,
          lat: x.gps?.lat ?? null,
          lng: x.gps?.lng ?? null,
          receiptDocumentId: rc.clientDocumentId,
          tripId: ctx.tripId,
          note: f.note.trim() || null,
          occurredAt: x.occurredAt,
        }),
      });
      nav.navigate('Adv', {
        notice: {
          msg: t('act.expense', { type: t(`exp.${f.type}`), amt: baht(t, c.amount) }),
          ...(r.online ? {} : { sub: t('sync.savedOffline') }),
        },
      });
    } catch (e) {
      app.onError(e);
      say(t('job.recordFailed'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return (
    <View style={s.root} testID="screen-exp">
      <AppBar
        title={t('exp.title')}
        onBack={() => nav.goBack()}
        sync={{
          pending: jobs.pending,
          online: jobs.online,
          onPress: () => nav.navigate('Queue'),
        }}
      />
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled">
        {noVehicle ? (
          <Callout tone="warn" title={t('exp.noVehTitle')} desc={t('exp.noVehDesc')} />
        ) : null}
        <SectionHead label={t('exp.type')} />
        <SheetOptions>
          {EXP_TYPES.map((k) => (
            <SheetOption
              key={k}
              testID={`exp-type-${k}`}
              label={t(`exp.${k}`)}
              desc={k === 'FUEL' ? t('exp.fuelDesc') : undefined}
              selected={f.type === k}
              onPress={() => (k === f.type ? undefined : setF(empty(k)))}
            />
          ))}
        </SheetOptions>
        <SectionHead label={t('exp.receipt')} />
        <Box gap={space[10]}>
          <PhotoStrip
            testID="exp-receipt"
            times={f.receipt ? [hhmm(Date.parse(f.receipt.takenAt))] : []}
            label={t('exp.takeReceipt')}
            onAdd={() => void shoot()}
          />
          {!f.receipt ? <Text style={s.hint}>{t('exp.noRcHint')}</Text> : null}
        </Box>
        {f.receipt ? (
          <>
            <SectionHead label={t('exp.detail')} />
            <Box>
              <View style={s.grid}>
                <View style={s.half}>
                  <TextField
                    label={t('exp.date')}
                    value={thaiDate(t, Date.parse(f.receipt.takenAt))}
                    editable={false}
                    testID="exp-date"
                  />
                </View>
                <View style={s.half}>
                  <TextField
                    label={fuel ? t('exp.station') : t('exp.place')}
                    placeholder={fuel ? t('exp.stationPh') : t('exp.placePh')}
                    value={f.st}
                    onChangeText={(v) => set({ st: v })}
                    maxLength={200}
                    testID="exp-st"
                  />
                </View>
                {fuel ? (
                  <>
                    <View style={s.half}>
                      <TextField
                        label={t('exp.liters')}
                        placeholder="0.00"
                        inputMode="decimal"
                        keyboardType="decimal-pad"
                        value={f.L}
                        onChangeText={(v) => set({ L: v })}
                        style={s.right}
                        testID="exp-liters"
                      />
                    </View>
                    <View style={s.half}>
                      <TextField
                        label={t('exp.ppl')}
                        prefix={t('money.sym')}
                        placeholder="0.00"
                        inputMode="decimal"
                        keyboardType="decimal-pad"
                        value={f.ppl}
                        onChangeText={(v) => set({ ppl: v })}
                        style={s.right}
                        testID="exp-ppl"
                      />
                    </View>
                  </>
                ) : null}
                <View style={s.full}>
                  <TextField
                    label={t('exp.amount')}
                    prefix={t('money.sym')}
                    placeholder="0.00"
                    inputMode="decimal"
                    keyboardType="decimal-pad"
                    value={f.amt}
                    onChangeText={(v) => set({ amt: v })}
                    style={s.right}
                    testID="exp-amount"
                  />
                </View>
                {fuel ? (
                  <View style={s.full}>
                    <TextField
                      label={t('exp.odo')}
                      placeholder="0"
                      inputMode="numeric"
                      keyboardType="number-pad"
                      value={f.odo}
                      onChangeText={(v) => set({ odo: v })}
                      testID="exp-odo"
                    />
                  </View>
                ) : null}
                {c.mismatch && c.liters && c.ppl ? (
                  <Text style={[s.full, s.err]} testID="exp-mismatch">
                    {t('exp.mis', { v: baht(t, litersTimesPrice(c.liters, c.ppl)) })}
                  </Text>
                ) : null}
                {c.overTank ? (
                  <Text style={[s.full, s.err]} testID="exp-overtank">
                    {t('exp.overTank', { cap: ctx.tank ?? '' })}
                  </Text>
                ) : null}
                <View style={s.full}>
                  <TextField
                    label={t('common.note')}
                    placeholder={t('exp.notePh')}
                    value={f.note}
                    onChangeText={(v) => set({ note: v })}
                    maxLength={500}
                    testID="exp-note"
                  />
                </View>
              </View>
            </Box>
          </>
        ) : null}
        <EndGap />
      </ScrollView>
      <BottomBar
        onBlocked={say}
        primary={{
          testID: 'exp-send',
          label: t('exp.send'),
          icon: 'send',
          ok: !noVehicle && c.why === null && !busy,
          why: noVehicle
            ? t('itemErr.vehicle_required')
            : c.why === 'exp.mis' && c.liters && c.ppl
              ? t('exp.mis', { v: baht(t, litersTimesPrice(c.liters, c.ppl)) })
              : c.why === 'exp.overTank'
                ? t('exp.overTank', { cap: ctx.tank ?? '' })
                : c.why
                  ? t(c.why)
                  : undefined,
          onPress: () => void submit(),
        }}
      />
      <Toast message={toast} sub={toastSub} bottom={toastBottom({ bar: 'pri', inset })} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  hint: { ...text.caption, color: color.text2 },
  // ex.flds: grid 2 คอลัมน์ · gap 12 10
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space[10], rowGap: space[12] },
  half: { width: '48%', flexGrow: 1, minWidth: 0 },
  full: { width: '100%' },
  right: { textAlign: 'right' },
  err: { ...text.caption, color: color.err },
});
