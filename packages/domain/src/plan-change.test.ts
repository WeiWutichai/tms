import { describe, expect, it } from 'vitest';
import { daysInMonth, planChangeProration, prorateByDays } from './plan-change';

describe('เปลี่ยนแพ็กเกจกลางเดือน — แบ่งตามวัน (P1-ST3-T05 · PLT-092)', () => {
  it('จำนวนวันของเดือน (รวมปีอธิกสุรทิน)', () => {
    expect(daysInMonth('2026-11')).toBe(30);
    expect(daysInMonth('2026-12')).toBe(31);
    expect(daysInMonth('2027-02')).toBe(28);
    expect(daysInMonth('2028-02')).toBe(29);
    expect(() => daysInMonth('2026-13x')).toThrow(RangeError);
  });

  it('เกณฑ์ตรวจรับ: อัปเกรดวันที่ 16 ของเดือน 30 วัน → 15/30 ต่อแพ็กเกจ', () => {
    const p = planChangeProration({
      period: '2026-11',
      day: 16,
      fromMonthly: '4200.00',
      toMonthly: '4500.00',
    });
    expect(p.from).toMatchObject({ days: 15, daysInMonth: 30, amount: '2100.00' });
    expect(p.to).toMatchObject({ days: 15, daysInMonth: 30, amount: '2250.00' });
    expect(p.subtotal).toBe('4350.00');
    expect(p.difference).toBe('150.00');
    expect(p.vatEstimate).toBe('304.50');
    expect(p.totalEstimate).toBe('4654.50');
  });

  it('วันที่ 1 = แพ็กเกจใหม่ทั้งเดือน · วันสุดท้าย = แพ็กเกจใหม่ 1 วัน', () => {
    const d1 = planChangeProration({
      period: '2026-12',
      day: 1,
      fromMonthly: '100.00',
      toMonthly: '310.00',
    });
    expect([d1.from.days, d1.to.days]).toEqual([0, 31]);
    expect(d1.subtotal).toBe('310.00');
    const last = planChangeProration({
      period: '2026-12',
      day: 31,
      fromMonthly: '310.00',
      toMonthly: '620.00',
    });
    expect([last.from.days, last.to.days]).toEqual([30, 1]);
    expect(last.subtotal).toBe('320.00');
  });

  it('ปัด half-up ต่อแพ็กเกจ · ลดลงได้ (ผลต่างติดลบ)', () => {
    expect(prorateByDays('100.00', 1, 3 * 10)).toBe('3.33');
    expect(prorateByDays('0.05', 15, 30)).toBe('0.03');
    const p = planChangeProration({
      period: '2026-11',
      day: 11,
      fromMonthly: '4500.00',
      toMonthly: '2500.00',
    });
    expect(p.from.amount).toBe('1500.00');
    expect(p.to.amount).toBe('1666.67');
    expect(p.difference).toBe('-1333.33');
  });

  it('ตกลงราคา (null) → ไม่มียอดรวม', () => {
    const p = planChangeProration({
      period: '2026-11',
      day: 16,
      fromMonthly: '4200.00',
      toMonthly: null,
    });
    expect(p.to.amount).toBeNull();
    expect(p.subtotal).toBeNull();
    expect(p.totalEstimate).toBeNull();
  });

  it('ค่าผิดช่วง → RangeError', () => {
    expect(() =>
      planChangeProration({ period: '2026-11', day: 31, fromMonthly: '1.00', toMonthly: '1.00' }),
    ).toThrow(RangeError);
    expect(() => prorateByDays('-1.00', 1, 30)).toThrow(RangeError);
    expect(() => prorateByDays('1.00', 31, 30)).toThrow(RangeError);
  });
});
