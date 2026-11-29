import { describe, expect, it } from 'vitest';
import { findPriceFields } from '../src/common/price-fields';

// body ดิบ (ไฟล์อัปโหลด เช่น PDF ใบแจ้งหนี้ใน Console) เคยถูกวนทีละ byte → event loop ค้าง (QA P1-ST3-T04)
describe('interceptor กับ body ดิบ', () => {
  it('findPriceFields ไม่วน Buffer / typed array แต่ยังตรวจ JSON ซ้อนชั้นตามเดิม', () => {
    const big = Buffer.alloc(10 * 1024 * 1024, 1);
    const t0 = performance.now();
    expect(findPriceFields(big, 'sell')).toEqual([]);
    expect(findPriceFields(new Uint8Array(1024), 'buy')).toEqual([]);
    expect(findPriceFields({ file: big }, 'sell')).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(50);
    // วัตถุ JSON ที่หน้าตาเหมือน Buffer ยังเป็น object ธรรมดา → ถูกตรวจตามเดิม
    expect(findPriceFields({ type: 'Buffer', data: [1, 2] }, 'sell')).toEqual([]);
  });
});
