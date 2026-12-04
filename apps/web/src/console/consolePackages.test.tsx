import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../api';
import { I18nProvider } from '../i18n';

/**
 * P1-ST4-T03 Console แพ็กเกจ (ต้นแบบ TMS Platform Console pg === 'pkg') — feature matrix, เซลล์พื้นฐานล็อก,
 * "บันทึกเป็นเวอร์ชันใหม่" (ร่าง → เผยแพร่ → ย้ายลูกค้าเดิม), "Preview หน้าราคา" (ร่าง + token), แท็บเวอร์ชันราคา
 */
type Call = { method: string; path: string; opts?: { params?: unknown; body?: unknown } };
const calls: Call[] = [];
let role = 'SUPER_ADMIN';
const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) });

const ents = (o: Record<string, [string, number | null]> = {}) =>
  Object.entries({
    so: ['included', null],
    report: ['not_available', null],
    webhook: ['included', 20],
    users: ['included', null],
    ...o,
  }).map(([featureKey, [mode, limit]]) => ({ featureKey, mode, limit }));
const ver = (id: string, code: string, version: number, o: Record<string, unknown> = {}) => ({
  id,
  planCode: code,
  version,
  rowVersion: 1,
  status: 'published',
  pricePerVehicleMonthly: '280.00',
  minimumMonthly: '4500.00',
  annualDiscountPct: '15.00',
  volumeTiers: [],
  vehicleMin: 16,
  vehicleMax: 60,
  trialDays: 30,
  currency: 'THB',
  vatMode: 'exclusive',
  provisional: true,
  effectiveFrom: '2026-11-26T17:00:00.000Z',
  publishedAt: '2026-11-26T17:00:00.000Z',
  planMeta: null,
  subscribers: 0,
  entitlements: ents(),
  ...o,
});
const STD2 = ver('plv_s2', 'std', 2, { subscribers: 4 });
const STD1 = ver('plv_s1', 'std', 1, {
  subscribers: 2,
  pricePerVehicleMonthly: '250.00',
  effectiveFrom: '2026-10-01T00:00:00.000Z',
});
const ENT1 = ver('plv_e1', 'ent', 1, {
  pricePerVehicleMonthly: null,
  minimumMonthly: null,
  annualDiscountPct: '0.00',
  vehicleMin: 201,
  vehicleMax: null,
  subscribers: 1,
  entitlements: ents({ webhook: ['included', null], report: ['included', null] }),
});
const plan = (code: string, nameTh: string, versions: ReturnType<typeof ver>[]) => ({
  code,
  nameTh,
  nameEn: nameTh,
  status: 'active',
  sortOrder: 1,
  showOnWeb: true,
  isContactSales: code === 'ent',
  badge: code === 'std' ? 'นิยม' : null,
  current: versions[0],
  draft: null,
  versions,
});
const PLANS = [plan('std', 'Growth', [STD2, STD1]), plan('ent', 'Enterprise', [ENT1])];
const FEATURES = [
  ['so', 'ปฏิบัติการ', 'ใบสั่งขนส่ง (SO) / ใบส่งของ (DO)', 'boolean', true],
  ['report', 'รายงานและลูกค้า', 'รายงาน', 'boolean', false],
  ['webhook', 'เชื่อมต่อ', 'Webhook (endpoint)', 'limit', false],
  ['users', 'โควตา', 'ผู้ใช้', 'limit', true],
  ['portal', 'รายงานและลูกค้า', 'Customer portal', 'boolean', false, true],
].map(([key, category, nameTh, type, isBasic, comingSoon = false], i) => ({
  key,
  category,
  nameTh,
  nameEn: null,
  type,
  unit: null,
  isBasic,
  comingSoon,
  sortOrder: i,
}));
let migrations: unknown[] = [];
let blocked = false;
let plansFail = false;
const fail = () =>
  Promise.resolve({
    error: { code: 'internal_error', status: 500, title: '', type: '' },
    response: new Response(null, { status: 500 }),
  });
/** pre-check (server ตัดสิน) — ราคาต่อรถสูงกว่า 280 หรือประเมินเวอร์ชันในฐาน = ต้องแจ้งล่วงหน้า */
const check = (body: { pricePerVehicleMonthly?: string | null; versionId?: string }) => {
  const notice = !!body.versionId || Number(body.pricePerVehicleMonthly ?? 0) > 280;
  return ok({
    noticeDays: 30,
    earliestEffectiveFrom: '2026-12-28T00:00:00.000Z',
    noticeRequired: notice,
    blocked,
    sources: [
      {
        versionId: 'plv_s2',
        version: 2,
        tenants: 4,
        priceIncrease: notice,
        entitlementsReduced: [],
        noticeRequired: notice,
        pendingMigrationId: blocked ? 'pmg_x' : null,
      },
    ],
  });
};

vi.mock('./session', async (orig) => {
  const real = await orig<typeof import('./session')>();
  const handle = (method: string) => (path: string, opts?: Call['opts']) => {
    calls.push({ method, path, opts });
    if (path === '/v1/platform/tenants') return ok([]);
    if (path === '/v1/platform/plans') return plansFail ? fail() : ok(PLANS);
    if (path === '/v1/platform/plans/{code}/migration-check')
      return check((opts?.body ?? {}) as Parameters<typeof check>[0]);
    if (path === '/v1/platform/features') return ok(FEATURES);
    if (path === '/v1/platform/plan-migrations') return ok(migrations);
    if (path === '/v1/platform/settings')
      return ok([{ key: 'planMigration.noticeDays', value: 30 }]);
    if (path === '/v1/platform/plans/{code}/versions')
      return ok(ver('plv_new', 'std', 3, { status: 'draft', rowVersion: 1 }));
    if (path === '/v1/platform/plan-versions/{id}/publish')
      return ok({
        ...ver('plv_new', 'std', 3),
        migrations: (opts?.body as { migrateExisting?: unknown })?.migrateExisting
          ? [{ id: 'pmg_1' }]
          : [],
      });
    if (path === '/v1/platform/plan-versions/{id}/migrations') return ok([{ id: 'pmg_1' }]);
    if (path === '/v1/platform/pricing-preview')
      return ok({ token: 'tok', expiresIn: 1800, path: '/pricing?preview=tok' });
    return ok({});
  };
  return {
    ...real,
    consoleApi: {
      GET: handle('GET'),
      POST: handle('POST'),
      PATCH: handle('PATCH'),
      PUT: handle('PUT'),
    },
    useStaff: () => ({ data: { id: 'stf_1', role, name: 'ทีม', email: 's@i.th' } }),
  };
});

const { PackagesPage } = await import('./Packages');

function mount() {
  queryClient.clear();
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider lang="th">
        <MemoryRouter>
          <PackagesPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const find = (m: string, p: string) => calls.filter((c) => c.method === m && c.path === p);

describe('Console: แพ็กเกจ — feature matrix (P1-ST4-T03)', () => {
  beforeEach(() => {
    cleanup();
    calls.length = 0;
    role = 'SUPER_ADMIN';
    migrations = [];
    blocked = false;
    plansFail = false;
  });

  it('หัวตาราง: ชื่อ เวอร์ชัน ราคา/รถ (ว่าง = ติดต่อฝ่ายขาย) แสดงบนหน้าราคา · เซลล์พื้นฐานล็อก · สลับ มี/ซื้อเพิ่ม/ไม่มี', async () => {
    mount();
    const head = await screen.findByTestId('pkg-head-std');
    expect(head.textContent).toContain('Growth');
    expect(head.textContent).toContain('v2 · ');
    expect(
      (within(head).getByLabelText('Growth ราคา / รถ / เดือน (บาท)') as HTMLInputElement).value,
    ).toBe('280');
    const ent = screen.getByTestId('pkg-head-ent');
    expect(
      (within(ent).getByLabelText('Enterprise ราคา / รถ / เดือน (บาท)') as HTMLInputElement)
        .placeholder,
    ).toBe('ติดต่อฝ่ายขาย');
    // ฟีเจอร์พื้นฐานล็อก ✓ (PLT-061)
    const so = within(screen.getByTestId('pkg-row-so')).getAllByRole('button');
    expect(so.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    // ไม่มี → มี → ซื้อเพิ่ม (cycle ต้นแบบ) · เปลี่ยนแล้ว = ไฮไลต์ + "มีการแก้ไขที่ยังไม่บันทึก"
    const rep = within(screen.getByTestId('pkg-row-report'));
    const btn = rep.getByRole('button', { name: 'Growth · รายงาน · ไม่มี' });
    fireEvent.click(btn);
    expect(rep.getByRole('button', { name: 'Growth · รายงาน · มี' })).toBeTruthy();
    expect(screen.getByTestId('pkg-dirty').textContent).toContain('มีการแก้ไขที่ยังไม่บันทึก');
    expect(
      rep.getByRole('button', { name: 'Growth · รายงาน · มี' }).parentElement!.dataset.changed,
    ).toBe('true');
    // limit: มี = ช่องตัวเลข (ว่าง = ไม่จำกัด)
    const wh = within(screen.getByTestId('pkg-row-webhook'));
    expect((wh.getByLabelText('Growth · Webhook (endpoint)') as HTMLInputElement).value).toBe('20');
    expect(
      (wh.getByLabelText('Enterprise · Webhook (endpoint)') as HTMLInputElement).placeholder,
    ).toBe('ไม่จำกัด');
    // ยกเลิกการแก้ไข → กลับค่าเดิม
    fireEvent.click(screen.getByRole('button', { name: /ยกเลิกการแก้ไข/ }));
    await waitFor(() => expect(screen.queryByTestId('pkg-dirty')).toBeNull());
  });

  it('PLAN §11 ข้อ 2: ฟีเจอร์ที่ยังไม่มีโมดูลจริง → ป้าย "เร็ว ๆ นี้" ที่ชื่อแถว (แก้สิทธิ์ได้ตามเดิม)', async () => {
    mount();
    const row = await screen.findByTestId('pkg-row-portal');
    const soon = within(row).getByTestId('pkg-soon-portal');
    expect(soon).toHaveTextContent('เร็ว ๆ นี้');
    expect(soon.getAttribute('title')).toContain('สิทธิ์ในแพ็กเกจไม่เปลี่ยน');
    expect(screen.queryByTestId('pkg-soon-report')).toBeNull();
    expect(
      within(row).getByRole('button', { name: 'Growth · Customer portal · ไม่มี' }),
    ).toBeEnabled();
  });

  it('บทบาทอื่น (การเงิน) ดูอย่างเดียว: ช่องปิด + ป้าย · กดบันทึก = เฉพาะ owner', async () => {
    role = 'BILLING';
    mount();
    await screen.findByTestId('pkg-head-std');
    expect(screen.getByText(/ดูได้อย่างเดียว/)).toBeTruthy();
    expect(
      (screen.getByLabelText('Growth ราคา / รถ / เดือน (บาท)') as HTMLInputElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /บันทึกเป็นเวอร์ชันใหม่/ }));
    expect(await screen.findByText('เฉพาะ owner แก้แพ็กเกจได้')).toBeTruthy();
  });

  it('เกณฑ์ตรวจรับ: แก้ limit 20 → 30 → บันทึกเป็นเวอร์ชันใหม่ (ร่าง + เผยแพร่) · ลูกค้าเดิมคงราคา = ไม่ย้าย', async () => {
    mount();
    const wh = within(await screen.findByTestId('pkg-row-webhook'));
    fireEvent.change(wh.getByLabelText('Growth · Webhook (endpoint)'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /บันทึกเป็นเวอร์ชันใหม่/ }));
    const dlg = await screen.findByRole('dialog', { name: 'บันทึกเป็นเวอร์ชันใหม่' });
    expect(within(dlg).getByTestId('pkg-diff').textContent).toBe(
      'Growth → v3: feature matrix 1 เซลล์',
    );
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'เพิ่ม webhook เป็น 30 ตามมติ PO' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึกเวอร์ชัน v3' }));
    await waitFor(() =>
      expect(find('POST', '/v1/platform/plan-versions/{id}/publish')).toHaveLength(1),
    );
    const created = find('POST', '/v1/platform/plans/{code}/versions');
    expect(created).toHaveLength(1);
    expect(created[0]!.opts).toMatchObject({
      params: { path: { code: 'std' } },
      body: {
        pricePerVehicleMonthly: '280.00',
        reason: 'เพิ่ม webhook เป็น 30 ตามมติ PO',
        planMeta: { nameTh: 'Growth', badge: 'นิยม', showOnWeb: true },
      },
    });
    const body = created[0]!.opts!.body as {
      entitlements: { featureKey: string; limit: number }[];
    };
    expect(body.entitlements.find((e) => e.featureKey === 'webhook')).toEqual({
      featureKey: 'webhook',
      mode: 'included',
      limit: 30,
    });
    expect(find('POST', '/v1/platform/plan-versions/{id}/publish')[0]!.opts).toMatchObject({
      params: { path: { id: 'plv_new' }, header: { 'If-Match': '"1"' } },
      body: { reason: 'เพิ่ม webhook เป็น 30 ตามมติ PO' },
    });
    expect(find('POST', '/v1/platform/plan-versions/{id}/migrations')).toHaveLength(0);
    expect(await screen.findByText(/บันทึกแพ็กเกจเวอร์ชันใหม่แล้ว/)).toBeTruthy();
  });

  it('ขึ้นราคา + ย้ายลูกค้าเดิม: ไม่มีตัวเลือก "ทันที" · วันมีผล ≥ 30 วัน (planMigration.noticeDays) · ข้อความแจ้งลูกค้า', async () => {
    mount();
    const price = await screen.findByLabelText('Growth ราคา / รถ / เดือน (บาท)');
    fireEvent.change(price, { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /บันทึกเป็นเวอร์ชันใหม่/ }));
    const dlg = await screen.findByRole('dialog', { name: 'บันทึกเป็นเวอร์ชันใหม่' });
    expect(dlg.textContent).toContain('ขึ้นราคาหรือลดสิทธิ์: Growth');
    expect(within(dlg).getByTestId('pkg-diff').textContent).toContain('ราคา ฿280 → ฿300');
    fireEvent.change(within(dlg).getByLabelText('ลูกค้าเดิม'), { target: { value: 'move' } });
    const nd = within(dlg).getByLabelText('แจ้งล่วงหน้าก่อนย้าย (วัน)') as HTMLSelectElement;
    expect([...nd.options].map((o) => o.textContent)).toEqual(['30 วัน', '60 วัน', '90 วัน']);
    fireEvent.change(nd, { target: { value: '30' } });
    fireEvent.change(within(dlg).getByLabelText('ข้อความแจ้งลูกค้า (ไม่บังคับ)'), {
      target: { value: 'ปรับตามต้นทุน' },
    });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ปรับราคา Growth ตามมติ PO' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'บันทึกเวอร์ชัน v3' }));
    await waitFor(() =>
      expect(find('POST', '/v1/platform/plan-versions/{id}/publish')).toHaveLength(1),
    );
    // เผยแพร่ + ย้ายในคำขอเดียว (ธุรกรรมเดียวที่ server) — ไม่เรียก endpoint ตั้งย้ายแยก
    expect(find('POST', '/v1/platform/plan-versions/{id}/migrations')).toHaveLength(0);
    const m = find('POST', '/v1/platform/plan-versions/{id}/publish')[0]!.opts as {
      params: unknown;
      body: { migrateExisting: { effectiveFrom: string; message: string }; reason: string };
    };
    expect(m.params).toMatchObject({ path: { id: 'plv_new' } });
    expect(m.body.migrateExisting.message).toBe('ปรับตามต้นทุน');
    expect(
      new Date(m.body.migrateExisting.effectiveFrom).getTime() - Date.now(),
    ).toBeGreaterThanOrEqual(30 * 864e5);
    // pre-check ก่อนเปิด dialog + ตรวจซ้ำก่อนเผยแพร่
    expect(find('POST', '/v1/platform/plans/{code}/migration-check').length).toBe(2);
    expect(await screen.findByText(/แจ้งลูกค้าเดิมล่วงหน้า 30 วัน/)).toBeTruthy();
  });

  it('Preview หน้าราคา: เก็บร่างที่แก้ (ไม่ทับเวอร์ชันที่เผยแพร่) → token → เปิดแท็บใหม่ /pricing?preview=', async () => {
    const win = { location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(win as unknown as Window);
    mount();
    fireEvent.change(await screen.findByLabelText('Growth · Webhook (endpoint)'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Preview หน้าราคา/ }));
    await waitFor(() => expect(win.location.href).toBe('/pricing?preview=tok'));
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    // ร่างของ Growth เท่านั้น (Enterprise ไม่เปลี่ยน) · ไม่เผยแพร่
    expect(find('POST', '/v1/platform/plans/{code}/versions').map((c) => c.opts?.params)).toEqual([
      { path: { code: 'std' } },
    ]);
    expect(find('POST', '/v1/platform/plan-versions/{id}/publish')).toHaveLength(0);
    expect(find('POST', '/v1/platform/pricing-preview')).toHaveLength(1);
    open.mockRestore();
  });

  it('แท็บเวอร์ชันราคา: สถานะ + คลิกเวอร์ชันเดิมที่มีลูกค้า = ย้ายลูกค้าเดิม (ลดราคา → ทันทีได้)', async () => {
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'เวอร์ชันราคา' }));
    const t = await screen.findByTestId('pkg-versions');
    expect(within(t).getByTestId('pkg-ver-std-2').textContent).toContain(
      'เวอร์ชันปัจจุบัน · ลูกค้าใหม่',
    );
    expect(within(t).getByTestId('pkg-ver-std-2').textContent).toContain('฿280');
    expect(within(t).getByTestId('pkg-ver-std-2').textContent).toContain('4 บริษัท');
    expect(within(t).getByTestId('pkg-ver-std-1').textContent).toContain('ลูกค้าเดิมคงราคานี้');
    expect(within(t).getByTestId('pkg-ver-ent-1').textContent).toContain('ตกลง');
    fireEvent.click(within(t).getByTestId('pkg-ver-std-1'));
    const dlg = await screen.findByRole('dialog', { name: 'ย้ายลูกค้าเดิม · Growth v1 → v2' });
    // v1 ฿250 → v2 ฿280 = ขึ้นราคา → ไม่มี "ทันที"
    const nd = within(dlg).getByLabelText('แจ้งล่วงหน้าก่อนย้าย (วัน)') as HTMLSelectElement;
    expect([...nd.options].map((o) => o.value)).toEqual(['30', '60', '90']);
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ย้ายลูกค้า v1 มาราคาปัจจุบัน' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'ตั้งวันย้ายลูกค้า' }));
    await waitFor(() =>
      expect(find('POST', '/v1/platform/plan-versions/{id}/migrations')[0]?.opts).toMatchObject({
        params: { path: { id: 'plv_s2' } },
        body: { fromVersionIds: ['plv_s1'], reason: 'ย้ายลูกค้า v1 มาราคาปัจจุบัน' },
      }),
    );
  });

  it('ลดราคา (server: ไม่ต้องแจ้ง) → มีตัวเลือก "ทันที" · มีการย้ายรออยู่ → ย้ายไม่ได้ (ไม่เผยแพร่)', async () => {
    mount();
    fireEvent.change(await screen.findByLabelText('Growth ราคา / รถ / เดือน (บาท)'), {
      target: { value: '250' },
    });
    fireEvent.click(screen.getByRole('button', { name: /บันทึกเป็นเวอร์ชันใหม่/ }));
    let dlg = await screen.findByRole('dialog', { name: 'บันทึกเป็นเวอร์ชันใหม่' });
    fireEvent.change(within(dlg).getByLabelText('ลูกค้าเดิม'), { target: { value: 'move' } });
    const nd = within(dlg).getByLabelText('แจ้งล่วงหน้าก่อนย้าย (วัน)') as HTMLSelectElement;
    expect([...nd.options].map((o) => o.value)).toEqual(['0', '30', '60', '90']);
    fireEvent.click(within(dlg).getByRole('button', { name: 'ยกเลิก' }));

    cleanup();
    blocked = true;
    calls.length = 0;
    mount();
    fireEvent.change(await screen.findByLabelText('Growth ราคา / รถ / เดือน (บาท)'), {
      target: { value: '250' },
    });
    fireEvent.click(screen.getByRole('button', { name: /บันทึกเป็นเวอร์ชันใหม่/ }));
    dlg = await screen.findByRole('dialog', { name: 'บันทึกเป็นเวอร์ชันใหม่' });
    fireEvent.change(within(dlg).getByLabelText('ลูกค้าเดิม'), { target: { value: 'move' } });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ลดราคา Growth ตามมติ PO' },
    });
    expect(within(dlg).getByText(/มีการย้ายลูกค้าของ Growth ที่รอมีผลอยู่/)).toBeTruthy();
    expect(
      (within(dlg).getByRole('button', { name: 'บันทึกเวอร์ชัน v3' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(find('POST', '/v1/platform/plan-versions/{id}/publish')).toHaveLength(0);
  });

  it('โหลดไม่สำเร็จ → ข้อความแทนตาราง ไม่มี skeleton ค้าง', async () => {
    plansFail = true;
    mount();
    // retry 1 ครั้งของ queryClient (~1 วิ)
    expect(
      await screen.findByText('โหลดข้อมูลไม่สำเร็จ ลองใหม่อีกครั้ง', undefined, { timeout: 4000 }),
    ).toBeTruthy();
    expect(document.querySelector('.pkg-mx .con-skel')).toBeNull();
    expect(screen.queryByTestId('pkg-row-so')).toBeNull();
  });

  it('แถวที่รอย้าย → ยกเลิกการย้ายพร้อมเหตุผล', async () => {
    migrations = [
      {
        id: 'pmg_9',
        planCode: 'std',
        fromVersionId: 'plv_s1',
        fromVersion: 1,
        toVersionId: 'plv_s2',
        toVersion: 2,
        effectiveFrom: '2027-01-01T17:00:00.000Z',
        status: 'scheduled',
      },
    ];
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'เวอร์ชันราคา' }));
    const row = await screen.findByTestId('pkg-ver-std-1');
    await waitFor(() => expect(row.textContent).toContain('ย้ายลูกค้า'));
    fireEvent.click(row);
    const dlg = await screen.findByRole('dialog', { name: 'ยกเลิกการย้ายลูกค้า · Growth v1 → v2' });
    fireEvent.change(within(dlg).getByLabelText('เหตุผล'), {
      target: { value: 'ลูกค้าขอเลื่อนการปรับราคา' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'ยกเลิกการย้าย' }));
    await waitFor(() =>
      expect(find('POST', '/v1/platform/plan-migrations/{id}/cancel')[0]?.opts).toMatchObject({
        params: { path: { id: 'pmg_9' } },
        body: { reason: 'ลูกค้าขอเลื่อนการปรับราคา' },
      }),
    );
  });
});
