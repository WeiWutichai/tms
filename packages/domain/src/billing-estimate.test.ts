import { describe, expect, it } from 'vitest';
import {
  estimateMonthlyBill,
  meteredAddOnCharge,
  type BillingEstimateInput,
} from './billing-estimate';

/** Starter ตาม docs/02 §2 (ราคาตั้งต้น — D-40) */
const starter: BillingEstimateInput = {
  cycle: 'monthly',
  pricePerVehicleMonthly: '350.00',
  minimumMonthly: '2500.00',
  annualDiscountPct: '15.00',
  volumeTiers: [],
  committedVehicles: null,
  ownVehicles: 0,
  subcontractVehicles: 0,
  subconWeight: '1.00',
};
const annual = (x: Partial<BillingEstimateInput>) =>
  estimateMonthlyBill({ ...starter, cycle: 'annual', ...x });
const est = (x: Partial<BillingEstimateInput>) => estimateMonthlyBill({ ...starter, ...x });

type Case = [string, Partial<BillingEstimateInput>, Record<string, unknown>];

/** ตารางกรณี (P1-ST3-T01 เกณฑ์ตรวจรับ ≥ 15 กรณี) */
const CASES: Case[] = [
  [
    'รายเดือน 12 คัน เกินขั้นต่ำ',
    { ownVehicles: 12 },
    {
      vehicleCharge: '4200.00',
      minimumApplied: false,
      subtotal: '4200.00',
      vatEstimate: '294.00',
      totalEstimate: '4494.00',
    },
  ],
  [
    'รายเดือน 5 คัน ต่ำกว่าขั้นต่ำ → ขั้นต่ำ',
    { ownVehicles: 5 },
    {
      vehicleCharge: '1750.00',
      minimumApplied: true,
      baseCharge: '2500.00',
      subtotal: '2500.00',
      vatEstimate: '175.00',
    },
  ],
  ['รายเดือน 0 คัน → ขั้นต่ำ', { ownVehicles: 0 }, { minimumApplied: true, subtotal: '2500.00' }],
  [
    'ไม่มีขั้นต่ำ 0 คัน → 0',
    { minimumMonthly: null },
    { minimumApplied: false, subtotal: '0.00', vatEstimate: '0.00' },
  ],
  [
    'รถร่วมเต็มราคา (weight 1.00)',
    { ownVehicles: 10, subcontractVehicles: 4 },
    { billableVehicles: '14.00', subtotal: '4900.00' },
  ],
  [
    'รถร่วมครึ่งราคา (weight 0.50)',
    { ownVehicles: 10, subcontractVehicles: 5, subconWeight: '0.50' },
    { billableVehicles: '12.50', subtotal: '4375.00' },
  ],
  [
    'รถร่วมไม่คิด (weight 0) → ขั้นต่ำ',
    { ownVehicles: 6, subcontractVehicles: 5, subconWeight: '0' },
    { billableVehicles: '6.00', vehicleCharge: '2100.00', subtotal: '2500.00' },
  ],
  [
    'Growth 20 คัน',
    { pricePerVehicleMonthly: '280.00', minimumMonthly: '4500.00', ownVehicles: 20 },
    { subtotal: '5600.00' },
  ],
  [
    'volume tier หนึ่งขั้น (คันที่ 11+ −10%)',
    {
      pricePerVehicleMonthly: '100.00',
      minimumMonthly: null,
      volumeTiers: [{ fromVehicle: 11, discountPct: '10.00' }],
      ownVehicles: 15,
    },
    { subtotal: '1450.00' },
  ],
  [
    'volume tier สองขั้น',
    {
      pricePerVehicleMonthly: '100.00',
      minimumMonthly: null,
      volumeTiers: [
        { fromVehicle: 21, discountPct: '20.00' },
        { fromVehicle: 11, discountPct: '10.00' },
      ],
      ownVehicles: 25,
    },
    { subtotal: '2300.00' },
  ],
  [
    'volume tier ยังไม่ถึงขั้น',
    {
      pricePerVehicleMonthly: '100.00',
      minimumMonthly: null,
      volumeTiers: [{ fromVehicle: 11, discountPct: '10.00' }],
      ownVehicles: 10,
    },
    { subtotal: '1000.00' },
  ],
  [
    'ปัดเศษครั้งเดียว half-up',
    {
      pricePerVehicleMonthly: '333.33',
      minimumMonthly: null,
      volumeTiers: [{ fromVehicle: 2, discountPct: '7.50' }],
      ownVehicles: 3,
    },
    { subtotal: '949.99', vatEstimate: '66.50', totalEstimate: '1016.49' },
  ],
  [
    'ครึ่งสตางค์ปัดขึ้น',
    {
      pricePerVehicleMonthly: '0.01',
      minimumMonthly: null,
      subcontractVehicles: 1,
      subconWeight: '0.50',
    },
    { subtotal: '0.01' },
  ],
  [
    'add-on + ส่วนลด',
    { ownVehicles: 12, addons: ['500.00'], discounts: ['200.00'] },
    { addons: '500.00', discounts: '200.00', subtotal: '4500.00', vatEstimate: '315.00' },
  ],
  [
    'ขั้นต่ำ + add-on (add-on ไม่นับเข้าขั้นต่ำ)',
    { ownVehicles: 5, addons: ['490.00', '500.00'] },
    { baseCharge: '2500.00', subtotal: '3490.00' },
  ],
  [
    'ส่วนลดเกินยอด → 0 ไม่ติดลบ',
    { minimumMonthly: null, discounts: ['100.00'] },
    { subtotal: '0.00', totalEstimate: '0.00' },
  ],
  [
    'ตกลงราคา (null) → ประมาณการไม่ได้',
    { pricePerVehicleMonthly: null, minimumMonthly: null, ownVehicles: 300 },
    { priced: false, subtotal: null, vatEstimate: null, billableVehicles: '300.00' },
  ],
];

describe('estimateMonthlyBill (P1-ST3-T01)', () => {
  it.each(CASES)('%s', (_n, input, expected) => {
    expect(est(input)).toMatchObject(expected);
  });

  it('รายปี ใช้ไม่เกิน committed → ยอดเดือน 0 · ค่ารายปีจ่ายล่วงหน้า = committed × ราคา × 12 × (1 − 15%)', () => {
    expect(annual({ committedVehicles: 20, ownVehicles: 18 })).toMatchObject({
      overageVehicles: '0.00',
      subtotal: '0.00',
      annualPrepaid: '71400.00',
      minimumApplied: false,
    });
  });

  it('รายปี เกิน committed → ส่วนเกินคิดที่ราคารายปี (PLT-091)', () => {
    expect(annual({ committedVehicles: 20, ownVehicles: 25 })).toMatchObject({
      overageVehicles: '5.00',
      vehicleCharge: '1487.50',
      subtotal: '1487.50',
      annualPrepaid: '71400.00',
    });
  });

  it('รายปี เกิน committed ด้วยรถร่วมครึ่งราคา', () => {
    expect(
      annual({
        committedVehicles: 10,
        ownVehicles: 10,
        subcontractVehicles: 3,
        subconWeight: '0.50',
      }),
    ).toMatchObject({ overageVehicles: '1.50', subtotal: '446.25' });
  });

  it('รายปีไม่มี committed → ทุกคันเป็นส่วนเกิน · ไม่ใช้ขั้นต่ำ', () => {
    expect(annual({ committedVehicles: null, ownVehicles: 3 })).toMatchObject({
      annualPrepaid: '0.00',
      subtotal: '892.50',
      minimumApplied: false,
    });
  });

  it('ค่านำเข้าผิด → RangeError', () => {
    expect(() => est({ subconWeight: '1.50' })).toThrow(RangeError);
    expect(() => est({ ownVehicles: -1 })).toThrow(RangeError);
    expect(() => est({ ownVehicles: 1.5 })).toThrow(RangeError);
    expect(() => est({ addons: ['-1.00'] })).toThrow(RangeError);
    expect(() =>
      est({ ownVehicles: 3, volumeTiers: [{ fromVehicle: 1, discountPct: '10.00' }] }),
    ).toThrow(RangeError);
  });
});

describe('meteredAddOnCharge (P2-ST2-T07 add-on Driver app)', () => {
  it.each([
    ['80.00', 0, '0.00'],
    ['80.00', 1, '80.00'],
    ['80.00', 37, '2960.00'],
    ['79.99', 3, '239.97'],
    ['80', 200, '16000.00'],
  ])('%s × %i = %s', (price, n, want) => {
    expect(meteredAddOnCharge(price, n)).toBe(want);
  });
  it('จำนวนติดลบ/ไม่ใช่จำนวนเต็ม → RangeError', () => {
    expect(() => meteredAddOnCharge('80.00', -1)).toThrow(RangeError);
    expect(() => meteredAddOnCharge('80.00', 1.5)).toThrow(RangeError);
  });
  it('รวมเป็น add-on ของประมาณการ (ยอดก่อน VAT)', () => {
    const e = estimateMonthlyBill({
      cycle: 'monthly',
      pricePerVehicleMonthly: '500.00',
      minimumMonthly: null,
      annualDiscountPct: '0',
      volumeTiers: [],
      committedVehicles: null,
      ownVehicles: 2,
      subcontractVehicles: 0,
      subconWeight: '1.00',
      addons: [meteredAddOnCharge('80.00', 5)],
    });
    expect(e.addons).toBe('400.00');
    expect(e.subtotal).toBe('1400.00');
  });
});
