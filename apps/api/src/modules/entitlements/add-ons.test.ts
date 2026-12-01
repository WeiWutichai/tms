import { describe, expect, it } from 'vitest';
import { isMeteredInMonth, meteredRowsOfMonth, type MeteredRow } from './add-ons';

/**
 * P2-ST2-T07 นิยามกลาง "แถว metered ที่มีผลในเดือน" + เลือก 1 แถวต่อบริษัท × add-on (คิดครั้งเดียวต่อเดือน — review B1)
 * ตารางกรณี: ยกเลิกก่อนต้นเดือน · ข้ามปี ธ.ค.↔ม.ค. (เวลาไทย) · เปลี่ยนราคากลางเดือน · เปิดซ้ำหลายรอบ
 */
const bkk = (s: string) => new Date(`${s}+07:00`);
let n = 0;
const row = (
  o: Partial<MeteredRow> & { startAt: Date; price?: string },
): MeteredRow & { price: string } => ({
  id: `r${String(++n).padStart(3, '0')}`,
  tenantId: 't1',
  addOnId: 'a1',
  billing: 'metered',
  period: o.startAt.toISOString().slice(0, 7),
  endAt: null,
  createdAt: o.startAt,
  price: '80.00',
  ...o,
});

describe('isMeteredInMonth (นิยามกลาง)', () => {
  it.each([
    // [กรณี, แถว, เดือน, คาด]
    ['เปิดอยู่ เริ่มเดือนนี้', { startAt: bkk('2026-11-10T09:00:00') }, '2026-11', true],
    ['เปิดอยู่ เริ่มเดือนก่อน', { startAt: bkk('2026-10-10T09:00:00') }, '2026-11', true],
    [
      'เริ่มเดือนหน้า',
      { startAt: bkk('2026-12-01T00:00:00'), period: '2026-12' },
      '2026-11',
      false,
    ],
    [
      'ยกเลิกก่อนต้นเดือน (31 ต.ค. 23:59 ไทย)',
      { startAt: bkk('2026-10-01T09:00:00'), endAt: bkk('2026-10-31T23:59:59') },
      '2026-11',
      false,
    ],
    [
      'ยกเลิกตรงต้นเดือนพอดี (1 พ.ย. 00:00 ไทย) = ไม่มีผลในเดือน',
      { startAt: bkk('2026-10-01T09:00:00'), endAt: bkk('2026-11-01T00:00:00') },
      '2026-11',
      false,
    ],
    [
      'ยกเลิกกลางเดือน = มีผล',
      { startAt: bkk('2026-10-01T09:00:00'), endAt: bkk('2026-11-15T10:00:00') },
      '2026-11',
      true,
    ],
    [
      'ข้ามปี: เริ่ม 31 ธ.ค. 23:30 ไทย → มีผล ธ.ค.',
      { startAt: bkk('2026-12-31T23:30:00'), period: '2026-12' },
      '2026-12',
      true,
    ],
    [
      'ข้ามปี: เริ่ม 31 ธ.ค. 23:30 ไทย → มีผล ม.ค. ปีถัดไปด้วย',
      { startAt: bkk('2026-12-31T23:30:00'), period: '2026-12' },
      '2027-01',
      true,
    ],
    [
      'ข้ามปี: เริ่ม 1 ม.ค. 00:00 ไทย (= 31 ธ.ค. 17:00Z) → ไม่มีผล ธ.ค.',
      { startAt: bkk('2027-01-01T00:00:00'), period: '2027-01' },
      '2026-12',
      false,
    ],
    [
      'ข้ามปี: ยกเลิก 31 ธ.ค. 23:59 ไทย → ไม่มีผล ม.ค.',
      { startAt: bkk('2026-12-01T09:00:00'), endAt: bkk('2026-12-31T23:59:59') },
      '2027-01',
      false,
    ],
    [
      'เดือนแรกที่คิดเงินเลื่อนไปเดือนถัดไป (ซื้อหลังปิดยอด)',
      { startAt: bkk('2026-11-01T01:00:00'), period: '2026-12' },
      '2026-11',
      false,
    ],
    [
      'ไม่ใช่ metered',
      { startAt: bkk('2026-11-10T09:00:00'), billing: 'monthly' },
      '2026-11',
      false,
    ],
  ] as const)('%s', (_c, o, period, want) => {
    expect(isMeteredInMonth(row(o as never), period)).toBe(want);
  });
});

describe('meteredRowsOfMonth (คิดครั้งเดียวต่อเดือนต่อบริษัท × add-on)', () => {
  it('เปิดซ้ำหลายรอบในเดือนเดียว → 1 แถว = แถวที่เริ่มล่าสุด', () => {
    const rows = [
      row({ startAt: bkk('2026-11-02T09:00:00'), endAt: bkk('2026-11-05T09:00:00') }),
      row({ startAt: bkk('2026-11-06T09:00:00'), endAt: bkk('2026-11-10T09:00:00') }),
      row({ startAt: bkk('2026-11-12T09:00:00'), endAt: bkk('2026-11-20T09:00:00') }),
      row({ startAt: bkk('2026-11-21T09:00:00') }),
    ];
    const got = meteredRowsOfMonth(rows, '2026-11');
    expect(got.map((r) => r.id)).toEqual([rows[3]!.id]);
  });

  it('เปลี่ยนราคากลางเดือน (ปิดแถวราคาเดิม เปิดแถวราคาใหม่) → ใช้ราคาแถวล่าสุดของเดือน · เดือนถัดไปก็แถวใหม่', () => {
    const old = row({
      startAt: bkk('2026-10-01T09:00:00'),
      endAt: bkk('2026-11-15T09:00:00'),
      price: '80.00',
    });
    const neu = row({ startAt: bkk('2026-11-15T09:00:00'), price: '90.00' });
    expect(meteredRowsOfMonth([neu, old], '2026-11').map((r) => r.price)).toEqual(['90.00']);
    expect(meteredRowsOfMonth([old, neu], '2026-10').map((r) => r.price)).toEqual(['80.00']);
    expect(meteredRowsOfMonth([old, neu], '2026-12').map((r) => r.price)).toEqual(['90.00']);
  });

  it('ยกเลิกก่อนต้นเดือน → ไม่มีแถวคิดเงินในเดือนนั้น', () => {
    const r = row({ startAt: bkk('2026-10-01T09:00:00'), endAt: bkk('2026-10-20T09:00:00') });
    expect(meteredRowsOfMonth([r], '2026-11')).toEqual([]);
    expect(meteredRowsOfMonth([r], '2026-10')).toEqual([r]);
  });

  it('ข้ามปี ธ.ค.↔ม.ค.: ปิด 31 ธ.ค. แล้วเปิดใหม่ 2 ม.ค. → ธ.ค. = แถวเก่า · ม.ค. = แถวใหม่', () => {
    const dec = row({ startAt: bkk('2026-12-01T09:00:00'), endAt: bkk('2026-12-31T20:00:00') });
    const jan = row({ startAt: bkk('2027-01-02T09:00:00') });
    expect(meteredRowsOfMonth([dec, jan], '2026-12')).toEqual([dec]);
    expect(meteredRowsOfMonth([dec, jan], '2027-01')).toEqual([jan]);
  });

  it('เวลาเริ่มเท่ากัน → createdAt แล้ว id (ผลแน่นอน) · แยกต่อบริษัท × add-on', () => {
    const at = bkk('2026-11-10T09:00:00');
    const a = row({ startAt: at, createdAt: at });
    const b = row({ startAt: at, createdAt: new Date(at.getTime() + 1) });
    const other = row({ startAt: at, tenantId: 't2' });
    const otherAddOn = row({ startAt: at, addOnId: 'a2' });
    const got = meteredRowsOfMonth([b, a, other, otherAddOn], '2026-11').map((r) => r.id);
    expect(got.sort()).toEqual([b.id, other.id, otherAddOn.id].sort());
  });
});
