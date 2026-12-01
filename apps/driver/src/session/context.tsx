import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { AppController, AppSnapshot } from './controller';

const Ctx = createContext<AppController | null>(null);

export function AppProvider({ app, children }: { app: AppController; children: ReactNode }) {
  return <Ctx.Provider value={app}>{children}</Ctx.Provider>;
}

/** controller ของแอป + snapshot ปัจจุบัน (render ใหม่เมื่อสถานะเปลี่ยน) */
export function useApp(): { app: AppController; snap: AppSnapshot } {
  const app = useContext(Ctx);
  if (!app) throw new Error('useApp() must be used inside <AppProvider>');
  const snap = useSyncExternalStore(app.subscribe, app.get, app.get);
  return { app, snap };
}
