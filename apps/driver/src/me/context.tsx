import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { createMeApi } from '../api/me';
import { t } from '../i18n';
import { useJobs } from '../jobs/context';
import { navigationRef } from '../navigation/ref';
import { syncPushToken } from '../push/push';
import { useApp } from '../session/context';
import { createAccountStore, type AccountSnapshot, type AccountStore } from './store';

/** ดึงข้อความใหม่ทุก 4 นาทีตอนอยู่หน้าจอ (ไม่มี push = poll — docs/04 E2.2) · แยกจากรอบงานวันนี้ (5 นาที) */
export const POLL_INBOX_MS = 4 * 60_000;

const Ctx = createContext<AccountStore | null>(null);

/**
 * ข้อมูล M9 + M18 + push ต่อ session (P2D-ST6-T01/T02, P2D-ST2-T06) — อยู่ใต้ JobsProvider (ชุดจอ "ready")
 * - ดึงข้อความ: เปิดแอป / กลับมาหน้าจอ / ทุก 4 นาทีตอนอยู่หน้าจอ / ได้ push (ไม่มี push = poll)
 * - push: ลงทะเบียน token เมื่อเริ่ม session และทุกครั้งที่กลับมาหน้าจอ (เพิ่งให้สิทธิ์แจ้งเตือน / token หมุน)
 *   ได้ push → ดึงข้อความ + งานวันนี้ · แตะ → เปิด M18
 */
export function MeProvider({ children }: { children: ReactNode }) {
  const { app, snap } = useApp();
  const { store: jobs } = useJobs();
  const key = `${snap.session?.tenantId ?? ''}|${snap.session?.driverId ?? ''}`;
  const serverDeviceId = snap.session?.serverDeviceId ?? null;
  const store = useMemo(
    () =>
      createAccountStore({
        api: createMeApi(app.api),
        db: () => app.workspace()?.db ?? null,
        noteError: app.noteError,
        onError: app.onError,
        now: app.now,
      }),
    [app, key],
  );
  useEffect(() => {
    void store.start();
    const push = app.push;
    const meApi = createMeApi(app.api);
    const syncToken = () => {
      if (!push) return;
      void syncPushToken({
        gateway: push,
        api: meApi,
        db: app.workspace()?.db ?? null,
        serverDeviceId,
      }).catch((e: unknown) => app.noteError(e));
    };
    void push
      ?.setup({ jobs: t('push.chJobs'), messages: t('push.chMessages') })
      .catch((e: unknown) => app.onError(e))
      .then(syncToken);
    let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    const sub = AppState.addEventListener('change', (st) => {
      const was = active;
      active = st === 'active';
      if (active && !was) {
        void store.refresh();
        syncToken();
      }
    });
    const poll = setInterval(() => {
      if (active) void store.refreshInbox();
    }, POLL_INBOX_MS);
    const offRx = push?.onReceive(() => {
      void store.refreshInbox();
      void jobs.refresh();
    });
    const offTap = push?.onTap(() => {
      void store.refreshInbox();
      void jobs.refresh();
      if (navigationRef.isReady()) navigationRef.navigate('Notif');
    });
    return () => {
      sub?.remove?.();
      clearInterval(poll);
      offRx?.();
      offTap?.();
      store.stop();
    };
  }, [app, store, jobs, serverDeviceId]);
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useAccount(): { store: AccountStore; acc: AccountSnapshot } {
  const store = useContext(Ctx);
  if (!store) throw new Error('useAccount() must be used inside <MeProvider>');
  const acc = useSyncExternalStore(store.subscribe, store.get, store.get);
  return { store, acc };
}
