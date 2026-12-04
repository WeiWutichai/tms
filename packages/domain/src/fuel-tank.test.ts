import { describe, expect, it } from 'vitest';
import {
  clToLiters,
  litersToCl,
  p4ToPrice,
  priceToP4,
  replayTank,
  replayTankAt,
  tankBalanceRange,
  tankAmountSatang,
  tankReceiveRoomCl,
  tankVarianceFlagged,
  tankVarianceThresholdCl,
  type TankReplayRow,
} from './fuel-tank';

const row = (x: Partial<TankReplayRow> & Pick<TankReplayRow, 'type'>): TankReplayRow => ({
  cl: 0n,
  p4: null,
  varianceCl: 0n,
  reconciled: false,
  voided: false,
  ...x,
});

describe('ถังน้ำมันบริษัท (spec/06 FLT-J)', () => {
  it('แปลงลิตร/ราคาเป็นจำนวนเต็ม (ไม่ใช้ float)', () => {
    expect(litersToCl('1234.5')).toBe(123450n);
    expect(litersToCl('1.234')).toBeNull();
    expect(litersToCl('-1')).toBeNull();
    expect(clToLiters(-5000n)).toBe('-50.00');
    expect(priceToP4('31.94')).toBe(319400n);
    expect(p4ToPrice(319425n)).toBe('31.9425');
    expect(priceToP4('1.23456')).toBeNull();
  });

  it('FLT-180 ต้นทุนเฉลี่ยแบบ moving average + มูลค่าจ่ายออกปัดครึ่งขึ้น', () => {
    // 8,000 × 31.42 แล้วรับ 6,000 × 31.94 → (251,360 + 191,640) / 14,000 = 31.6428571… → 31.6429
    const r = replayTank([
      row({ type: 'RECEIVE', cl: 800000n, p4: 314200n }),
      row({ type: 'RECEIVE', cl: 600000n, p4: 319400n }),
    ]);
    expect(r.bookCl).toBe(1400000n);
    expect(p4ToPrice(r.avgP4!)).toBe('31.6429');
    // จ่าย 180 ลิตร × 31.6429 = 5,695.722 → 5,695.72
    expect(tankAmountSatang(18000n, r.avgP4!)).toBe(569572n);
  });

  it('FLT-181 ยอดตามระบบ: จ่ายออกลด · ยกเลิกไม่นับ · วัดยอดนับเฉพาะที่ปรับยอดแล้ว', () => {
    const r = replayTank([
      row({ type: 'OPENING', cl: 460000n, p4: 310000n }),
      row({ type: 'DISPENSE', cl: 18000n }),
      row({ type: 'DISPENSE', cl: 22000n, voided: true }),
      row({ type: 'DIP', varianceCl: -5000n }),
      row({ type: 'DIP', varianceCl: -2000n, reconciled: true }),
    ]);
    expect(clToLiters(r.bookCl)).toBe('4400.00');
    expect(p4ToPrice(r.avgP4!)).toBe('31.0000');
  });

  it('FLT-182 เกณฑ์ตรวจรับ: book 5,000 วัด 4,950 จ่ายช่วงนี้ 3,000 เกณฑ์ 20 ลิตร/0.5% → −50 เกิน 20 = ผิดปกติ', () => {
    const th = tankVarianceThresholdCl(2000n, '0.50', 300000n); // 0.5% × 3,000 = 15 < 20
    expect(th).toBe(2000n);
    expect(tankVarianceFlagged(-5000n, th)).toBe(true);
    expect(tankVarianceFlagged(2000n, th)).toBe(false);
    // จ่ายเยอะ: 0.5% × 10,000 = 50 ลิตร
    expect(tankVarianceThresholdCl(2000n, '0.50', 1000000n)).toBe(5000n);
  });

  it('รับเข้าได้ไม่เกิน ความจุ + 2% − คงเหลือ', () => {
    expect(clToLiters(tankReceiveRoomCl(2000000n, 1500000n))).toBe('5400.00');
  });

  it('ณ เวลา + คงเหลือต่ำสุด/สูงสุดตลอดเส้นเวลา (ตรวจรายการย้อนเวลา)', () => {
    const rows = [
      row({ type: 'RECEIVE', cl: 50000n, p4: 300000n, atMs: 1 }),
      row({ type: 'DISPENSE', cl: 20000n, atMs: 2 }),
      row({ type: 'DISPENSE', cl: 40000n, atMs: 3 }),
    ];
    expect(replayTankAt(rows, 2).bookCl).toBe(30000n);
    expect(tankBalanceRange(rows)).toEqual({ minCl: -10000n, maxCl: 50000n });
    expect(tankBalanceRange(rows.map((r, i) => (i === 2 ? { ...r, voided: true } : r)))).toEqual({
      minCl: 0n,
      maxCl: 50000n,
    });
  });
});
