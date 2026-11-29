import { describe, expect, it } from 'vitest';
import { planEntitlementsReduced, planPriceIncreases, type PlanChargeInput } from './platform-plan';

/** P1-ST4-T03 (PLT-109): ย้ายลูกค้าที่ทำให้ราคาเพิ่มต้องแจ้งล่วงหน้า — ตัวตัดสิน "ขึ้นราคา" */
const growth: PlanChargeInput = {
  pricePerVehicleMonthly: '280.00',
  minimumMonthly: '4500.00',
  annualDiscountPct: '15.00',
  volumeTiers: [],
};

describe('planPriceIncreases (P1-ST4-T03)', () => {
  it('เท่าเดิม / ลดราคาต่อรถ = ไม่ขึ้น · ขึ้นราคาต่อรถ = ขึ้น', () => {
    expect(planPriceIncreases(growth, growth)).toBe(false);
    expect(planPriceIncreases(growth, { ...growth, pricePerVehicleMonthly: '250.00' })).toBe(false);
    expect(planPriceIncreases(growth, { ...growth, pricePerVehicleMonthly: '280.01' })).toBe(true);
  });

  it('ขึ้นขั้นต่ำอย่างเดียว = ขึ้น (รถน้อยจ่ายขั้นต่ำ) · ลดขั้นต่ำ = ไม่ขึ้น', () => {
    expect(planPriceIncreases(growth, { ...growth, minimumMonthly: '5000.00' })).toBe(true);
    expect(planPriceIncreases(growth, { ...growth, minimumMonthly: '4000.00' })).toBe(false);
    expect(planPriceIncreases(growth, { ...growth, minimumMonthly: null })).toBe(false);
    expect(planPriceIncreases({ ...growth, minimumMonthly: null }, growth)).toBe(true);
  });

  it('ส่วนลดรายปีลด = ขึ้นเฉพาะลูกค้ารายปี', () => {
    const to = { ...growth, annualDiscountPct: '10.00' };
    expect(planPriceIncreases(growth, to)).toBe(true);
    expect(planPriceIncreases(growth, to, ['annual'])).toBe(true);
    expect(planPriceIncreases(growth, to, ['monthly'])).toBe(false);
  });

  it('ตัด/ลดส่วนลดตามจำนวนรถ = ขึ้น (เฉพาะรถเกินขอบ tier) · เพิ่ม tier = ไม่ขึ้น', () => {
    const tiered = { ...growth, volumeTiers: [{ fromVehicle: 51, discountPct: '10.00' }] };
    expect(planPriceIncreases(tiered, growth)).toBe(true);
    expect(planPriceIncreases(growth, tiered)).toBe(false);
    expect(
      planPriceIncreases(tiered, {
        ...growth,
        volumeTiers: [{ fromVehicle: 51, discountPct: '5.00' }],
      }),
    ).toBe(true);
    // เลื่อนขอบ tier ออกไป 1 คัน = คันที่ 51 แพงขึ้น
    expect(
      planPriceIncreases(tiered, {
        ...growth,
        volumeTiers: [{ fromVehicle: 52, discountPct: '10.00' }],
      }),
    ).toBe(true);
  });

  it('ลดราคาต่อรถแต่ขึ้นขั้นต่ำ = ขึ้น (รถน้อยจ่ายแพงขึ้น)', () => {
    expect(
      planPriceIncreases(growth, {
        ...growth,
        pricePerVehicleMonthly: '200.00',
        minimumMonthly: '6000.00',
      }),
    ).toBe(true);
  });

  it('ตกลงราคา: ฝั่งเดียว = ขึ้น (เทียบไม่ได้) · ทั้งสองฝั่ง = ไม่ขึ้น', () => {
    const ent = { ...growth, pricePerVehicleMonthly: null, minimumMonthly: null };
    expect(planPriceIncreases(growth, ent)).toBe(true);
    expect(planPriceIncreases(ent, growth)).toBe(true);
    expect(planPriceIncreases(ent, ent)).toBe(false);
  });
});

describe('planEntitlementsReduced (P1-ST4-T03 review)', () => {
  const c = (
    featureKey: string,
    mode: 'included' | 'addon' | 'not_available',
    limit: number | null = null,
  ) => ({
    featureKey,
    mode,
    limit,
  });
  it('ลดโหมด / ลด limit / ไม่จำกัด → มีตัวเลข = ลดสิทธิ์ · เพิ่ม = ไม่ลด', () => {
    expect(planEntitlementsReduced([c('a', 'included')], [c('a', 'addon')])).toEqual(['a']);
    expect(planEntitlementsReduced([c('a', 'addon')], [c('a', 'not_available')])).toEqual(['a']);
    expect(planEntitlementsReduced([c('a', 'included')], [])).toEqual(['a']);
    expect(planEntitlementsReduced([c('w', 'included', 20)], [c('w', 'included', 10)])).toEqual([
      'w',
    ]);
    expect(planEntitlementsReduced([c('w', 'included', null)], [c('w', 'included', 99)])).toEqual([
      'w',
    ]);
    expect(planEntitlementsReduced([c('w', 'included', 20)], [c('w', 'included', 30)])).toEqual([]);
    expect(planEntitlementsReduced([c('w', 'included', 20)], [c('w', 'included', null)])).toEqual(
      [],
    );
    expect(planEntitlementsReduced([c('a', 'addon')], [c('a', 'included')])).toEqual([]);
    expect(planEntitlementsReduced([c('a', 'not_available')], [])).toEqual([]);
  });
});
