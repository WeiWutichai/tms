import { describe, expect, it } from 'vitest';
import {
  DVIR_DEFAULT_TEMPLATE,
  dvirActions,
  dvirDefectsOpen,
  dvirResult,
  dvirTemplateErrors,
  dvirTemplateVersion,
  resolveDvirTemplate,
} from './dvir';

const VT = `vty_${'a'.repeat(32)}`;

describe('DVIR (P2D-ST7-T01 docs/01 §3.9)', () => {
  it('ชุดเริ่มต้น 10 ข้อ รหัสตาม docs · ข้อวิกฤต = ยาง ไฟ เบรก', () => {
    expect(DVIR_DEFAULT_TEMPLATE.map((x) => x.code)).toEqual([
      'TIRES',
      'LIGHTS',
      'BRAKES',
      'FLUIDS',
      'MIRRORS_WIPERS',
      'HORN',
      'SEATBELT',
      'DOCUMENTS',
      'EMERGENCY_KIT',
      'BODY_CARGO',
    ]);
    expect(DVIR_DEFAULT_TEMPLATE.filter((x) => x.critical).map((x) => x.code)).toEqual([
      'TIRES',
      'LIGHTS',
      'BRAKES',
    ]);
  });

  it('ผล: วิกฤต FAIL → FAIL · FAIL ไม่วิกฤต → PASS_WITH_DEFECTS · NA ไม่นับ', () => {
    expect(
      dvirResult([
        { status: 'PASS', isCritical: true },
        { status: 'NA', isCritical: false },
      ]),
    ).toEqual({
      result: 'PASS',
      defectCount: 0,
      criticalDefectCount: 0,
    });
    expect(dvirResult([{ status: 'FAIL', isCritical: false }]).result).toBe('PASS_WITH_DEFECTS');
    expect(
      dvirResult([
        { status: 'FAIL', isCritical: true },
        { status: 'FAIL', isCritical: false },
      ]),
    ).toEqual({ result: 'FAIL', defectCount: 2, criticalDefectCount: 1 });
  });

  it('checklist: ประเภทรถ → default ของ tenant → ระบบ · ค่าผิดรูป = ระบบ', () => {
    const own = [{ code: 'TIRES', label: 'ยาง', critical: true }];
    const vt = [{ code: 'REEFER', label: 'เครื่องทำความเย็น', critical: true }];
    expect(resolveDvirTemplate({ default: own, [VT]: vt }, VT)).toEqual({
      items: vt,
      source: 'VEHICLE_TYPE',
    });
    expect(resolveDvirTemplate({ default: own }, VT)).toEqual({ items: own, source: 'TENANT' });
    expect(resolveDvirTemplate({}, VT).source).toBe('SYSTEM');
    expect(resolveDvirTemplate({ bad: 1 }, null).source).toBe('SYSTEM');
  });

  it('ตรวจค่าตั้ง: key/รหัสซ้ำ/ข้อความว่าง/critical', () => {
    expect(dvirTemplateErrors({ default: DVIR_DEFAULT_TEMPLATE })).toEqual([]);
    expect(dvirTemplateErrors([]).length).toBe(1);
    expect(dvirTemplateErrors({ x: [] })[0]!.code).toBe('invalid_key');
    expect(dvirTemplateErrors({ default: [] })[0]!.code).toBe('invalid');
    const e = dvirTemplateErrors({
      default: [
        { code: 'A1', label: 'x', critical: true },
        { code: 'A1', label: ' ', critical: 'y' },
      ],
    });
    expect(e.map((x) => `${x.path}:${x.code}`)).toEqual([
      'default[1].code:duplicate',
      'default[1].label:invalid',
      'default[1].critical:invalid',
    ]);
  });

  it('เวอร์ชัน checklist คงที่ต่อเนื้อหา', () => {
    expect(dvirTemplateVersion(DVIR_DEFAULT_TEMPLATE)).toBe(
      dvirTemplateVersion([...DVIR_DEFAULT_TEMPLATE]),
    );
    expect(dvirTemplateVersion(DVIR_DEFAULT_TEMPLATE)).not.toBe(
      dvirTemplateVersion(DVIR_DEFAULT_TEMPLATE.slice(1)),
    );
  });

  it('ข้อบกพร่องค้าง + การกระทำ', () => {
    expect(dvirDefectsOpen(0, null)).toBe(false);
    expect(dvirDefectsOpen(1, null)).toBe(true);
    expect(dvirDefectsOpen(1, 'IN_PROGRESS')).toBe(true);
    expect(dvirDefectsOpen(1, 'REJECTED')).toBe(true);
    expect(dvirDefectsOpen(1, 'DONE')).toBe(false);
    expect(
      dvirActions({
        defectCount: 1,
        result: 'PASS_WITH_DEFECTS',
        hasWorkOrder: false,
        overridden: false,
      }),
    ).toEqual(['open_work_order']);
    expect(
      dvirActions({ defectCount: 2, result: 'FAIL', hasWorkOrder: true, overridden: false }),
    ).toEqual(['override']);
    expect(
      dvirActions({ defectCount: 2, result: 'FAIL', hasWorkOrder: true, overridden: true }),
    ).toEqual([]);
  });
});
