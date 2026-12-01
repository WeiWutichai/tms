/**
 * หมวดของ `vehicle_cost` (docs/01 §3.8 category) ที่ระบบใช้อยู่ — ต้องตรงกับ CHECK `vehicle_cost_category` ในฐาน
 * (test อ่าน pg_get_constraintdef เทียบ — P2D-ST5-T06) · REPAIR/PM/PARTS/INSURANCE/DRIVER_WAGE ของ docs ยังไม่ใช้ทั้งหมด
 */
export const VEHICLE_COST_CATEGORIES = [
  'DOCUMENT',
  'DEPRECIATION',
  'FUEL',
  'REPAIR',
  'INCIDENT',
  'OTHER',
  'TOLL',
  'FINE',
  'PARKING',
] as const;
export type VehicleCostCategory = (typeof VEHICLE_COST_CATEGORIES)[number];
