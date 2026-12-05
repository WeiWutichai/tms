import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { th } from '../../i18n/th';
import type { Vendor } from './useVendors';

/**
 * PLAN §11.1 ผู้ขาย / อู่ซ่อม (ต้นแบบ TMS v4 specVend · kpisG('vend') · cfVend · vPanelG `vend`)
 */
vi.mock('../../shell/AppShell', () => ({
  useMe: () => ({ data: { tenant: { yearStyle: 'BE' }, scopes: ['*'] } }),
}));
vi.mock('../master/HistoryTab', () => ({ HistoryTab: () => <div>history</div> }));
const create = vi.fn();
const v1: Vendor = {
  id: 'ven_1',
  code: 'VEN-0001',
  name: 'อู่ ช.เจริญการช่าง',
  taxId: '0105548012345',
  branchCode: '00000',
  kinds: ['GARAGE'],
  creditTermDays: 30,
  priceNote: 'ค่าแรงเปลี่ยนชุดเกียร์ ฿6,500.00',
  status: 'active',
  stats: { purchaseYtd: '486200.00', workOrders: 3, avgRepairDays: 3.2, rating: null },
  version: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const v2: Vendor = {
  ...v1,
  id: 'ven_2',
  code: 'VEN-0002',
  name: 'PTT สาขาบางนา กม.5',
  taxId: null,
  kinds: ['FUEL_STATION'],
  creditTermDays: 0,
  priceNote: null,
  stats: { purchaseYtd: '0.00', workOrders: 0, avgRepairDays: null, rating: null },
};
vi.mock('./useVendors', async (orig) => ({
  ...(await orig<typeof import('./useVendors')>()),
  useVendorList: () => ({
    q: { isError: false },
    rows: [v1, v2],
    loading: false,
    page: { index: 0, size: 10, hasNext: false, visited: 1, rowsOnPage: 2, total: 2 },
    setSize: () => {},
    next: () => {},
    prev: () => {},
    goto: () => {},
  }),
  useVendorSummary: () => ({
    data: {
      total: 8,
      inactive: 0,
      garagesAndTyre: 4,
      byKind: {
        GARAGE: 2,
        TYRE_SHOP: 2,
        PARTS_SHOP: 1,
        FUEL_STATION: 1,
        INSURER: 2,
        TOWING: 0,
        OTHER: 0,
      },
      purchaseYtd: '3308100.00',
      avgRating: null,
    },
  }),
  useVendor: () => ({ data: undefined }),
  useVendorStatus: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
  useCreateVendor: () => ({ mutate: create, reset: vi.fn(), isPending: false, error: null }),
  useUpdateVendor: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
}));
vi.mock('@tanstack/react-query', async (orig) => ({
  ...(await orig<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: { data: [] } }),
}));

const { vendorQuery } = await import('./useVendors');
const { VendorsPage } = await import('./VendorsPage');
const { VendorDrawer } = await import('./VendorDrawer');
const { VendorFormDrawer, validateVendor } = await import('./VendorFormDrawer');

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
const t = (k: keyof typeof th) => th[k];

describe('ผู้ขาย — หน้า', () => {
  it('แท็บ (ประเภท) ∩ ตัวกรองคอลัมน์ → query · ขัดกัน = ตารางว่าง', () => {
    expect(vendorQuery('all', { name: '', kind: '' })).toEqual({});
    expect(vendorQuery('GARAGE', { name: 'อู่', kind: '' })).toEqual({
      name: 'อู่',
      kind: 'GARAGE',
    });
    expect(vendorQuery('GARAGE', { name: '', kind: 'INSURER' })).toBeNull();
  });

  it('การ์ด 4 ใบ · แท็บประเภทพร้อมตัวนับ · คอลัมน์ตามต้นแบบ · ปุ่มเพิ่มผู้ขาย', () => {
    wrap(<VendorsPage />);
    for (const k of ['vend.kpi.total', 'vend.kpi.shop', 'vend.kpi.buy', 'vend.kpi.score'] as const)
      expect(screen.getAllByText(t(k)).length).toBeGreaterThan(0);
    expect(screen.getByText('3,308,100.00')).toBeTruthy();
    for (const l of ['ชื่อ', 'เลขผู้เสียภาษี', 'เครดิตเทอม', 'ราคาประจำ', 'ซ่อมเฉลี่ย', 'คะแนน'])
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    // แถว: ชื่อ + รหัส · เครดิต "30 วัน" / "เงินสด" · ซ่อมเฉลี่ย "3.2 วัน" · ยอดซื้อปีนี้
    expect(screen.getByText('อู่ ช.เจริญการช่าง')).toBeTruthy();
    expect(screen.getByText('VEN-0001')).toBeTruthy();
    expect(screen.getByText('30 วัน')).toBeTruthy();
    expect(screen.getByText('เงินสด')).toBeTruthy();
    expect(screen.getByText('3.2 วัน')).toBeTruthy();
    expect(screen.getByText('486,200.00')).toBeTruthy();
    for (const l of ['อู่', 'ร้านยาง', 'ร้านอะไหล่', 'ปั๊ม', 'ประกัน'])
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    expect(screen.getByText('เพิ่มผู้ขาย')).toBeTruthy();
  });
});

describe('ผู้ขาย — drawer', () => {
  it('หัว "ผู้ขาย · อู่" + ป้ายใช้งาน · ข้อมูลตามต้นแบบ · เมนูแก้ไข/ปิดใช้ เมื่อมีสิทธิ์', () => {
    const onEdit = vi.fn();
    wrap(
      <VendorDrawer
        v={v1}
        tab="sum"
        onTab={() => {}}
        canWrite
        onClose={() => {}}
        onEdit={onEdit}
        onToggle={() => {}}
        onWo={() => {}}
      />,
    );
    expect(screen.getByText('ผู้ขาย · อู่')).toBeTruthy();
    expect(screen.getByText('ใช้งาน')).toBeTruthy();
    for (const k of [
      'รหัส',
      'เลขผู้เสียภาษี',
      'ประเภท',
      'เครดิตเทอม',
      'ราคาประจำ',
      'ระยะเวลาซ่อมเฉลี่ย',
      'ยอดซื้อปีนี้',
      'คะแนน',
    ])
      expect(screen.getByText(k)).toBeTruthy();
    expect(screen.getByText('0105548012345')).toBeTruthy();
    expect(screen.getByText('486,200.00')).toBeTruthy();
    for (const l of ['สรุป', 'เอกสารแนบ', 'กิจกรรม']) expect(screen.getByText(l)).toBeTruthy();
  });
});

describe('ผู้ขาย — ฟอร์ม', () => {
  const f = { name: 'ร้านใหม่', tax: '', type: 'GARAGE' as const, credit: '30', price: '' };
  it('ตรวจ: ชื่อบังคับ/ซ้ำ (ไม่สนตัวพิมพ์) · เลขผู้เสียภาษีไม่บังคับแต่ถ้ากรอกต้อง 13 หลักถูกต้อง · ประเภท · เครดิต 0–180', () => {
    const tt = ((k: keyof typeof th) => th[k]) as never;
    expect(validateVendor(f, tt, [])).toEqual({});
    expect(validateVendor({ ...f, name: ' ' }, tt, []).name).toBe('กรุณากรอกข้อมูล');
    expect(validateVendor({ ...f, name: 'garage a' }, tt, ['Garage A']).name).toBe(
      'มีผู้ขายชื่อนี้แล้ว',
    );
    expect(validateVendor({ ...f, tax: '1234567890123' }, tt, []).taxId).toBe(
      'ต้องเป็นตัวเลข 13 หลัก',
    );
    expect(validateVendor({ ...f, type: '' }, tt, []).kinds).toBeTruthy();
    expect(validateVendor({ ...f, credit: '181' }, tt, []).creditTermDays).toBeTruthy();
  });

  it('เพิ่มผู้ขาย: ส่งชื่อ · ประเภทเดียว (ต้นแบบ) · เครดิต · ไม่มีเลขผู้เสียภาษี = null', () => {
    create.mockReset();
    wrap(<VendorFormDrawer open vendor={null} names={[]} onClose={() => {}} onSaved={() => {}} />);
    expect(screen.getByText('เพิ่มผู้ขาย / อู่ซ่อม')).toBeTruthy();
    fireEvent.change(document.querySelector('input[name="name"]')!, {
      target: { value: 'อู่ ศรีนครการช่าง' },
    });
    fireEvent.change(document.querySelector('select[name="kinds"]')!, {
      target: { value: 'GARAGE' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'เพิ่มผู้ขาย' }));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0].body).toEqual({
      name: 'อู่ ศรีนครการช่าง',
      taxId: null,
      creditTermDays: 30,
      priceNote: null,
      kinds: ['GARAGE'],
    });
  });
});
