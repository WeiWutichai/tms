import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { FuelTank, TankMove } from './useTank';

/**
 * P2-FLEET-T03 ถังน้ำมันบริษัท (ต้นแบบ TMS v4 `tank`): การ์ด/แท็บ/คอลัมน์ตามต้นแบบ · ยังไม่มีถัง = ตั้งค่าถัง ·
 * ฟอร์มจ่ายน้ำมันเตือน "น้ำมันในถังไม่พอ" · drawer การวัดที่ส่วนต่างผิดปกติ = แถบเตือน + ปรับยอดตามวัด (เหตุผล ≥ 10)
 */
let scopes = ['*'];
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes } }),
}));
vi.mock('../master/HistoryTab', () => ({ HistoryTab: () => <div>history</div> }));
const GET = vi.fn();
const POST = vi.fn();
const PATCH = vi.fn();
vi.mock('../../api', async (orig) => ({
  ...(await orig<typeof import('../../api')>()),
  api: {
    GET: (...a: unknown[]) => GET(...a),
    POST: (...a: unknown[]) => POST(...a),
    PATCH: (...a: unknown[]) => PATCH(...a),
  },
}));
const { TankPage } = await import('./TankPage');
const { TankDrawer } = await import('./TankDrawer');
const { TankFormDrawer, EditTankDrawer } = await import('./TankDialogs');
const { litersNum, ppl2, signedLiters, tabQuery } = await import('./useTank');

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

const tank: FuelTank = {
  id: 'ftnk_1',
  name: 'ถังน้ำมันบริษัท',
  fuelType: 'DIESEL',
  capacityL: '20000.00',
  toleranceL: '20.00',
  tolerancePct: '0.50',
  bookLiters: '12080.00',
  avgCostPerLiter: '31.6429',
  lastDip: null,
  month: '2026-12',
  receivedThisMonthL: '6000.00',
  dispensedThisMonthL: '1610.00',
  lossThisMonthL: '0.00',
  lossThisMonthAmount: '0.00',
  flaggedOpen: 1,
  counts: { all: 11, in: 2, out: 6, meas: 3, flag: 1 },
  version: 1,
};
const move = (over: Partial<TankMove> = {}): TankMove => ({
  id: 'ftmv_1',
  movementNo: 'TK-0008',
  tankId: 'ftnk_1',
  type: 'DIP',
  occurredAt: '2026-12-03T02:00:00.000Z',
  liters: null,
  pricePerLiter: null,
  amount: null,
  vendorId: null,
  vendorName: null,
  docNo: null,
  vehicle: null,
  driverId: null,
  driverName: null,
  odometerKm: null,
  meterBefore: null,
  meterAfter: null,
  meterGap: false,
  fuelLog: null,
  bookLiters: '6360.00',
  measuredLiters: '6570.00',
  varianceLiters: '210.00',
  thresholdLiters: '20.00',
  flagged: true,
  reconciled: false,
  reconciledAt: null,
  reconciledByName: null,
  reconcileReason: null,
  lossCostPerLiter: null,
  lossAmount: null,
  note: null,
  voided: false,
  voidedAt: null,
  voidedByName: null,
  voidReason: null,
  createdByName: 'ผู้คุมถัง',
  createdAt: '2026-12-03T02:00:00.000Z',
  actions: ['reconcile', 'void'],
  version: 1,
  ...over,
});
const dispense = move({
  id: 'ftmv_2',
  movementNo: 'TK-0007',
  type: 'DISPENSE',
  liters: '410.00',
  pricePerLiter: '31.4200',
  amount: '12882.20',
  vehicle: { id: 'veh_1', plate: '70-1234', plateProvince: 'TH-10' },
  odometerKm: 182450,
  fuelLog: { id: 'fuel_1', logNo: 'FX-6912-0003', status: 'PENDING' },
  bookLiters: null,
  measuredLiters: null,
  varianceLiters: null,
  thresholdLiters: null,
  flagged: false,
  actions: [],
});

beforeEach(() => {
  scopes = ['*'];
  GET.mockReset();
  POST.mockReset();
  PATCH.mockReset();
  sessionStorage.clear();
});

describe('ถังน้ำมันบริษัท — ตัวช่วย', () => {
  it('ลิตรแบบต้นแบบ num() · ส่วนต่างมีเครื่องหมาย · ฿/ลิตร 2 ตำแหน่ง · แท็บ → ตัวกรอง API', () => {
    expect(litersNum('12080.00')).toBe('12,080');
    expect(litersNum('180.50')).toBe('180.50');
    expect(signedLiters('210.00')).toBe('+210');
    expect(signedLiters('-50.00')).toBe('-50');
    expect(signedLiters('0.00')).toBe('0');
    expect(ppl2('31.6429')).toBe('31.64');
    expect(ppl2('31.4250')).toBe('31.43');
    expect(tabQuery('in')).toEqual({ type: 'OPENING,RECEIVE' });
    expect(tabQuery('flag')).toEqual({ type: 'DIP', flagged: 'true' });
  });
});

describe('ถังน้ำมันบริษัท — หน้า', () => {
  it('การ์ด + ปุ่ม + คอลัมน์ตามต้นแบบ · ส่วนต่าง "ระบบ · วัดได้"', async () => {
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [tank] })
        : ok({ data: [move(), dispense], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    expect(await screen.findByText('TK-0008')).toBeTruthy();
    for (const l of [
      'คงเหลือในถัง (ลิตร)',
      'รับเข้าเดือนนี้ (ลิตร)',
      'จ่ายออกเดือนนี้ (ลิตร)',
      'จ่ายน้ำมัน',
      'บันทึกวัดยอด',
      'รับน้ำมันเข้าถัง',
      'ผู้ขาย / รถ',
      '฿ / ลิตร',
      'มูลค่า (฿)',
      'กระทบยอด',
    ])
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    expect(screen.getByText('12,080')).toBeTruthy();
    expect(screen.getByText('+210 ลิตร')).toBeTruthy();
    expect(screen.getByText('ระบบ 6,360 · วัดได้ 6,570')).toBeTruthy();
    expect(screen.getByText('31.42')).toBeTruthy();
    expect(screen.getByText('12,882.20')).toBeTruthy();
  });

  it('ยังไม่มีถัง → ปุ่ม "ตั้งค่าถังน้ำมัน" (ผู้มีสิทธิ์อนุมัติ) แทนปุ่มรับ/จ่าย/วัด', async () => {
    GET.mockImplementation(async () => ok({ data: [] }));
    wrap(<TankPage />);
    expect((await screen.findAllByText('ตั้งค่าถังน้ำมัน')).length).toBeGreaterThan(0);
    expect(screen.queryByText('จ่ายน้ำมัน')).toBeNull();
  });

  it('ไม่มีสิทธิ์บันทึก → ไม่มีปุ่มรับ/จ่าย/วัด', async () => {
    scopes = ['fuel-logs:read'];
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [tank] })
        : ok({ data: [], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    await screen.findByText('12,080');
    expect(screen.queryByRole('button', { name: /จ่ายน้ำมัน/ })).toBeNull();
  });
});

describe('ถังน้ำมันบริษัท — ฟอร์มและ drawer', () => {
  it('รับเข้าถัง: ผู้ขาย = รายการปั๊มจากทะเบียนผู้ขาย (ค่าเริ่มรายแรก) → ส่ง vendorId', async () => {
    GET.mockImplementation(async () =>
      ok({
        data: [
          { id: 'ven_1', name: 'PTT สาขาบางนา กม.5' },
          { id: 'ven_2', name: 'บางจาก ลาดกระบัง' },
        ],
      }),
    );
    POST.mockImplementation(async () =>
      ok(move({ type: 'RECEIVE', liters: '100.00', vendorId: 'ven_1', actions: [] })),
    );
    wrap(<TankFormDrawer kind="in" tank={tank} onClose={() => {}} onDone={() => {}} />);
    expect(await screen.findByRole('option', { name: 'PTT สาขาบางนา กม.5' })).toBeTruthy();
    expect(GET.mock.calls[0]![1]).toMatchObject({
      params: { query: { kind: 'FUEL_STATION', status: 'active' } },
    });
    const [liters, ppl, doc] = screen.getAllByRole('textbox');
    fireEvent.change(liters!, { target: { value: '100' } });
    fireEvent.change(ppl!, { target: { value: '31.94' } });
    fireEvent.change(doc!, { target: { value: 'IV-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    await waitFor(() => expect(POST).toHaveBeenCalled());
    expect(POST.mock.calls[0]![1]).toMatchObject({
      body: { vendorId: 'ven_1', liters: '100.00', pricePerLiter: '31.94', docNo: 'IV-1' },
    });
  });

  it('จ่ายน้ำมันเกินคงเหลือ = "น้ำมันในถังไม่พอ" ไม่ส่งคำขอ · หัวฟอร์มแสดงคงเหลือ', async () => {
    GET.mockImplementation(async () =>
      ok({ data: [{ id: 'veh_1', plate: '70-1234', plateProvince: 'TH-10', odometerKm: 1000 }] }),
    );
    wrap(<TankFormDrawer kind="out" tank={tank} onClose={() => {}} onDone={() => {}} />);
    expect(screen.getByText('คงเหลือตามระบบ 12,080 ลิตร')).toBeTruthy();
    const opt = await screen.findByRole('option', { name: /70-1234/ });
    fireEvent.change(opt.closest('select')!, { target: { value: 'veh_1' } });
    const [liters, odo] = screen.getAllByRole('textbox');
    expect((odo as HTMLInputElement).value).toBe('1,000');
    fireEvent.change(liters!, { target: { value: '12081' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('น้ำมันในถังไม่พอ (คงเหลือ 12,080 ลิตร)')).toBeTruthy();
    expect(POST).not.toHaveBeenCalled();
  });

  it('drawer วัดยอดผิดปกติ: แถบเตือนตามเกณฑ์ + ปรับยอดตามวัดต้องมีเหตุผล ≥ 10', async () => {
    GET.mockImplementation(async () => ok(move()));
    POST.mockImplementation(async () => ok(move({ reconciled: true, actions: ['void'] })));
    wrap(
      <TankDrawer id="ftmv_1" tanks={[tank]} canApprove onClose={() => {}} onToast={() => {}} />,
    );
    expect(await screen.findByText('ถังน้ำมันบริษัท · วัดถัง')).toBeTruthy();
    expect(screen.getAllByText('ส่วนต่างผิดปกติ').length).toBeGreaterThan(0);
    expect(
      screen.getByText('ส่วนต่าง +210 ลิตร เกินเกณฑ์ 20 ลิตร ตรวจการจ่ายออกและรอยรั่ว'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /ปรับยอดตามวัด/ }));
    const box = await screen.findByRole('textbox');
    fireEvent.change(box, { target: { value: 'สั้น' } });
    const ok2 = screen.getAllByRole('button', { name: /ปรับยอดตามวัด/ }).pop()!;
    expect((ok2 as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'วัดซ้ำแล้วตรง ปรับตามจริง' } });
    fireEvent.click(ok2);
    await waitFor(() => expect(POST).toHaveBeenCalled());
    expect(POST.mock.calls[0]![0]).toBe('/v1/fuel-tank-movements/{id}/reconcile');
    expect(POST.mock.calls[0]![1]).toMatchObject({
      params: { path: { id: 'ftmv_1' } },
      body: { reason: 'วัดซ้ำแล้วตรง ปรับตามจริง' },
    });
  });

  it('drawer ไม่มีสิทธิ์อนุมัติ = ไม่มีปุ่มปรับยอด/ยกเลิก · จ่ายออกแสดงบันทึกน้ำมันของรถ', async () => {
    GET.mockImplementation(async () => ok(dispense));
    wrap(
      <TankDrawer
        id="ftmv_2"
        tanks={[tank]}
        canApprove={false}
        onClose={() => {}}
        onToast={() => {}}
      />,
    );
    expect(await screen.findByText('FX-6912-0003 · รอตรวจ')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ปรับยอดตามวัด|ยกเลิกรายการ/ })).toBeNull();
  });
});

describe('ถังน้ำมันบริษัท — หลายถัง / ตั้งค่า / ค่าใช้จ่ายน้ำมันสูญหาย (lane tank2)', () => {
  const tank2: FuelTank = {
    ...tank,
    id: 'ftnk_2',
    name: 'ถังสาขาลาดกระบัง',
    bookLiters: '3500.00',
    lossThisMonthL: '170.00',
    lossThisMonthAmount: '5408.39',
    version: 3,
  };

  it('ถังเดียว = ไม่มีช่องเลือกถัง (เหมือนต้นแบบ) · มีปุ่ม ตั้งค่าถัง / เพิ่มถัง สำหรับผู้อนุมัติ', async () => {
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [tank] })
        : ok({ data: [], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    await screen.findByText('12,080');
    expect(screen.queryByRole('combobox', { name: 'เลือกถัง' })).toBeNull();
    expect(screen.getByRole('button', { name: /ตั้งค่าถัง/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /เพิ่มถัง/ })).toBeTruthy();
    expect(screen.queryByTestId('tank-loss')).toBeNull();
  });

  it('หลายถัง → เลือกถังแล้วการ์ด/รายการเปลี่ยนตามถัง + แสดงน้ำมันสูญหายเดือนนี้', async () => {
    GET.mockImplementation(async (path: string, opts?: { params?: { path?: { id?: string } } }) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [tank, tank2] })
        : ok({
            data: opts?.params?.path?.id === 'ftnk_2' ? [move({ movementNo: 'TK-0099' })] : [],
            nextCursor: null,
            hasMore: false,
          }),
    );
    wrap(<TankPage />);
    const pick = (await screen.findByRole('combobox', { name: 'เลือกถัง' })) as HTMLSelectElement;
    expect(pick.value).toBe('ftnk_1');
    fireEvent.change(pick, { target: { value: 'ftnk_2' } });
    expect(await screen.findByText('3,500')).toBeTruthy();
    expect(await screen.findByText('TK-0099')).toBeTruthy();
    expect(screen.getByTestId('tank-loss').textContent).toBe(
      'น้ำมันสูญหายเดือนนี้ 170 ลิตร · ฿5,408.39',
    );
  });

  it('น้ำมันเกินเดือนนี้: คำตามเครื่องหมายเงิน + สีเขียว (ไม่ใช่สีแดง error) · ลิตร/เงินเป็น 0 ทั้งคู่ = ซ่อน', async () => {
    const gainTank = { ...tank, lossThisMonthL: '-0.37', lossThisMonthAmount: '-11.22' };
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [gainTank] })
        : ok({ data: [], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    const el = await screen.findByTestId('tank-loss');
    expect(el.textContent).toBe('น้ำมันเกินเดือนนี้ 0.37 ลิตร · ฿11.22');
    expect(el.style.color).toBe('rgb(23, 115, 63)');
  });

  it('ลิตรเป็น 0 แต่เงินไม่เป็น 0 (หลายรายการหักล้าง) = ยังแสดง · ใช้เครื่องหมายเงิน', async () => {
    const mixed = { ...tank, lossThisMonthL: '0.00', lossThisMonthAmount: '12.50' };
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [mixed] })
        : ok({ data: [], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    const el = await screen.findByTestId('tank-loss');
    expect(el.textContent).toBe('น้ำมันสูญหายเดือนนี้ 0 ลิตร · ฿12.50');
    expect(el.style.color).toBe('rgb(179, 50, 42)');
  });

  it('ตั้งค่าถังที่ยังไม่มีชนิดน้ำมัน: ไม่เลือก = เตือน "จำเป็น" ไม่ส่งคำขอ', async () => {
    wrap(
      <EditTankDrawer tank={{ ...tank, fuelType: null }} onClose={() => {}} onDone={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('กรอกข้อมูลให้ครบ 1 ช่อง')).toBeTruthy();
    expect(PATCH).not.toHaveBeenCalled();
    const sel = screen.getByRole('combobox') as HTMLSelectElement;
    expect(sel.getAttribute('aria-invalid')).toBe('true');
  });

  it('ไม่มีสิทธิ์อนุมัติ → ไม่มีปุ่มตั้งค่าถัง/เพิ่มถัง', async () => {
    scopes = ['fuel-logs:read', 'fuel-logs:write'];
    GET.mockImplementation(async (path: string) =>
      path === '/v1/fuel-tanks'
        ? ok({ data: [tank] })
        : ok({ data: [], nextCursor: null, hasMore: false }),
    );
    wrap(<TankPage />);
    await screen.findByText('12,080');
    expect(screen.queryByRole('button', { name: /ตั้งค่าถัง|เพิ่มถัง/ })).toBeNull();
  });

  it('ตั้งค่าถัง: แก้ค่าเผื่อ → PATCH เฉพาะช่องที่เปลี่ยน + If-Match · % เกิน 100 = เตือน', async () => {
    PATCH.mockImplementation(async () => ok({ ...tank, toleranceL: '30.00', version: 2 }));
    const done = vi.fn();
    wrap(<EditTankDrawer tank={tank} onClose={() => {}} onDone={done} />);
    const [, , tolL, tolP] = screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(tolL!.value).toBe('20');
    expect(tolP!.value).toBe('0.5');
    fireEvent.change(tolP!, { target: { value: '101' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(await screen.findByText('กรอก 0–100')).toBeTruthy();
    expect(PATCH).not.toHaveBeenCalled();
    fireEvent.change(tolP!, { target: { value: '0.5' } });
    fireEvent.change(tolL!, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    await waitFor(() => expect(done).toHaveBeenCalledWith('ถังน้ำมันบริษัท'));
    expect(PATCH.mock.calls[0]![0]).toBe('/v1/fuel-tanks/{id}');
    expect(PATCH.mock.calls[0]![1]).toEqual({
      params: { path: { id: 'ftnk_1' }, header: { 'If-Match': '"1"' } },
      body: { toleranceL: '30.00' },
    });
  });

  it('drawer การวัดที่ปรับยอดแล้ว: ค่าใช้จ่ายน้ำมันสูญหาย / น้ำมันเกิน + ชื่อถังของรายการ', async () => {
    GET.mockImplementation(async () =>
      ok(
        move({
          tankId: 'ftnk_2',
          varianceLiters: '-10.50',
          reconciled: true,
          reconcileReason: 'ปรับยอดตามวัด น้ำมันระเหย',
          lossCostPerLiter: '31.0000',
          lossAmount: '325.50',
          actions: ['void'],
        }),
      ),
    );
    wrap(
      <TankDrawer
        id="ftmv_1"
        tanks={[tank, tank2]}
        canApprove
        onClose={() => {}}
        onToast={() => {}}
      />,
    );
    expect(await screen.findByText('ค่าใช้จ่ายน้ำมันสูญหาย')).toBeTruthy();
    expect(screen.getByText('฿325.50 · ต้นทุนเฉลี่ย 31.00 ฿ / ลิตร ณ เวลาวัด')).toBeTruthy();
    expect(screen.getByText('ถังสาขาลาดกระบัง')).toBeTruthy();
  });

  it('drawer: ส่วนต่างบวกที่ปรับยอดแล้ว = น้ำมันเกิน (ลดค่าใช้จ่าย)', async () => {
    GET.mockImplementation(async () =>
      ok(
        move({
          reconciled: true,
          lossCostPerLiter: '30.3333',
          lossAmount: '-11.22',
          actions: ['void'],
        }),
      ),
    );
    wrap(
      <TankDrawer id="ftmv_1" tanks={[tank]} canApprove onClose={() => {}} onToast={() => {}} />,
    );
    expect(await screen.findByText('น้ำมันเกิน (ลดค่าใช้จ่าย)')).toBeTruthy();
    expect(screen.getByText('฿11.22 · ต้นทุนเฉลี่ย 30.33 ฿ / ลิตร ณ เวลาวัด')).toBeTruthy();
  });
});
