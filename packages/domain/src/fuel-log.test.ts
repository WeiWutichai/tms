import { describe, expect, it } from 'vitest';
import {
  fuelAmount,
  fuelAnomalies,
  kmPerLiter,
  weightedKmPerLiter,
  withKmplAnomaly,
  type FuelAnomalyInput,
} from './fuel-log';

const base: FuelAnomalyInput = {
  entryType: 'FUEL',
  liters: 62,
  tankCapacityL: 200,
  odometerKm: 1000,
  odometerFloorKm: 900,
  fuelType: 'DIESEL',
  vehicleFuelType: 'DIESEL',
  kmPerLiter: 7,
  vehicleAvgKmPerLiter: 7.2,
};

describe('fuel log (P2D-ST5-T06)', () => {
  it('ยอด = ลิตร × ราคา/ลิตร ปัด half-up เป็นสตางค์ (ไม่ใช้ float)', () => {
    expect(fuelAmount('62', '31.94')).toBe('1980.28');
    expect(fuelAmount('182.40', '31.89')).toBe('5816.74');
    expect(fuelAmount('0.5', '0.01')).toBe('0.01');
  });

  it('กม./ลิตร เต็มถัง → เต็มถัง', () => {
    expect(kmPerLiter(10_000, 10_450, 62.5)).toBe(7.2);
    expect(kmPerLiter(null, 10_450, 62.5)).toBeNull();
    expect(kmPerLiter(10_000, null, 62.5)).toBeNull();
    expect(kmPerLiter(10_000, 9_000, 62.5)).toBeNull();
    expect(kmPerLiter(10_000, 10_100, 0)).toBeNull();
  });

  it('ปกติ = ไม่มีรหัส', () => {
    expect(fuelAnomalies(base)).toEqual([]);
  });

  it('ลิตรเกินถัง · เลขไมล์ถอยหลัง · ชนิดน้ำมันไม่ตรง', () => {
    expect(fuelAnomalies({ ...base, liters: 250 })).toEqual(['OVER_TANK']);
    expect(fuelAnomalies({ ...base, odometerKm: 800 })).toEqual(['ODOMETER_BACKWARDS']);
    expect(fuelAnomalies({ ...base, fuelType: 'GASOLINE' })).toEqual(['FUEL_TYPE_MISMATCH']);
    // ไม่ใช่น้ำมัน — ไม่ตรวจลิตร/ชนิด
    expect(fuelAnomalies({ ...base, entryType: 'TOLL', liters: 999, fuelType: 'X' })).toEqual([]);
  });

  it('กม./ลิตร เบี่ยงจากค่าเฉลี่ยรถเกิน 20% (ทั้งต่ำและสูง)', () => {
    expect(fuelAnomalies({ ...base, kmPerLiter: 5.5, vehicleAvgKmPerLiter: 7.2 })).toEqual([
      'KMPL_LOW',
    ]);
    expect(fuelAnomalies({ ...base, kmPerLiter: 9, vehicleAvgKmPerLiter: 7.2 })).toEqual([
      'KMPL_HIGH',
    ]);
    // ไม่มีค่าเฉลี่ย = ไม่เทียบ
    expect(fuelAnomalies({ ...base, kmPerLiter: 2, vehicleAvgKmPerLiter: null })).toEqual([]);
  });

  it('ค่าเฉลี่ยถ่วงน้ำหนัก Σระยะ÷Σลิตร · คำนวณรหัส กม./ลิตร ใหม่โดยคงรหัสอื่น', () => {
    expect(weightedKmPerLiter(1400, 200)).toBe(7);
    expect(weightedKmPerLiter(0, 10)).toBeNull();
    expect(withKmplAnomaly(['OVER_TANK', 'KMPL_LOW'], 7, 7.2)).toEqual(['OVER_TANK']);
    expect(withKmplAnomaly([], 9, 7)).toEqual(['KMPL_HIGH']);
  });
});
