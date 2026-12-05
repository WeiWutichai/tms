import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { DrivingScore, DrivingScoreList } from './useDrivingScores';

/**
 * P2-FLEET-DSCORE คะแนนการขับขี่ (ต้นแบบ TMS v4 `dscore`): การ์ด/แท็บ/คอลัมน์ตามต้นแบบ · เบรกแรง/จอดติดเครื่อง "—" ·
 * กดการ์ด "ต้องปรับปรุง" กรองแท็บ · เลือกเดือนเรียก API เดือนนั้น · drawer = คะแนนที่หักตามสูตร spec + เตือนขับต่อเนื่อง ·
 * แท็บคะแนนใน drawer คนขับ (ต้นแบบ P.sc) + ไม่มีสิทธิ์ = empty state
 */
let scopes = ['*'];
let features = ['fleetx'];
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes, features } }),
}));
const GET = vi.fn();
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: { GET: (...a: unknown[]) => GET(...a) },
}));
const { DrivingScorePage } = await import('./DrivingScorePage');
const { DrivingScoreDrawer } = await import('./DrivingScoreDrawer');
const { DriverScoreTab } = await import('./DriverScoreTab');
const { shiftMonth, thisMonth } = await import('./useDrivingScores');

const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );

const PARAMS = {
  speedLimitKmh: 80,
  speedingMinSeconds: 30,
  continuousMaxMinutes: 240,
  restMinMinutes: 30,
  dailyMaxHours: 8,
  weightSpeeding: 5,
  weightContinuous: 10,
  minRankKm: 300,
};
const row = (over: Partial<DrivingScore> = {}): DrivingScore => ({
  id: 'dscr_1',
  driver: { id: 'drv_1', code: 'DRV-0001', name: 'สมชาย ขับดี' },
  month: '2026-11',
  status: 'PROVISIONAL',
  source: 'driver_app',
  km: '1240.40',
  trips: 18,
  drivingHours: 152.5,
  drivingDays: 20,
  avgHoursPerDay: 7.6,
  dailyExceeded: 0,
  speedingEvents: 3,
  speedingPer100Km: 0.24,
  continuousEvents: 0,
  harshBrakeEvents: null,
  harshAccelEvents: null,
  idlingMinutes: null,
  score: 99,
  tier: 'good',
  rank: 1,
  prevScore: 95,
  trend: [
    { month: '2026-09', score: null },
    { month: '2026-10', score: 95 },
    { month: '2026-11', score: 99 },
  ],
  penalties: { speeding: 1.2, continuous: 0 },
  params: PARAMS,
  computedAt: '2026-11-20T19:00:00.000Z',
  finalizedAt: null,
  ...over,
});
const poor = row({
  id: 'dscr_2',
  driver: { id: 'drv_2', code: 'DRV-0002', name: 'สมหมาย เร็วจัด' },
  km: '410.00',
  trips: 3,
  speedingEvents: 12,
  continuousEvents: 2,
  score: 65,
  tier: 'poor',
  rank: 2,
  prevScore: 72,
  trend: [
    { month: '2026-09', score: null },
    { month: '2026-10', score: 72 },
    { month: '2026-11', score: 65 },
  ],
  dailyExceeded: 1,
  penalties: { speeding: 14.6, continuous: 20 },
});
const list = (data: DrivingScore[]): DrivingScoreList => ({
  month: '2026-11',
  status: 'PROVISIONAL',
  computedAt: '2026-11-20T19:00:00.000Z',
  minRankKm: 300,
  continuousMaxMinutes: 240,
  summary: {
    drivers: data.length,
    avgScore: 82,
    km: '1650.40',
    speedingEvents: 15,
    speedingPer100Km: 0.91,
    continuousEvents: 2,
    idlingHours: null,
  },
  unknownDriver: null,
  counts: { all: data.length, good: 1, normal: 0, poor: 1 },
  data,
});

beforeEach(() => {
  scopes = ['*'];
  features = ['fleetx'];
  GET.mockReset();
  sessionStorage.clear();
});

describe('หน้าคะแนนการขับขี่', () => {
  it('การ์ด 4 ใบ + แท็บ + คอลัมน์ตามต้นแบบ · เบรกแรง/จอดติดเครื่อง = —', async () => {
    GET.mockResolvedValue(ok(list([row(), poor])));
    wrap(<DrivingScorePage />);
    expect(await screen.findByText('สมชาย ขับดี')).toBeTruthy();
    for (const l of [
      'คะแนนเฉลี่ย',
      'ดีมาก (≥ 85)',
      'ต้องปรับปรุง (< 70)',
      'ขับต่อเนื่องเกิน 4 ชม.',
    ])
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    expect(screen.getByText('82')).toBeTruthy();
    for (const h of [
      'อันดับ',
      'คนขับ',
      'คะแนน',
      'ขับเร็วเกินกำหนด',
      'เบรกแรง',
      'จอดติดเครื่อง',
      'ชั่วโมงขับ / วัน',
      'ระดับ',
    ])
      expect(screen.getAllByText(h).length).toBeGreaterThan(0);
    const r = screen.getByText('สมหมาย เร็วจัด').closest('tr')!;
    expect(within(r).getByText('65')).toBeTruthy();
    expect(within(r).getByText('-7 จากเดือนก่อน')).toBeTruthy();
    expect(within(r).getByText('12 ครั้ง')).toBeTruthy();
    expect(within(r).getByText('2 ครั้ง')).toBeTruthy();
    expect(within(r).getAllByText('—').length).toBeGreaterThanOrEqual(2);
    expect(within(r).getByText('ต้องปรับปรุง')).toBeTruthy();
    // หัวหน้า: แหล่งข้อมูลมือถือ (FLT-M §8)
    expect(screen.getByText(/ข้อมูลจาก GPS แอปคนขับ \(มือถือ/)).toBeTruthy();
    // ไม่มีปุ่มส่งผลให้คนขับ (FLT-244)
    expect(screen.queryByText('ส่งผลคะแนนให้คนขับ')).toBeNull();
  });

  it('กดการ์ด "ต้องปรับปรุง" = กรองแท็บ · กดซ้ำ = ล้าง', async () => {
    GET.mockResolvedValue(ok(list([row(), poor])));
    wrap(<DrivingScorePage />);
    await screen.findByText('สมชาย ขับดี');
    fireEvent.click(screen.getByText('ต้องปรับปรุง (< 70)'));
    await waitFor(() => expect(screen.queryByText('สมชาย ขับดี')).toBeNull());
    expect(screen.getByText('สมหมาย เร็วจัด')).toBeTruthy();
    fireEvent.click(screen.getByText('ต้องปรับปรุง (< 70)'));
    expect(await screen.findByText('สมชาย ขับดี')).toBeTruthy();
  });

  it('FLT-241 กลุ่ม "ไม่ทราบคนขับ" = กล่องแยกใต้ตาราง (ไม่อยู่ในอันดับ) · ไม่มีข้อมูล = ไม่แสดง', async () => {
    GET.mockResolvedValue(
      ok({
        ...list([row(), poor]),
        unknownDriver: {
          status: 'PROVISIONAL',
          km: '312.40',
          trips: 2,
          drivingHours: 6.5,
          speedingEvents: 1,
          speedingPer100Km: 0.32,
          continuousEvents: 0,
          computedAt: '2026-11-20T19:00:00.000Z',
        },
      }),
    );
    wrap(<DrivingScorePage />);
    await screen.findByText('สมชาย ขับดี');
    const box = screen.getByTestId('dscore-unknown');
    expect(within(box).getByText('ไม่ทราบคนขับ')).toBeTruthy();
    expect(
      within(box).getByText(
        '2 เที่ยว · 312 กม. · ขับเร็วเกินกำหนด 1 ครั้ง · ขับต่อเนื่องเกิน 4 ชม. 0 ครั้ง',
      ),
    ).toBeTruthy();
    expect(within(box).getByText(/ไม่นับเข้าคะแนนและอันดับของใคร/)).toBeTruthy();
    expect(screen.queryByRole('row', { name: /ไม่ทราบคนขับ/ })).toBeNull();
  });

  it('ไม่มีกลุ่มไม่ทราบคนขับ = ไม่มีกล่อง', async () => {
    GET.mockResolvedValue(ok(list([row()])));
    wrap(<DrivingScorePage />);
    await screen.findByText('สมชาย ขับดี');
    expect(screen.queryByTestId('dscore-unknown')).toBeNull();
  });

  it('เลือกเดือน = เรียก API เดือนนั้น · ว่าง = empty state บอกแหล่งข้อมูล', async () => {
    GET.mockResolvedValue(ok(list([])));
    wrap(<DrivingScorePage />);
    expect(await screen.findByText('ยังไม่มีคะแนนเดือนนี้')).toBeTruthy();
    const months = () =>
      GET.mock.calls
        .filter((c) => c[0] === '/v1/driving-scores')
        .map((c) => c[1].params.query.month);
    expect(months()[0]).toBe(thisMonth());
    const prev = shiftMonth(thisMonth(), -1);
    fireEvent.change(screen.getByLabelText('เลือกเดือน'), { target: { value: prev } });
    await waitFor(() => expect(months()).toContain(prev));
  });
});

describe('drawer คะแนนการขับ', () => {
  it('คะแนน/เดือนก่อน/คะแนนที่หักตามสูตร spec + เตือนขับต่อเนื่อง (ไม่อ้างกฎหมาย) + แนวโน้ม 3 เดือน', async () => {
    GET.mockResolvedValue(ok(poor));
    wrap(<DrivingScoreDrawer id="dscr_2" onClose={() => {}} />);
    expect(await screen.findByText('สมหมาย เร็วจัด')).toBeTruthy();
    expect(screen.getByText('คะแนนการขับขี่ · พ.ย. 2569')).toBeTruthy();
    expect(screen.getByText('65 / 100')).toBeTruthy();
    expect(screen.getByText('72 / 100')).toBeTruthy();
    expect(screen.getByText('3 เที่ยว · 410 กม.')).toBeTruthy();
    expect(screen.getByText('12 ครั้ง · หัก 14.6')).toBeTruthy();
    expect(screen.getByText('2 ครั้ง · หัก 20')).toBeTruthy();
    expect(screen.getAllByText('— ไม่มีข้อมูล (ต้องมี GPS ติดรถ)')).toHaveLength(2);
    expect(screen.getByText('ก.ย. 2569 — · ต.ค. 2569 72 · พ.ย. 2569 65')).toBeTruthy();
    const warn = screen.getByRole('alert');
    expect(warn.textContent).toContain('ขับต่อเนื่องเกิน 4 ชม. 2 ครั้ง');
    expect(warn.textContent).not.toContain('กรมการขนส่ง');
    expect(screen.queryByText('ส่งผลให้คนขับ')).toBeNull();
    // ปุ่ม ⋯ ตามต้นแบบ — เมนูที่ระบบรองรับจริง
    fireEvent.click(screen.getByLabelText('เพิ่มเติม'));
    expect(screen.getByText('คัดลอกลิงก์')).toBeTruthy();
    expect(screen.getByText('ไปหน้าคนขับและผู้รับเหมา')).toBeTruthy();
    fireEvent.click(screen.getByText('กิจกรรม'));
    expect(await screen.findByText('ยังไม่ปิด (ปิดวันที่ 3 ของเดือนถัดไป)')).toBeTruthy();
  });
});

describe('แท็บคะแนนใน drawer คนขับ', () => {
  it('คะแนนเดือนนี้ + แถวหมวด (ค่า · หัก) + ลิงก์ไปหน้าคะแนน', async () => {
    GET.mockResolvedValue(ok(list([poor])));
    wrap(<DriverScoreTab driverId="drv_2" />);
    expect(await screen.findByText('65')).toBeTruthy();
    expect(GET.mock.calls[0]![1].params.query.driver).toBe('drv_2');
    expect(screen.getByText('−14.6')).toBeTruthy();
    expect(screen.getByText('−20')).toBeTruthy();
    expect(screen.getByText(/อันดับ 2 จาก 1 คน · เดือนก่อน 72 · 3 เที่ยว · 410 กม\./)).toBeTruthy();
    expect(screen.getByText('เปิดหน้าคะแนนการขับขี่')).toBeTruthy();
  });

  it('ไม่มีสิทธิ์ / แพ็กเกจไม่มี fleetx = empty state เดิม ไม่เรียก API', async () => {
    scopes = ['master:read'];
    wrap(<DriverScoreTab driverId="drv_2" />);
    expect(await screen.findByText('ยังไม่มีคะแนน')).toBeTruthy();
    expect(GET).not.toHaveBeenCalled();
  });
});
