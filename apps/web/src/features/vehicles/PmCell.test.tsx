import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { I18nProvider, useI18n } from '../../i18n';
import type { PmDue } from '../maintenance/useMaintenance';
import { PmCell } from './VehiclesPage';

const item = (o: Partial<PmDue>): PmDue =>
  ({
    vehicle: { id: 'veh_1' },
    plan: { id: 'mpl_1', name: 'เปลี่ยนน้ำมันเครื่อง' },
    status: 'OK',
    dueBy: 'km',
    remainingKm: 4200,
    remainingDays: null,
    ...o,
  }) as PmDue;

function Cell({ e }: { e: PmDue | undefined }) {
  const { t } = useI18n();
  return <PmCell e={e} t={t} />;
}
const show = (e: PmDue | undefined) =>
  render(
    <I18nProvider lang="th">
      <Cell e={e} />
    </I18nProvider>,
  ).container;

/** ทะเบียนรถ คอลัมน์ "PM ถัดไป" (ต้นแบบ specFVeh `pm` = cTB ชื่องาน / กำหนด + ป้ายครบ/เกินกำหนด) */
describe('PM ถัดไป', () => {
  it('ไม่มีงาน (รถร่วม / ไม่มีแผน / ไม่มีสิทธิ์) = "—"', () => {
    expect(show(undefined).textContent).toBe('—');
  });
  it('ตามแผน: ชื่องาน + "อีก N กม." ไม่มีป้าย', () => {
    expect(show(item({})).textContent).toBe('เปลี่ยนน้ำมันเครื่องอีก 4,200 กม.');
  });
  it('เกินกำหนด/ครบกำหนด มีป้าย', () => {
    expect(
      show(item({ status: 'OVERDUE', dueBy: 'days', remainingDays: -3, remainingKm: null }))
        .textContent,
    ).toBe('เปลี่ยนน้ำมันเครื่องเกิน 3 วันเกินกำหนด');
    expect(show(item({ status: 'DUE_SOON', remainingKm: 500 })).textContent).toBe(
      'เปลี่ยนน้ำมันเครื่องอีก 500 กม.ครบกำหนด',
    );
  });
});
