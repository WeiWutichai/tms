import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { th } from '../../i18n/th';
import type { TrackedTrip } from './trackModel';

/**
 * P2D-ST6-T05 หน้าติดตามรถ (ต้นแบบ TMS v4 `vTrack()`) — แผนที่ (MapLibre) ถูก mock: test ข้อมูล/สถานะ/ตัวกรอง/สิทธิ์
 * · KPI 4 ใบกรองรถบนแผนที่ · แท็บ ทั้งหมด/กำลังวิ่ง/ล่าช้า/ถึงแล้ว · รถบริษัท/รถร่วม/ที่มาพิกัด · รายละเอียด + แถบเที่ยวปัจจุบัน
 * · ไม่มีพิกัด = สถานะจาก event · ว่าง / โหลด / ผิดพลาด · โทรหาคนขับเฉพาะผู้มี trips:dispatch
 */
const me = vi.hoisted(() => ({ scopes: ['*'] as string[] }));
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: me.scopes } }),
}));
const mapProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock('./TrackMap', async () => {
  const React = await import('react');
  return {
    TrackMap: React.forwardRef(function TrackMap(p: Record<string, unknown>, ref) {
      mapProps.current = p;
      React.useImperativeHandle(ref, () => ({
        zoomIn: vi.fn(),
        zoomOut: vi.fn(),
        north: vi.fn(),
        fitAll: vi.fn(),
        fitTrip: vi.fn(),
      }));
      React.useEffect(() => (p.onStatus as (s: string) => void)('ready'), []);
      return React.createElement('div', { 'data-testid': 'map' });
    }),
  };
});
vi.mock('./mapLib', () => ({
  glSupport: () => ({ gl: true, gl2: true }),
  prefersReducedMotion: () => false,
}));
const GET = vi.hoisted(() => vi.fn());
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET },
}));
const { TrackPage, LocOffBadge } = await import('./TrackPage');
const { alertsOf, etaText, markerPoint, planLine, pointAt, visibleTrips } =
  await import('./trackModel');

const NOW = Date.parse('2026-12-05T03:00:00Z'); // 10:00 เวลาไทย
const tr = (k: string, p?: Record<string, string | number>) => {
  let s = (th as Record<string, string>)[k] ?? k;
  for (const [a, b] of Object.entries(p ?? {})) s = s.replaceAll(`{${a}}`, String(b));
  return s;
};

const stop = (
  o: Partial<TrackedTrip['stops'][number]> & { id: string },
): TrackedTrip['stops'][number] => ({
  sequence: 1,
  type: 'DELIVERY',
  name: 'คลังชลบุรี',
  status: 'PENDING',
  lat: 13.36,
  lng: 100.98,
  windowEnd: null,
  plannedArrival: null,
  arrivedAt: null,
  departedAt: null,
  ...o,
});
const trip = (o: Partial<TrackedTrip> & { tripId: string }): TrackedTrip => ({
  tripNo: 'TRP-6912-0001',
  tripDate: '2026-12-05',
  tripStatus: 'IN_PROGRESS',
  trackingState: 'RUNNING',
  flags: [],
  vehicle: {
    id: 'veh_1',
    plate: '70-1234',
    typeName: '6 ล้อ',
    ownership: 'OWN',
    vehicleClass: '6W',
    capacityKg: 6000,
  },
  carrierName: null,
  driver: { id: 'drv_1', name: 'สมชาย ขับดี', phone: '081-234-5678' },
  customers: ['บริษัท ปูนไทย จำกัด'],
  weightKg: 4800,
  stops: [
    stop({
      id: 'stp_a',
      sequence: 1,
      type: 'PICKUP',
      name: 'โรงงานบางนา',
      status: 'COMPLETED',
      lat: 13.66,
      lng: 100.6,
    }),
    stop({ id: 'stp_b', sequence: 2 }),
  ],
  nextStopId: 'stp_b',
  etaAt: new Date(NOW + 42 * 60_000).toISOString(),
  lateMinutes: null,
  stoppedMinutes: null,
  offRouteKm: null,
  remainingKm: 41.2,
  completedAt: null,
  position: {
    lat: 13.5,
    lng: 100.8,
    speedKmh: 62,
    heading: 120,
    accuracyM: 8,
    occurredAt: new Date(NOW - 60_000).toISOString(),
    receivedAt: new Date(NOW - 50_000).toISOString(),
    source: 'driver_app',
  },
  lastEventType: 'COMPLETE',
  lastEventAt: new Date(NOW - 30 * 60_000).toISOString(),
  plannedRoute: null,
  driverLocation: null,
  ...o,
});

const RUN = trip({ tripId: 'trp_run' });
const LATE = trip({
  tripId: 'trp_late',
  trackingState: 'LATE',
  flags: ['late'],
  lateMinutes: 25,
  vehicle: { ...RUN.vehicle, id: 'veh_2', plate: '71-2222' },
});
const DONE = trip({
  tripId: 'trp_done',
  tripStatus: 'COMPLETED',
  trackingState: 'ARRIVED',
  completedAt: '2026-12-05T02:15:00Z',
  nextStopId: null,
  vehicle: { ...RUN.vehicle, id: 'veh_3', plate: '72-3333' },
});
const SUB = trip({
  tripId: 'trp_sub',
  trackingState: 'LONG_STOP',
  flags: ['long_stop'],
  stoppedMinutes: 41,
  carrierName: 'หจก. ร่วมขนส่ง',
  vehicle: { ...RUN.vehicle, id: 'veh_4', plate: '73-4444', ownership: 'SUBCONTRACT' },
});
const NOGPS = trip({
  tripId: 'trp_nogps',
  position: null,
  flags: ['no_signal'],
  vehicle: { ...RUN.vehicle, id: 'veh_5', plate: '74-5555' },
});
const ALL = [RUN, LATE, DONE, SUB, NOGPS];

const board = (items: TrackedTrip[]) => ({
  data: {
    date: '2026-12-05',
    generatedAt: new Date(NOW).toISOString(),
    items,
    summary: { running: 0, arrived: 0, late: 0, alert: 0, notStarted: 0, total: items.length },
  },
  response: { ok: true },
});
const trail = {
  data: {
    tripId: 'trp_run',
    plannedRoute: null,
    hasMore: false,
    nextCursor: null,
    data: [0, 1, 2].map((i) => ({
      lat: 13.6 - i * 0.05,
      lng: 100.65 + i * 0.07,
      speedKmh: 50 + i,
      heading: 120,
      accuracyM: 8,
      occurredAt: new Date(NOW - (30 - i * 10) * 60_000).toISOString(),
      receivedAt: new Date(NOW - (30 - i * 10) * 60_000).toISOString(),
      source: 'driver_app' as const,
    })),
  },
  response: { ok: true },
};

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}
const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider>
        <MemoryRouter initialEntries={['/track']}>
          <Routes>
            <Route path="/track" element={ui} />
            <Route path="/trips" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

const cards = () => screen.queryAllByTestId('track-card');
const plates = () => cards().map((c) => c.textContent!.match(/\d\d-\d{4}/)![0]);

beforeEach(() => {
  me.scopes = ['*'];
  GET.mockReset();
  GET.mockImplementation(async (path: string) =>
    path === '/v1/tracking/vehicles' ? board(ALL) : trail,
  );
  try {
    localStorage.clear();
  } catch {
    /* jsdom */
  }
});

describe('ติดตามรถ — ตัวแปลงข้อมูล', () => {
  it('ETA ตามต้นแบบ: ถึงใน N นาที / ล่าช้า N นาที / ถึงแล้ว HH:MM', () => {
    expect(etaText(RUN, NOW, tr)).toBe('ถึงใน 42 นาที');
    expect(etaText(LATE, NOW, tr)).toBe('ล่าช้า 25 นาที');
    expect(etaText(DONE, NOW, tr)).toBe('ถึงแล้ว 09:15');
    expect(etaText({ ...RUN, etaAt: null }, NOW, tr)).toBe('—');
  });
  it('หมุดรถ: ตำแหน่งล่าสุด · ไม่มีพิกัด = จุดแวะล่าสุดที่กดสถานะ (ไม่ใช่รถวิ่ง)', () => {
    expect(markerPoint(RUN)).toEqual({ lng: 100.8, lat: 13.5, heading: 120, live: true });
    expect(markerPoint(NOGPS)).toEqual({ lng: 100.6, lat: 13.66, heading: null, live: false });
    expect(
      markerPoint({ ...NOGPS, stops: NOGPS.stops.map((s) => ({ ...s, status: 'PENDING' })) }),
    ).toBeNull();
  });
  it('เส้นทางแผน: planned_route · ไม่มี = เส้นตรงระหว่างจุด', () => {
    expect(planLine(RUN)).toEqual([
      [100.6, 13.66],
      [100.98, 13.36],
    ]);
    const route = {
      type: 'LineString' as const,
      coordinates: [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
    };
    expect(planLine({ ...RUN, plannedRoute: route })).toHaveLength(3);
  });
  it('ตัวกรองรถบริษัท/รถร่วม/ที่มาพิกัด', () => {
    const f = { own: true, sub: true, src: 'all' as const };
    expect(visibleTrips(ALL, f)).toHaveLength(5);
    expect(visibleTrips(ALL, { ...f, own: false }).map((x) => x.tripId)).toEqual(['trp_sub']);
    expect(visibleTrips(ALL, { ...f, sub: false })).toHaveLength(4);
    expect(visibleTrips(ALL, { ...f, src: 'gps' })).toHaveLength(0);
    expect(visibleTrips(ALL, { ...f, src: 'app' })).toHaveLength(4);
  });
  it('แจ้งเตือน: ออกนอกเส้นทาง/จอดนาน ก่อนล่าช้า · ไม่เกิน 3 · ปิดแล้วไม่ขึ้นซ้ำ', () => {
    const a = alertsOf(ALL, new Set(), tr);
    expect(a.map((x) => [x.plate, x.msg])).toEqual([
      ['73-4444', 'จอดนานเกิน 41 นาที'],
      ['71-2222', 'ล่าช้ากว่า ETA 25 นาที'],
    ]);
    expect(alertsOf(ALL, new Set(['trp_sub']), tr)).toHaveLength(1);
  });
  it('ย้อนดู: ประมาณเชิงเส้นระหว่างจุดที่เก็บจริง', () => {
    const items = trail.data.data;
    const mid = (Date.parse(items[0]!.occurredAt) + Date.parse(items[1]!.occurredAt)) / 2;
    const p = pointAt(items, mid)!;
    expect(p.idx).toBe(0);
    expect(p.lat).toBeCloseTo(13.575, 5);
    expect(pointAt([], mid)).toBeNull();
  });
});

describe('ติดตามรถ — หน้า', () => {
  it('DRV-243 ป้าย "คนขับปิดตำแหน่ง": แสดงเมื่อแอปรายงานไม่ให้สิทธิ์/ปิด GPS · ON/ไม่เคยรายงาน = ไม่แสดง', () => {
    const since = new Date(NOW - 5 * 60_000).toISOString();
    const v = wrap(
      <>
        <LocOffBadge
          trip={trip({ tripId: 'a', driverLocation: { state: 'SERVICE_OFF', since } })}
        />
        <LocOffBadge trip={trip({ tripId: 'b', driverLocation: { state: 'ON', since } })} />
        <LocOffBadge trip={trip({ tripId: 'c' })} />
        <LocOffBadge
          trip={trip({ tripId: 'd', driverLocation: { state: 'PERMISSION_DENIED', since } })}
        />
      </>,
    );
    const b = v.getAllByTestId('track-loc-off');
    expect(b).toHaveLength(2);
    expect(b[0]!.textContent).toBe('คนขับปิดตำแหน่ง');
    expect(b[0]!.title).toBe('คนขับปิด GPS ของเครื่อง ตั้งแต่ 09:55');
    expect(b[1]!.title).toBe('คนขับไม่ให้สิทธิ์ตำแหน่งในแอป ตั้งแต่ 09:55');
  });

  it('KPI 4 ใบ + แท็บพร้อมจำนวน + การ์ดตามต้นแบบ', async () => {
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(5));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ติดตามรถ');
    const kpi = (l: string) => screen.getByText(l, { selector: 'span' }).parentElement!;
    expect(kpi('ล่าช้ากว่า ETA').textContent).toBe('1ล่าช้ากว่า ETA');
    expect(kpi('ออกนอกเส้นทาง / จอดนาน').textContent).toBe('1ออกนอกเส้นทาง / จอดนาน');
    const tabs = screen.getAllByRole('tab').map((x) => x.textContent);
    expect(tabs).toEqual(['ทั้งหมด5', 'กำลังวิ่ง2', 'ล่าช้า1', 'ถึงแล้ว1']);
    const c = cards()[0]!;
    expect(c.textContent).toContain('70-1234');
    expect(c.textContent).toContain('กำลังวิ่ง');
    expect(c.textContent).toContain('โรงงานบางนา');
    expect(c.textContent).toContain('บริษัท ปูนไทย จำกัด');
    expect(c.textContent).toContain('0/1 จุด');
    // รถร่วม: ชื่อผู้รับเหมาต่อท้ายคนขับ
    expect(cards()[3]!.textContent).toContain('· หจก. ร่วมขนส่ง');
    // ส่งเฉพาะคันที่แสดงให้แผนที่
    expect((mapProps.current!.trips as TrackedTrip[]).length).toBe(5);
  });

  it('แท็บ/KPI กรองรายการ + chip ล้างตัวกรอง · รถบริษัท/รถร่วม · ว่าง = "ไม่มีเที่ยวในแท็บนี้"', async () => {
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(5));
    fireEvent.click(screen.getByRole('tab', { name: /ล่าช้า/ }));
    expect(plates()).toEqual(['71-2222']);
    fireEvent.click(screen.getByRole('tab', { name: /ทั้งหมด/ }));
    fireEvent.click(
      screen.getByText('ออกนอกเส้นทาง / จอดนาน', { selector: 'span' }).closest('button')!,
    );
    expect(plates()).toEqual(['73-4444']);
    expect((mapProps.current!.trips as TrackedTrip[]).map((x) => x.tripId)).toEqual(['trp_sub']);
    // chip ในหัวรายการ → ล้าง
    fireEvent.click(screen.getAllByTitle('ล้างตัวกรอง')[0]!);
    expect(cards()).toHaveLength(5);
    fireEvent.click(screen.getByLabelText('รถร่วม'));
    expect(plates()).not.toContain('73-4444');
    fireEvent.click(screen.getByLabelText('รถบริษัท'));
    expect(cards()).toHaveLength(0);
    expect(screen.getByText('ไม่มีเที่ยวในแท็บนี้')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ล้างตัวกรอง' }));
    expect(cards()).toHaveLength(5);
    fireEvent.change(screen.getByLabelText('ที่มาพิกัด'), { target: { value: 'gps' } });
    expect(cards()).toHaveLength(0);
  });

  it('เลือกเที่ยว: รายละเอียด + ความคืบหน้า + แถบเที่ยวปัจจุบัน + ย้อนดูจากเส้นวิ่งจริง + เปิดเที่ยวรถ', async () => {
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(5));
    fireEvent.click(cards()[0]!);
    expect(screen.getByText('TRP-6912-0001')).toBeTruthy();
    expect(screen.getByText('ความคืบหน้าจุดส่ง · 0/1 จุด')).toBeTruthy();
    expect(screen.getByText('รับสินค้า · โรงงานบางนา')).toBeTruthy();
    expect(screen.getByText('ส่งสินค้า · คลังชลบุรี')).toBeTruthy();
    expect(screen.getAllByText('จุดถัดไป').length).toBeGreaterThan(0);
    expect(screen.getByText('4,800.00 / 6,000.00 กก.')).toBeTruthy();
    expect(screen.getByText('ไม่มีเส้นทางแผน — แสดงเส้นตรงระหว่างจุด')).toBeTruthy();
    // โทรหาคนขับ (trips:dispatch)
    expect(screen.getByLabelText('โทรหาคนขับ').getAttribute('href')).toBe('tel:0812345678');
    const bar = screen.getByTestId('track-bar');
    expect(within(bar).getByText('70-1234')).toBeTruthy();
    expect(bar.textContent).toContain('62');
    expect(bar.textContent).toContain('41.2');
    expect(bar.textContent).toContain('คลังชลบุรี');
    expect(mapProps.current!.selectedId).toBe('trp_run');
    // เส้นวิ่งจริงจาก GET /v1/trips/{id}/positions
    await waitFor(() => expect((mapProps.current!.trail as unknown[]).length).toBe(3));
    expect(GET).toHaveBeenCalledWith('/v1/trips/{id}/positions', {
      params: {
        path: { id: 'trp_run' },
        query: { limit: 5000, cursor: undefined, receivedAfter: undefined },
      },
    });
    // อัปเดตรอบถัดไป: ดึงเฉพาะส่วนเพิ่ม (receivedAfter) แล้วรวม — ไม่โหลดทั้งเส้นซ้ำ ไม่มีจุดซ้ำ
    await act(async () => {
      fireEvent.click(screen.getByTitle('อัปเดตเดี๋ยวนี้'));
    });
    await waitFor(() => {
      const calls = GET.mock.calls.filter((c) => c[0] === '/v1/trips/{id}/positions');
      expect(calls.at(-1)![1].params.query.receivedAfter).toMatch(/Z$/);
    });
    expect((mapProps.current!.trail as unknown[]).length).toBe(3);
    // ลากย้อนดู → แผนที่ได้ตำแหน่งย้อนหลัง
    fireEvent.change(within(bar).getByRole('slider'), { target: { value: '500' } });
    expect(mapProps.current!.replay).toBeTruthy();
    expect(bar.textContent).toContain('ย้อนหลัง');
    fireEvent.click(within(bar).getByText('กลับสู่เวลาจริง'));
    expect(mapProps.current!.replay).toBeNull();
    // ติดตามคันนี้ → เลิกติดตาม
    fireEvent.click(screen.getByText('ติดตามคันนี้'));
    expect(mapProps.current!.follow).toBe(true);
    expect(screen.getByText('เลิกติดตาม')).toBeTruthy();
    fireEvent.click(screen.getByText('เปิดเที่ยวรถ'));
    expect(screen.getByTestId('where').textContent).toBe('/trips?open=trp_run');
  });

  it('ไม่มีพิกัด: สถานะจาก event + ปิดปุ่มติดตาม/ย้อนดู · ไม่มีสิทธิ์จ่ายงาน = ไม่มีปุ่มโทร', async () => {
    me.scopes = ['trips:read'];
    GET.mockImplementation(async (path: string) =>
      path === '/v1/tracking/vehicles'
        ? board([NOGPS])
        : {
            data: {
              tripId: 'trp_nogps',
              plannedRoute: null,
              hasMore: false,
              nextCursor: null,
              data: [],
            },
            response: { ok: true },
          },
    );
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(1));
    fireEvent.click(cards()[0]!);
    expect(screen.getByText('ยังไม่มีตำแหน่งจากรถ — แสดงสถานะล่าสุดจากการกดของคนขับ')).toBeTruthy();
    expect((screen.getByText('ติดตามคันนี้').closest('button') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByLabelText('โทรหาคนขับ')).toBeNull();
    await waitFor(() =>
      expect((screen.getByRole('slider') as HTMLInputElement).disabled).toBe(true),
    );
    expect(screen.getByRole('button', { name: 'เล่นย้อนหลัง' })).toHaveProperty('disabled', true);
    // อัปเดตล่าสุด = เวลาของ event
    expect(screen.getByTestId('track-bar').textContent).toContain('09:30:00');
  });

  it('แจ้งเตือนมุมซ้ายล่าง: กดแล้วเลือกเที่ยว · ปิดแล้วหาย', async () => {
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(5));
    expect(screen.getByText('จอดนานเกิน 41 นาที')).toBeTruthy();
    fireEvent.click(screen.getAllByLabelText('ปิด')[0]!);
    expect(screen.queryByText('จอดนานเกิน 41 นาที')).toBeNull();
    fireEvent.click(screen.getByText('ล่าช้ากว่า ETA 25 นาที'));
    expect(mapProps.current!.selectedId).toBe('trp_late');
  });

  it('โหมด 2D/3D จำต่อเครื่อง · โหลด / ผิดพลาด / ลองใหม่', async () => {
    let fail = true;
    GET.mockImplementation(async (path: string) => {
      if (path === '/v1/tracking/vehicles' && fail)
        return {
          error: { code: 'internal_error', status: 500, title: '', type: '' },
          response: { ok: false, status: 500 },
        };
      return path === '/v1/tracking/vehicles' ? board(ALL) : trail;
    });
    wrap(<TrackPage />);
    expect(screen.getAllByTestId('track-skeleton')).toHaveLength(4);
    await waitFor(() => expect(screen.getByText('โหลดข้อมูลรถไม่สำเร็จ')).toBeTruthy());
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByText('ลองใหม่'));
    });
    await waitFor(() => expect(cards()).toHaveLength(5));
    fireEvent.click(screen.getByRole('button', { name: '2D' }));
    expect(mapProps.current!.mode).toBe('2d');
    expect(localStorage.getItem('tms_trk_mode')).toBe('2d');
    fireEvent.click(screen.getByRole('button', { name: '3D' }));
    expect(mapProps.current!.mode).toBe('3d');
  });

  it('แผนที่ใช้ไม่ได้ (ไม่มี WebGL) → แถบแจ้ง + รายการยังใช้ได้', async () => {
    wrap(<TrackPage />);
    await waitFor(() => expect(cards()).toHaveLength(5));
    act(() => (mapProps.current!.onStatus as (s: string) => void)('no-gl'));
    expect(screen.getByRole('status').textContent).toContain('ไม่รองรับ WebGL');
    expect(cards()).toHaveLength(5);
  });
});
