import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';

const refetch = vi.fn();
const state = { isError: true, data: undefined as unknown, pending: false };
const mutate = vi.fn();
vi.mock('./useSettings', () => ({
  useTenantSettings: () => ({ isError: state.isError, data: state.data, refetch }),
  useSaveTenantSettings: () => ({ isPending: state.pending, mutate }),
  useCompaniesAll: () => ({ data: undefined }),
  useBranches: () => ({ data: undefined }),
  stepUp: vi.fn(),
}));

const { SecuritySection, DispatchSection, DocAlertSection, DriverAppSection, DrivingScoreSection } =
  await import('./OrgSections');

const wrap = () =>
  render(
    <I18nProvider lang="th">
      <SecuritySection canWrite />
    </I18nProvider>,
  );

describe('ตั้งค่าความปลอดภัย: สถานะโหลด/บันทึก', () => {
  it('GET /v1/settings ล้ม → แสดง error + ลองอีกครั้ง (ไม่ค้างที่ปุ่มบันทึกกดไม่ได้)', () => {
    wrap();
    expect(screen.getByText('โหลดการตั้งค่าไม่สำเร็จ')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'บันทึก' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ลองอีกครั้ง' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('กำลังบันทึก → ช่องกรอกถูกปิด', () => {
    state.isError = false;
    state.pending = true;
    state.data = {
      data: [
        { key: 'security.idleTimeoutMinutes', value: 480, version: 1 },
        { key: 'security.autoLogout', value: true, version: 1 },
        { key: 'security.require2faAll', value: false, version: 1 },
      ],
    };
    wrap();
    expect(screen.getByLabelText('Session timeout')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'บันทึก' })).toBeDisabled();
  });
});

describe('ตั้งค่า → การจ่ายงานและติดตาม (PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ)', () => {
  const data = {
    data: [
      { key: 'dispatch.subconResponseHours', value: 2, version: 1 },
      { key: 'dispatch.maxAutoReschedules', value: 2, version: 3 },
      { key: 'tracking.contactPhone', value: null, version: 1 },
      { key: 'tracking.showPod', value: false, version: 1 },
      { key: 'tracking.linkDays', value: 30, version: 1 },
    ],
  };
  const show = () =>
    render(
      <I18nProvider lang="th">
        <DispatchSection canWrite />
      </I18nProvider>,
    );
  it('แก้ค่า → บันทึกเฉพาะค่าที่เปลี่ยน + version · ค่านอกช่วง = ข้อความแดง + บันทึกไม่ได้', () => {
    state.isError = false;
    state.pending = false;
    state.data = data;
    mutate.mockReset();
    show();
    const max = screen.getByLabelText('นัดส่งใหม่อัตโนมัติได้สูงสุด (ครั้งต่อใบส่งของ)');
    expect((max as HTMLInputElement).value).toBe('2');
    fireEvent.change(max, { target: { value: '11' } });
    expect(screen.getByText('ใส่ 0–10 ครั้ง')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'บันทึก' })).toBeDisabled();
    fireEvent.change(max, { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('เบอร์ติดต่อบริษัท'), {
      target: { value: ' 02 123 4567 ' },
    });
    fireEvent.click(screen.getByRole('switch', { name: /แสดงหลักฐานการส่ง/ }));
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(mutate.mock.calls[0]![0]).toMatchObject({
      values: {
        'dispatch.maxAutoReschedules': 0,
        'tracking.contactPhone': '02 123 4567',
        'tracking.showPod': true,
      },
      versions: {
        'dispatch.maxAutoReschedules': 3,
        'tracking.contactPhone': 1,
        'tracking.showPod': 1,
      },
    });
  });
});

describe('ตั้งค่า → แจ้งเตือนเอกสารรถ (#40 — PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ)', () => {
  it('ติ๊กปิด 60 วันของภาษี + ปิดอีเมลใบขับขี่ → บันทึกค่าเต็มทุกประเภท + version', () => {
    state.isError = false;
    state.pending = false;
    state.data = { data: [{ key: 'reminders.expiryAlerts', value: {}, version: 2 }] };
    mutate.mockReset();
    render(
      <I18nProvider lang="th">
        <DocAlertSection canWrite />
      </I18nProvider>,
    );
    expect(screen.getByText('ใบขับขี่คนขับ')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '60 วัน — ภาษี' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'อีเมล — ใบขับขี่คนขับ' }));
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    const v = mutate.mock.calls[0]![0].values['reminders.expiryAlerts'];
    expect(v.ANNUAL_TAX).toEqual({ levels: [30, 7], inApp: true, email: true });
    expect(v.DRIVER_LICENCE).toEqual({ levels: [60, 30, 7], inApp: true, email: false });
    expect(Object.keys(v)).toHaveLength(8);
    expect(mutate.mock.calls[0]![0].versions).toEqual({ 'reminders.expiryAlerts': 2 });
  });
});

describe('ตั้งค่า → แอปคนขับ (P2D-ST2-T05 · DR-20 ประกอบจากโครงสร้างต้นแบบ)', () => {
  const v = (key: string, value: unknown, version = 1) => ({ key, value, version });
  const data = {
    data: [
      v('org.name', 'บริษัท ขนส่งตัวอย่าง'),
      v('driverApp.offlineEnabled', true),
      v('driverApp.offlineMaxHours', 72),
      v('driverApp.requireAcceptance', false),
      v('driverApp.geofenceDefaultM', 300),
      v('driverApp.allowArriveOutsideGeofence', true),
      v('driverApp.allowGalleryPhotos', false),
      v('driverApp.allowAdvanceRequest', false),
      v('driverApp.dispatcherPhone', null),
      v('driverApp.hideContactPhone', false, 2),
      v('driverApp.deviceTrustDays', 30),
      v('driverApp.allowCarrierDrivers', false),
      v('driverApp.minAppVersion', null),
      v('driverApp.privacyControllerName', null),
      v('driverApp.privacyDpoName', null, 4),
      v('driverApp.privacyDpoContact', null),
      v('driverApp.privacyRetention', null),
    ],
  };
  const show = (canWrite = true) =>
    render(
      <I18nProvider lang="th">
        <DriverAppSection canWrite={canWrite} />
      </I18nProvider>,
    );
  it('แก้ค่า → บันทึกเฉพาะที่เปลี่ยน (ตัดช่องว่าง) + version · ค่านอกช่วง/รุ่นผิดรูป = ข้อความแดง + บันทึกไม่ได้', () => {
    state.isError = false;
    state.pending = false;
    state.data = data;
    mutate.mockReset();
    show();
    expect(screen.getByLabelText('ผู้ควบคุมข้อมูลส่วนบุคคล')).toHaveAttribute(
      'placeholder',
      'บริษัท ขนส่งตัวอย่าง',
    );
    const hours = screen.getByLabelText('เตือนเมื่อออฟไลน์นานเกิน (ชั่วโมง)');
    fireEvent.change(hours, { target: { value: '6' } });
    expect(screen.getByText('ใส่ 12–168 ชั่วโมง')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'บันทึก' })).toBeDisabled();
    fireEvent.change(hours, { target: { value: '48' } });
    const ver = screen.getByLabelText('รุ่นแอปต่ำสุดที่ใช้ได้');
    fireEvent.change(ver, { target: { value: 'v1' } });
    expect(screen.getByText('รูปแบบรุ่นไม่ถูกต้อง (เช่น 1.2.0)')).toBeInTheDocument();
    fireEvent.change(ver, { target: { value: '1.2.0' } });
    fireEvent.change(screen.getByLabelText('เบอร์ฝ่ายจัดรถ (ปุ่ม "โทรฝ่ายจัดรถ" ในแอป)'), {
      target: { value: ' 081-222-3333 ' },
    });
    fireEvent.click(screen.getByRole('switch', { name: /ซ่อนเบอร์ผู้ติดต่อ/ }));
    fireEvent.change(screen.getByLabelText('เจ้าหน้าที่คุ้มครองข้อมูลส่วนบุคคล (DPO)'), {
      target: { value: 'คุณสมศรี ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(mutate.mock.calls[0]![0]).toEqual({
      values: {
        'driverApp.offlineMaxHours': 48,
        'driverApp.minAppVersion': '1.2.0',
        'driverApp.dispatcherPhone': '081-222-3333',
        'driverApp.hideContactPhone': true,
        'driverApp.privacyDpoName': 'คุณสมศรี',
      },
      versions: {
        'driverApp.offlineMaxHours': 1,
        'driverApp.minAppVersion': 1,
        'driverApp.dispatcherPhone': 1,
        'driverApp.hideContactPhone': 2,
        'driverApp.privacyDpoName': 4,
      },
      stepUp: undefined,
    });
  });
  it('ไม่มีสิทธิ์แก้ → ช่อง/สวิตช์ปิด ไม่มีปุ่มบันทึก', () => {
    state.data = data;
    show(false);
    expect(screen.getByLabelText('รัศมี "ถึงจุด" เริ่มต้น (เมตร)')).toBeDisabled();
    expect(screen.getByRole('switch', { name: /คนขับรถร่วมเข้าแอปได้/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'บันทึก' })).toBeNull();
  });
  it('P2D-ST8-T04 ลิงก์ "อ่านคู่มือ" → คู่มือผู้ดูแลแอปคนขับหัวข้อตั้งค่า (แท็บใหม่ · ผู้ดูได้ทุกคน)', () => {
    state.isError = false;
    state.data = data;
    show(false);
    const a = screen.getByRole('link', { name: 'อ่านคู่มือ' });
    expect(a).toHaveAttribute('href', '/help/driver-app-admin.html#settings');
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', 'noopener noreferrer');
  });
});

describe('ตั้งค่า → คะแนนการขับขี่ (follow-up P2-FLEET-DSCORE · ประกอบจากโครงสร้างต้นแบบ)', () => {
  const v = (key: string, value: unknown, version = 1) => ({ key, value, version });
  const data = {
    data: [
      v('drivingScore.speedLimitKmh', 80, 2),
      v('drivingScore.speedingMinSeconds', 30),
      v('drivingScore.continuousMaxMinutes', 240),
      v('drivingScore.restMinMinutes', 30),
      v('drivingScore.dailyMaxHours', 8),
      v('drivingScore.weightSpeeding', 5),
      v('drivingScore.weightContinuous', 10, 3),
      v('drivingScore.minRankKm', 300),
    ],
  };
  const show = (canWrite = true) =>
    render(
      <I18nProvider lang="th">
        <DrivingScoreSection canWrite={canWrite} />
      </I18nProvider>,
    );
  it('8 ช่องตามค่าตั้ง · นอกช่วง = ข้อความแดง + บันทึกไม่ได้ · บันทึกเฉพาะค่าที่เปลี่ยน + version', () => {
    state.isError = false;
    state.pending = false;
    state.data = data;
    mutate.mockReset();
    show();
    expect(screen.getByText('เกณฑ์เหตุการณ์')).toBeInTheDocument();
    expect(screen.getByText('การคิดคะแนน')).toBeInTheDocument();
    expect(screen.getAllByRole('spinbutton')).toHaveLength(8);
    const speed = screen.getByLabelText('ความเร็วสูงสุด (กม./ชม.)');
    expect((speed as HTMLInputElement).value).toBe('80');
    fireEvent.change(speed, { target: { value: '200' } });
    expect(screen.getByText('ใส่ 30–150')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'บันทึก' })).toBeDisabled();
    fireEvent.change(speed, { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('หักคะแนนขับต่อเนื่องเกิน (ต่อครั้ง)'), {
      target: { value: '15' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'บันทึก' }));
    expect(mutate.mock.calls[0]![0]).toEqual({
      values: { 'drivingScore.speedLimitKmh': 90, 'drivingScore.weightContinuous': 15 },
      versions: { 'drivingScore.speedLimitKmh': 2, 'drivingScore.weightContinuous': 3 },
      stepUp: undefined,
    });
  });
  it('ไม่มีสิทธิ์แก้ → ช่องปิด ไม่มีปุ่มบันทึก', () => {
    state.data = data;
    show(false);
    expect(screen.getByLabelText('ระยะขั้นต่ำต่อเดือนเพื่อจัดอันดับ (กม.)')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'บันทึก' })).toBeNull();
  });
});
