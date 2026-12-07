import { createHash } from 'node:crypto';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { zh } from '../i18n/zh';
import { PRIVACY_NOTICE_VERSION } from './prefs';

/**
 * `templateVersion` ที่ส่งเป็นหลักฐานต้องหมายถึงข้อความชุดเดียวเสมอ (server เก็บแค่เวอร์ชันของแม่แบบ)
 * แก้ข้อความประกาศ/ช่องติ๊กใน M10 → ต้องเปลี่ยน PRIVACY_NOTICE_VERSION แล้วแก้ค่าที่นี่ (อย่าแก้ hash ของเวอร์ชันเดิม)
 */
it('ข้อความประกาศตรงกับ PRIVACY_NOTICE_VERSION', () => {
  const pick = (c: object) =>
    Object.entries(c)
      .filter(([k]) => k.startsWith('policy.') || k === 'perm.pdpaAck')
      .sort();
  const hash = createHash('sha256')
    .update(JSON.stringify([pick(th), pick(en), pick(zh)]))
    .digest('hex')
    .slice(0, 16);
  expect({ version: PRIVACY_NOTICE_VERSION, hash }).toEqual({
    version: 'draft-2026-12-01',
    hash: 'c19e697f8a70c608',
  });
});
