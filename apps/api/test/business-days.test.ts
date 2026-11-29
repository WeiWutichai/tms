import { describe, expect, it } from 'vitest';
import { businessDaysBetween } from '../src/common/business-days';
import {
  parsePlatformSetting,
  PLATFORM_SETTINGS,
} from '../src/platform/platform-settings.registry';

/** P1-ST5-T06 วันทำการระหว่างสองเวลา (เวลาไทย) + ปฏิทินวันหยุดจากค่าตั้ง `ops.holidays` */
describe('businessDaysBetween (P1-ST5-T06)', () => {
  const at = (s: string) => new Date(`${s}+07:00`);
  it('นับเฉพาะเวลาในวันจันทร์–ศุกร์ ทศนิยม 1 ตำแหน่ง', () => {
    expect(businessDaysBetween(at('2026-11-30T09:00:00'), at('2026-11-30T21:00:00'))).toBe(0.5);
    expect(businessDaysBetween(at('2026-11-27T10:00:00'), at('2026-11-30T10:00:00'))).toBe(1); // ศุกร์ → จันทร์
    expect(businessDaysBetween(at('2026-11-28T10:00:00'), at('2026-11-29T22:00:00'))).toBe(0); // เสาร์–อาทิตย์
    expect(businessDaysBetween(at('2026-11-30T10:00:00'), at('2026-11-27T10:00:00'))).toBe(0); // ย้อนเวลา
  });
  it('วันหยุดในปฏิทินไม่นับ · ค่าที่ไม่ใช่วันที่ถูกข้าม', () => {
    const from = at('2026-10-22T10:00:00');
    const to = at('2026-10-27T10:00:00');
    expect(businessDaysBetween(from, to)).toBe(3);
    expect(businessDaysBetween(from, to, ['2026-10-23'])).toBe(2);
    expect(businessDaysBetween(from, to, ['2026-10-23', '2026-10-26', 'x'])).toBe(1);
    // วันหยุดตรงเสาร์ ไม่หักซ้ำ
    expect(businessDaysBetween(from, to, ['2026-10-24'])).toBe(3);
  });
});

describe('ค่าตั้ง ops.holidays (dates)', () => {
  const def = PLATFORM_SETTINGS['ops.holidays'];
  it('ว่างได้ · เรียงให้ · ซ้ำ/วันที่ไม่มีจริง/ผิดรูป = ไม่ผ่าน', () => {
    expect(parsePlatformSetting(def, [])).toEqual({ ok: true, value: [] });
    expect(parsePlatformSetting(def, ['2026-12-31', '2026-10-23'])).toEqual({
      ok: true,
      value: ['2026-10-23', '2026-12-31'],
    });
    expect(parsePlatformSetting(def, ['2026-10-23', '2026-10-23'])).toMatchObject({ ok: false });
    expect(parsePlatformSetting(def, ['2026-02-30'])).toMatchObject({ ok: false });
    expect(parsePlatformSetting(def, ['23/10/2026'])).toMatchObject({ ok: false });
    expect(parsePlatformSetting(def, '2026-10-23')).toMatchObject({ ok: false });
  });
});
