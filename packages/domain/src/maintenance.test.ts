import { describe, expect, it } from 'vitest';
import { avgKmPerDay, computePmDue, type PmDueInput } from './maintenance';

const base: PmDueInput = {
  rule: { intervalKm: 20_000, intervalDays: 180, leadKm: 1_000, leadDays: 7 },
  lastDoneKm: 100_000,
  lastDoneOn: '2026-06-01',
  currentKm: 110_000,
  avgKmPerDay: 200,
  today: '2026-08-01',
  scheduled: false,
};

describe('computePmDue (spec/06 FLT-D)', () => {
  it('เกณฑ์ตรวจรับ: ทุก 20,000 กม. หรือ 180 วัน ทำล่าสุด 100,000 → ไมล์ 119,200 = ครบกำหนด (≤ 1,000 กม.)', () => {
    const d = computePmDue({ ...base, currentKm: 119_200 });
    expect(d.dueKm).toBe(120_000);
    expect(d.remainingKm).toBe(800);
    expect(d.status).toBe('DUE_SOON');
    expect(d.dueBy).toBe('km');
    // 800 กม. ÷ 200 กม./วัน = 4 วัน
    expect(d.dueDateEstimated).toBe('2026-08-05');
    expect(d.effectiveDate).toBe('2026-08-05');
    expect(d.remainingDays).toBe(4);
  });

  it('ตามแผน: ยังไม่เข้าช่วงเตือนทั้ง กม. และวัน', () => {
    const d = computePmDue(base);
    expect(d.status).toBe('OK');
    // 10,000 ÷ 200 = 50 วัน → 20 ก.ย. ก่อนรอบวัน (28 พ.ย.)
    expect(d.effectiveDate).toBe('2026-09-20');
    expect(d.dueDate).toBe('2026-11-28');
  });

  it('เงื่อนไขวันถึงก่อน → แสดงตามวัน · เข้าช่วงเตือน leadDays', () => {
    const d = computePmDue({ ...base, avgKmPerDay: 10, today: '2026-11-22' });
    expect(d.dueBy).toBe('days');
    expect(d.remainingDays).toBe(6);
    expect(d.status).toBe('DUE_SOON');
  });

  it('เกินกำหนด: กม. เลยแล้ว หรือวันเลยแล้ว', () => {
    expect(computePmDue({ ...base, currentKm: 121_000 }).status).toBe('OVERDUE');
    expect(computePmDue({ ...base, currentKm: 121_000 }).remainingKm).toBe(-1000);
    expect(computePmDue({ ...base, avgKmPerDay: null, today: '2026-12-01' }).status).toBe(
      'OVERDUE',
    );
  });

  it('มีใบสั่งซ่อมที่ยังไม่ปิด = วางแผนแล้ว (แม้เกินกำหนด)', () => {
    expect(computePmDue({ ...base, currentKm: 130_000, scheduled: true }).status).toBe('SCHEDULED');
  });

  it('รอบ กม. อย่างเดียว ไม่มี กม./วัน เฉลี่ย → ไม่มีวันคาด แต่ยังคำนวณสถานะจาก กม.ได้', () => {
    const d = computePmDue({
      ...base,
      rule: { ...base.rule, intervalDays: null },
      avgKmPerDay: null,
      currentKm: 119_500,
    });
    expect(d.effectiveDate).toBeNull();
    expect(d.status).toBe('DUE_SOON');
    expect(d.dueBy).toBe('km');
  });

  it('ไม่รู้เลขไมล์ → ใช้รอบวันอย่างเดียว', () => {
    const d = computePmDue({ ...base, lastDoneKm: null, currentKm: null });
    expect(d.dueKm).toBeNull();
    expect(d.dueBy).toBe('days');
    expect(d.effectiveDate).toBe('2026-11-28');
  });
});

describe('avgKmPerDay', () => {
  it('(ใหม่สุด − เก่าสุด) ÷ วัน', () => {
    expect(
      avgKmPerDay([
        { km: 1000, at: new Date('2026-11-01T00:00:00Z') },
        { km: 4000, at: new Date('2026-11-21T00:00:00Z') },
        { km: 2000, at: new Date('2026-11-06T00:00:00Z') },
      ]),
    ).toBe(150);
  });
  it('ข้อมูลไม่พอ → null', () => {
    expect(avgKmPerDay([{ km: 1, at: new Date() }])).toBeNull();
    expect(
      avgKmPerDay([
        { km: 1000, at: new Date('2026-11-01T00:00:00Z') },
        { km: 1100, at: new Date('2026-11-01T05:00:00Z') },
      ]),
    ).toBeNull();
  });
});
