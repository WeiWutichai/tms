/**
 * server ปลอมของจอปฏิบัติการ (lane mops) — ต่อจาก `driverServer` ของ M2/M3 (ไม่ถูก import จากโค้ดแอป)
 * `/v1/driver/events` รับทุกชนิด (DR-24) ตอบ 207 applied + ผลเฉพาะชนิด · `/v1/driver/expenses` · `/v1/driver/dvir/template`
 */
import { json, type Seen } from '../api/testing';
import type {
  DriverDvirTemplate,
  DriverExpenses,
  DriverSyncBatch,
  DriverSyncResult,
  DriverToday,
} from '../api/types';
import { driverServer } from '../jobs/testing';
import type { CaptureResult, PhotoCapture } from './photo';

export const TEMPLATE: DriverDvirTemplate = {
  vehicleId: 'veh-1',
  templateVersion: 'v-1',
  source: 'SYSTEM',
  items: [
    { code: 'TIRES', label: 'Tyres', critical: true },
    { code: 'LIGHTS', label: 'Lights', critical: true },
    { code: 'HORN', label: 'Horn', critical: false },
  ],
  required: true,
  requiredToday: true,
  doneToday: false,
  lastOdometer: { km: 244872, at: '2026-11-30T11:40:00.000Z' },
};

export const EXPENSES: DriverExpenses = {
  summary: { received: '3000.00', used: '1980.28', balance: '1019.72' },
  current: { advanceNo: 'ADV-2611-0021', tripNo: 'TRP-2611-0041' },
  advances: [],
  expenses: [
    {
      id: 'fl-1',
      logNo: 'FL-1',
      clientEventId: null,
      entryType: 'FUEL',
      amount: '1980.28',
      liters: '62.00',
      odometerKm: 245010,
      stationName: null,
      occurredAt: '2026-12-01T06:52:00+07:00',
      status: 'APPROVED',
      rejectReason: null,
    },
    {
      id: 'fl-2',
      logNo: 'FL-2',
      clientEventId: null,
      entryType: 'PARKING',
      amount: '100.00',
      liters: null,
      odometerKm: null,
      stationName: null,
      occurredAt: '2026-11-02T10:00:00+07:00',
      status: 'REJECTED',
      rejectReason: 'No receipt',
    },
  ],
};

export function opsServer(data: DriverToday) {
  const base = driverServer(data);
  const ops = {
    batches: [] as DriverSyncBatch[],
    expenses: structuredClone(EXPENSES) as DriverExpenses,
    template: structuredClone(TEMPLATE) as DriverDvirTemplate,
    templateCalls: 0,
  };
  const handler = (r: Seen) => {
    if (base.state.offline) throw new TypeError('Network request failed');
    if (r.path === '/v1/driver/events') {
      const b = r.body as DriverSyncBatch;
      ops.batches.push(b);
      base.state.events.push(...(b.events ?? []));
      const ok = (kind: DriverSyncResult['kind'], id: string, extra: Partial<DriverSyncResult>) =>
        ({
          kind,
          clientEventId: id,
          status: 'applied',
          serverId: `s-${id}`,
          ...extra,
        }) satisfies DriverSyncResult;
      const results: DriverSyncResult[] = [
        ...(b.events ?? []).map((e) => ok('event', e.clientEventId, {})),
        ...(b.issues ?? []).map((x, i) =>
          ok('issue', x.clientEventId, {
            issue: {
              issueNo: `ISS-2612-000${i + 1}`,
              workOrderNo: x.category === 'BREAKDOWN' ? 'WO-2612-0012' : null,
              incidentNo: x.category === 'ACCIDENT' ? 'ACC-2612-0007' : null,
            },
          }),
        ),
        ...(b.expenses ?? []).map((x) =>
          ok('expense', x.clientEventId, { expense: { logNo: 'FL-9', status: 'PENDING' } }),
        ),
        ...(b.dvirReports ?? []).map((x) => {
          const crit = x.items.filter(
            (it) =>
              it.status === 'FAIL' &&
              ops.template.items.find((t) => t.code === it.itemCode)?.critical,
          ).length;
          return ok('dvirReport', x.clientEventId, {
            dvir: {
              result: crit ? 'FAIL' : 'PASS',
              criticalDefectCount: crit,
              workOrderNo: crit ? 'WO-2612-0013' : null,
            },
          });
        }),
        ...(b.dvirOverrides ?? []).map((x) => ok('dvirOverride', x.clientEventId, {})),
        ...(b.tripResponses ?? []).map((x) => ok('tripResponse', x.clientEventId, {})),
      ];
      return json(207, { results, serverTime: '2026-12-01T01:00:00.000Z' });
    }
    if (r.path === '/v1/driver/expenses') return json(200, ops.expenses);
    if (r.path === '/v1/driver/dvir/template') {
      ops.templateCalls += 1;
      return json(200, ops.template);
    }
    return base.handler(r);
  };
  return { ...base, ops, handler };
}

/** กล้องปลอม: คืนรูปทุกครั้ง (หรือ 'denied' / null ตามที่ตั้ง) */
export function fakeCamera(result: () => CaptureResult = () => photo()): PhotoCapture & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    take: async (kind) => {
      calls.push(kind);
      return result();
    },
  };
}

let n = 0;
export const photo = () => ({
  uri: `file://photo-${++n}.jpg`,
  mime: 'image/jpeg',
  bytes: 120_000,
  takenAt: Date.parse('2026-12-01T10:30:00+07:00'),
});
