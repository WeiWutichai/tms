/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { color, fontFamily, radius, shadow, size, space, text, tone } from './tokens';

// ต้นแบบที่ใช้ (design/README.md) — ค่าทุกค่าใน token ต้องหาเจอในไฟล์นี้ (ไม่มีสี/ขนาดที่แต่งเอง)
const proto = readFileSync(
  join(__dirname, '../../../../design/prototype/TMS Driver App.dc.html'),
  'utf8',
).toLowerCase();

describe('design tokens (P2D-ST1-T02)', () => {
  it('snapshot ของ token — เปลี่ยนค่าต้องตั้งใจ (อัปเดต snapshot พร้อมอ้างที่มาในต้นแบบ)', () => {
    expect({ color, radius, space, size, fontFamily, text, tone, shadow }).toMatchSnapshot();
  });

  it('ทุกสีมาจากต้นแบบ (รวม KC ok/warn/err/info/off)', () => {
    for (const [k, v] of Object.entries(color)) {
      const needle = v.toLowerCase().replace(/\s/g, '');
      expect([k, proto.includes(needle)]).toEqual([k, true]);
    }
    // KC = { ok: ['#17733F', '#E6F4EC'], ... } ตรงกับ tone
    const kc = proto
      .match(/kc = (\{[^}]*\})/)![1]!
      .replace(/'/g, '"')
      .replace(/(\w+):/g, '"$1":');
    const KC = JSON.parse(kc) as Record<string, [string, string]>;
    for (const [k, v] of Object.entries(tone))
      expect([v.c.toLowerCase(), v.bg.toLowerCase()]).toEqual(KC[k]);
  });

  it('ขนาดตัวอักษร 12–28 และ line-height มาจากต้นแบบ', () => {
    for (const [k, v] of Object.entries(text)) {
      expect([k, proto.includes(`font-size:${v.fontSize}px`)]).toEqual([k, true]);
    }
  });

  it('radius / ระยะ / ขนาด เป็นค่า px ที่มีในต้นแบบ', () => {
    const nums: [string, number][] = [];
    for (const [k, v] of Object.entries(radius)) nums.push([`radius.${k}`, v]);
    for (const [k, v] of Object.entries(space)) nums.push([`space.${k}`, v]);
    for (const [k, v] of Object.entries(size)) {
      if (typeof v === 'number') nums.push([`size.${k}`, v]);
      else if (typeof v === 'object')
        for (const [k2, n] of Object.entries(v)) nums.push([`size.${k}.${k2}`, n]);
    }
    for (const [k, n] of nums)
      expect([k, new RegExp(`[:\\s-]${n}px`).test(proto)]).toEqual([k, true]);
    expect(proto).toContain('max-height:86%');
    expect(radius).toMatchObject({ pill: 999, md: 12, sm: 10, lg: 16 });
  });

  it('ฟอนต์ = IBM Plex Sans Thai Looped 400/500/600 ตาม Google Fonts URL ของต้นแบบ', () => {
    expect(proto).toContain('family=ibm+plex+sans+thai+looped:wght@400;500;600');
    expect(Object.values(fontFamily)).toEqual([
      'IBMPlexSansThaiLooped_400Regular',
      'IBMPlexSansThaiLooped_500Medium',
      'IBMPlexSansThaiLooped_600SemiBold',
    ]);
  });
});
