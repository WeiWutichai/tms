import { phoneComplete, sanitizePhone } from './LoginScreen';

describe('M1 กรอกเบอร์', () => {
  it('รับเฉพาะตัวเลขกับช่องว่าง ไม่เกิน 12 ตัว', () => {
    expect(sanitizePhone('081-234 5678')).toBe('081234 5678');
    expect(sanitizePhone('81 234 5678 999')).toBe('81 234 5678 ');
  });
  it('ครบ 9 หลัก (ไม่นับช่องว่าง) จึงขอรหัสได้', () => {
    expect(phoneComplete('81 234 567')).toBe(false);
    expect(phoneComplete('81 234 5678')).toBe(true);
    expect(phoneComplete('081 234 567')).toBe(false); // 0 นำหน้าไม่นับ
    expect(phoneComplete('081 234 5678')).toBe(true);
    expect(phoneComplete('66 81 234 5678')).toBe(false); // 66 นำหน้า / ยาวเกิน
    expect(phoneComplete('81 234 56789')).toBe(false);
  });
});
