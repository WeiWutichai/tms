import { t } from '../../i18n';
import type { QueueRow } from '../../offline/queueView';
import { queueIcon } from '../QueueScreen';
import { queueLabel, thaiDate } from './format';

const row = (kind: string): QueueRow => ({
  key: kind,
  clientEventId: kind,
  kind,
  tripId: null,
  tripStopId: null,
  occurredMs: 0,
  state: 'pending',
  attempts: 0,
  error: null,
  canDiscard: false,
});

describe('M17 ชื่อ/ไอคอนของชนิดรายการอื่นใน outbox (fallback — lane อื่นเพิ่มชนิด)', () => {
  it('issue / expense / dvirReport / dvirOverride / tripResponse มีชื่อทั่วไป · ไม่รู้จัก = "รายการบันทึก"', () => {
    expect(queueLabel(t, row('issue'), null)).toBe('แจ้งปัญหา');
    expect(queueLabel(t, row('expense'), null)).toBe('บันทึกค่าใช้จ่าย');
    expect(queueLabel(t, row('dvirReport'), null)).toBe('ผลตรวจรถ');
    expect(queueLabel(t, row('dvirOverride'), null)).toBe('ขอใช้รถที่ตรวจไม่ผ่าน');
    expect(queueLabel(t, row('tripResponse'), null)).toBe('ตอบรับงาน');
    expect(queueLabel(t, row('somethingNew'), null)).toBe('รายการบันทึก');
    expect(queueIcon(row('issue'))).toBe('triangle-alert');
    expect(queueIcon(row('somethingNew'))).toBe('cloud-upload');
    expect(queueIcon(row('dvirReport'))).toBe('clipboard-check');
    // แถว event ที่ไม่มีรายละเอียด (body เสีย) / แถวรูปที่ไม่มีจำนวน — ไม่ล้ม
    expect(queueLabel(t, row('event'), null)).toBe('รายการบันทึก');
    expect(queueIcon(row('event'))).toBe('cloud-upload');
    expect(queueLabel(t, row('files'), null)).toBe('รายการบันทึก');
  });
  it('วันที่ไทย พ.ศ.', () => {
    expect(thaiDate(t, '2026-11-28')).toBe('28 พ.ย. 2569');
  });
});
