/** device.ts ต่อ expo-sqlite / expo-secure-store ของจริง — ตรวจด้วย mock ว่าใช้ PRAGMA key และไม่ยอมเปิดฐานถ้าไม่มี SQLCipher */
const mockStore = new Map<string, string>();
const mockCalls: string[] = [];
let mockCipher: string | null = '4.6.1';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'afu',
  getItemAsync: async (k: string) => mockStore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void mockStore.set(k, v),
  deleteItemAsync: async (k: string) => void mockStore.delete(k),
}));
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n: number) => Uint8Array.from({ length: n }, (_, i) => i),
  randomUUID: () => '00000000-0000-4000-8000-000000000001',
}));
jest.mock('expo-network', () => ({
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: undefined }),
  addNetworkStateListener: () => ({ remove: () => undefined }),
}));
jest.mock('expo-sqlite', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { nodeSqlite } = require('./testing') as typeof import('./testing');
  return {
    openDatabaseAsync: async (name: string) => {
      mockCalls.push(`open ${name}`);
      const db = nodeSqlite();
      return {
        ...db,
        execAsync: async (sql: string) => {
          mockCalls.push(sql.startsWith('PRAGMA key') ? 'PRAGMA key' : sql.slice(0, 20));
          if (!sql.startsWith('PRAGMA key')) await db.execAsync(sql);
        },
        getFirstAsync: async (sql: string, p: (string | number | null)[]) =>
          sql === 'PRAGMA cipher_version'
            ? mockCipher
              ? { cipher_version: mockCipher }
              : null
            : db.getFirstAsync(sql, p),
        closeAsync: async () => void mockCalls.push('close'),
      };
    },
  };
});

import { deviceNetwork, openTenantDb } from './device';

beforeEach(() => {
  mockStore.clear();
  mockCalls.length = 0;
  mockCipher = '4.6.1';
});

it('เปิดฐานต่อ tenant: PRAGMA key เป็นคำสั่งแรก · กุญแจอยู่ใน secure mockStore', async () => {
  const r = await openTenantDb('t1');
  expect(r.recovery).toBeNull();
  expect(mockCalls[0]).toBe('open tms-driver-t1.db');
  expect(mockCalls[1]).toBe('PRAGMA key');
  expect(mockStore.get('tms.driver.dbkey.t1')).toMatch(/^[0-9a-f]{64}$/);
});

it('build ไม่มี SQLCipher → ไม่เปิดฐาน (ปิดแล้ว throw)', async () => {
  mockCipher = null;
  await expect(openTenantDb('t1')).rejects.toThrow(/SQLCipher/);
  expect(mockCalls).toContain('close');
});

it('เครือข่าย: เชื่อมต่อแล้วและ isInternetReachable ไม่รู้ = ออนไลน์', async () => {
  expect(await deviceNetwork.isOnline()).toBe(true);
});
