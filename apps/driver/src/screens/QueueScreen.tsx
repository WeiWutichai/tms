import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../components/AppBar';
import { BottomBar, toastBottom } from '../components/BottomBar';
import { Callout } from '../components/Callout';
import { Icon } from '../components/Icon';
import type { IconName } from '../components/icons.gen';
import { ListGroup, SectionLabel } from '../components/ListRow';
import { StatusBadge } from '../components/StatusBadge';
import { Toast, useToast } from '../components/Toast';
import { useT } from '../i18n';
import { useJobs } from '../jobs/context';
import type { RootStackParamList } from '../navigation/types';
import { queueRows, type QueueRow } from '../offline/queueView';
import type { SyncStatus } from '../offline/sync';
import { useApp } from '../session/context';
import { color, iconSize, radius, size, space, text } from '../theme';
import { ReasonSheet } from './jobs/ReasonSheet';
import { hhmm, localDay, queueLabel } from './me/format';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** ไอคอนตามชนิดรายการ (ต้นแบบ: circle-check ยืนยันส่ง · camera รูป · timer เวลาถึงจุด · play เริ่มงาน · clipboard-check ตรวจรถ) */
export function queueIcon(r: QueueRow): IconName {
  if (r.kind === 'files') return 'camera';
  if (r.kind === 'odometerReading') return 'gauge';
  if (r.kind === 'issue') return 'triangle-alert';
  if (r.kind === 'expense') return 'wallet';
  if (r.kind === 'dvirReport' || r.kind === 'dvirOverride') return 'clipboard-check';
  if (r.kind === 'tripResponse') return 'check';
  const e = r.event;
  if (!e) return 'cloud-upload';
  if (e.type === 'ARRIVE') return 'timer';
  if (e.type === 'DEPART') return e.payload?.marker === 'WORK_START' ? 'play' : 'navigation';
  if (e.type === 'LOADED') return 'package';
  if (e.type === 'COMPLETE') return e.payload?.marker === 'WORK_FINISH' ? 'flag' : 'circle-check';
  if (e.type === 'FAIL') return 'circle-x';
  return 'message-square-text';
}

/**
 * M17 คิวส่งข้อมูล + S4 ส่งข้อมูลไม่สำเร็จ (TMS Driver App.dc.html `is.queue` / `s_fail`) — P2D-ST3-T04
 * รายการจาก outbox ในเครื่อง (spec/04 §19): เวลาที่บันทึก (DRV-221) · ป้าย รอส่ง / กำลังส่ง / ส่งไม่ได้ + เหตุผล + "ส่งซ้ำ" ·
 * "ส่งแล้ววันนี้" · ไม่มีปุ่มลบ (DRV-220) · ส่งเองอัตโนมัติเมื่อเน็ตกลับ (ไม่ต้องเปิดจอนี้ — outbox engine)
 * หัวจอ "ออนไลน์/ออฟไลน์ · ส่งล่าสุด hh:mm" (spec/04 §19 — ต้นแบบไม่มี: [DECISION] spec/12 §3 P2D-ST3-T04)
 */
export function QueueScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const [rows, setRows] = useState<{ pending: QueueRow[]; sent: QueueRow[] } | null>(null);
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState<QueueRow | null>(null);
  const ws = app.workspace();
  const engine = ws?.engine ?? null;

  const load = useCallback(async () => {
    const w = app.workspace();
    if (!w?.db) {
      setRows({ pending: [], sent: [] });
      return;
    }
    const since = new Date(`${localDay(app.now())}T00:00:00`).getTime();
    const [r, s] = await Promise.all([queueRows(w.db, since), w.engine.status()]);
    setRows(r);
    setSt(s);
  }, [app]);

  useEffect(() => {
    void load().catch((e: unknown) => app.onError(e));
    const off = engine?.onChange(() => void load().catch((e: unknown) => app.onError(e)));
    return () => off?.();
  }, [app, engine, load]);

  const online = st?.online ?? jobs.online;
  const pend = rows?.pending ?? [];
  const sent = rows?.sent ?? [];

  const retry = async (r: QueueRow | null) => {
    if (!online) {
      say(t('queue.noSignal'), t('queue.noSignalSub'));
      return;
    }
    if (!engine || busy) return;
    setBusy(true);
    try {
      if (r) await engine.retryFailed([r.clientEventId]);
      else {
        await engine.retryFailed();
        await engine.resume(); // หยุดชั่วคราว (blocked) → ลองใหม่ทันที
      }
      await load();
      const s = await engine.status();
      if (s.pending + s.failed + s.pendingFiles + s.failedFiles === 0) say(t('queue.sentAll'));
      else if (s.pauseError) say(t(s.pauseError.messageKey));
    } catch (e) {
      app.noteError(e);
      say(t('apiErr.generic'));
    } finally {
      setBusy(false);
    }
  };

  /** ระบบไม่รับถาวร → คนขับยืนยันไม่ส่ง + เหตุผล (server เก็บรายการเดิมก่อน จึงเอาออกจากคิว) */
  const discard = async (r: QueueRow, reason: string) => {
    if (!engine || busy) return;
    setBusy(true);
    try {
      const out = await engine.discardFailed({
        clientEventId: r.clientEventId,
        files: r.kind === 'files',
        reason,
      });
      if (out === 'discarded') say(t('queue.discarded'), t('queue.discardedSub'));
      else if (out === 'sent') say(t('queue.sentAll'));
      else say(t('queue.discardWait'), t('queue.discardWaitSub'));
    } catch (e) {
      app.noteError(e);
      say(t('queue.discardFailed'));
    } finally {
      setDiscarding(null);
      setBusy(false);
      await load().catch((e: unknown) => app.onError(e));
    }
  };

  const errLine = (r: QueueRow) =>
    r.state !== 'failed'
      ? ''
      : [
          t(
            r.kind === 'dvirReport' && r.canDiscard
              ? 'queue.dvirRefused'
              : (r.error?.messageKey ?? 'apiErr.generic'),
          ),
          r.attempts > 0 ? t('queue.tries', { n: r.attempts }) : '',
        ]
          .filter(Boolean)
          .join(' · ');

  const blocked = st?.paused === 'blocked' && !!st.pauseError;
  const callout =
    st?.offlineWarning && !(online && blocked) ? (
      <Callout
        tone="warn"
        icon="cloud-off"
        title={t('sync.staleTitle', { h: st.unsentHours })}
        desc={t('sync.staleDesc')}
      />
    ) : !online && pend.length ? (
      <Callout
        tone="warn"
        icon="cloud-off"
        title={t('queue.offlineTitle')}
        desc={t('queue.offlineDesc')}
      />
    ) : st?.paused === 'blocked' && st.pauseError && pend.length ? (
      <Callout tone="err" title={t('queue.blockedTitle')} desc={t(st.pauseError.messageKey)} />
    ) : null;

  return (
    <View style={s.root} testID="screen-queue">
      <AppBar title={t('common.syncQueue')} onBack={() => nav.goBack()} />
      <ScrollView style={s.scroll}>
        {callout}
        {st ? (
          <Text style={s.net} testID="queue-net">
            {[
              t(online ? 'queue.netOnline' : 'queue.netOffline'),
              st.lastSyncAt
                ? t('queue.lastSent', { time: hhmm(st.lastSyncAt) })
                : t('queue.neverSent'),
            ].join(' · ')}
          </Text>
        ) : null}
        {pend.length ? (
          <>
            <SectionLabel>{t('queue.pend', { n: pend.length })}</SectionLabel>
            <ListGroup>
              {pend.map((r) => {
                const err = errLine(r);
                const pct =
                  r.kind === 'files' && r.files && r.files.total
                    ? Math.round((r.files.uploaded / r.files.total) * 100)
                    : null;
                return (
                  <View key={r.key} style={s.row} testID={`queue-row-${r.key}`}>
                    <View style={s.iconBox}>
                      <Icon n={queueIcon(r)} s={iconSize.lg} color={color.text2} />
                    </View>
                    <View style={s.mid}>
                      <Text style={s.label}>{queueLabel(t, r, jobs.data)}</Text>
                      <Text style={s.at}>
                        {t('queue.recordedAt', { time: hhmm(r.occurredMs) })}
                      </Text>
                      {err ? <Text style={s.err}>{err}</Text> : null}
                    </View>
                    <View style={s.right}>
                      {r.state === 'failed' ? (
                        <StatusBadge k="sendFailed" />
                      ) : r.state === 'sending' ? (
                        pct !== null && pct > 0 ? (
                          <StatusBadge k="sendingPct" params={{ p: pct }} />
                        ) : (
                          <StatusBadge k="sending" />
                        )
                      ) : (
                        <StatusBadge k="queued" />
                      )}
                      {r.state === 'failed' ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void retry(r)}
                          style={s.retry}
                          testID={`queue-retry-${r.key}`}
                        >
                          <Text style={s.retryText}>{t('queue.retry')}</Text>
                        </Pressable>
                      ) : null}
                      {r.canDiscard && r.kind === 'dvirReport' ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => nav.navigate('Dvir')}
                          style={s.retry}
                          testID={`queue-redo-${r.key}`}
                        >
                          <Text style={s.retryText}>{t('queue.redoDvir')}</Text>
                        </Pressable>
                      ) : null}
                      {r.canDiscard ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            online
                              ? setDiscarding(r)
                              : say(t('queue.noSignal'), t('queue.discardNeedNet'))
                          }
                          style={s.retry}
                          testID={`queue-discard-${r.key}`}
                        >
                          <Text style={s.discardText}>{t('queue.discard')}</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </ListGroup>
          </>
        ) : rows ? (
          <View style={s.empty} testID="queue-empty">
            <Icon n="cloud" s={iconSize.empty} color={color.muted} />
            <Text style={s.emptyTitle}>{t('queue.emptyTitle')}</Text>
            <Text style={s.emptyDesc}>{t('queue.emptyDesc')}</Text>
          </View>
        ) : null}
        {sent.length ? (
          <>
            <SectionLabel>{t('queue.sentToday')}</SectionLabel>
            <ListGroup>
              {sent.map((r) => (
                <View key={r.key} style={s.sentRow} testID={`queue-sent-${r.key}`}>
                  <Icon n="check" s={iconSize.md} color={color.ok} />
                  <Text style={s.sentLabel}>{queueLabel(t, r, jobs.data)}</Text>
                  <Text style={s.at}>{t('queue.at', { time: hhmm(r.occurredMs) })}</Text>
                </View>
              ))}
            </ListGroup>
          </>
        ) : null}
      </ScrollView>
      {pend.length ? (
        <BottomBar
          primary={{
            testID: 'queue-retry-all',
            label: t(online ? 'queue.retryAll' : 'queue.waitSignal'),
            icon: 'refresh-cw',
            ok: online && !busy,
            why: t('queue.noSignalWhy'),
            onPress: () => void retry(null),
          }}
          onBlocked={say}
        />
      ) : null}
      <ReasonSheet
        visible={discarding !== null}
        title={t('queue.discardTitle')}
        sub={t(
          discarding?.kind === 'dvirReport'
            ? 'queue.discardDvirSub'
            : discarding?.kind === 'files'
              ? 'queue.discardFilesSub'
              : 'queue.discardSub',
          { label: discarding ? queueLabel(t, discarding, jobs.data) : '' },
        )}
        reasons={[]}
        okLabel={t('queue.discardOk')}
        onConfirm={({ note }) => discarding && void discard(discarding, note)}
        onClose={() => setDiscarding(null)}
        onBlocked={say}
        busy={busy}
      />
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ ...(pend.length ? { bar: 'pri' as const } : {}), inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.screenBg },
  scroll: { flex: 1 },
  // หัวจอ (ประกอบจากหัวกลุ่ม: 14 text3 · padding 12 16 0)
  net: {
    ...text.caption,
    color: color.text3,
    paddingTop: space[12],
    paddingHorizontal: space[16],
    fontVariant: ['tabular-nums'],
  },
  // แถวรายการค้าง (qu.pend): min-height 72 · padding 10 16 · gap 14 · พื้นขาว · เส้นล่าง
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
  label: { ...text.rowTitle, color: color.text },
  at: { ...text.rowSub, color: color.text2, fontVariant: ['tabular-nums'] },
  err: { ...text.rowSub, color: color.err },
  right: { alignItems: 'flex-end', gap: space[2] },
  // "ส่งซ้ำ" ปุ่มข้อความ min-height 40 · padding 0 4 · 15/600 accent
  retry: { minHeight: size.calloutAct, paddingHorizontal: space[4], justifyContent: 'center' },
  retryText: { ...text.textButton, color: color.accent },
  discardText: { ...text.textButton, color: color.err },
  // ส่งแล้ววันนี้: min-height 56 · check 20 ok
  sentRow: {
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
  sentLabel: { ...text.body, color: color.text, flex: 1, minWidth: 0 },
  // ว่าง (qu.empty): padding 56 24 · gap 8 · cloud 40 muted
  empty: {
    paddingVertical: space[56],
    paddingHorizontal: space[24],
    alignItems: 'center',
    gap: space[8],
  },
  emptyTitle: { ...text.emptyTitle, color: color.text, textAlign: 'center' },
  emptyDesc: { ...text.body, color: color.text2, textAlign: 'center' },
});
