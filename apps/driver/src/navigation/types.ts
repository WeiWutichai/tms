import type { TabKey } from '../components/BottomTabs';
import type { MessageKey, Params } from '../i18n';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  Perm: undefined;
  /** `notice` = toast จากจอก่อนหน้า (ตรวจรถเสร็จ) · `openVeh` = เปิดแผ่นเลือกรถ (M7 "เปลี่ยนรถ") */
  Home: { notice?: { msg: string; sub?: string }; openVeh?: boolean } | undefined;
  /** M3 รายละเอียดงาน */
  Job: { tripId: string; notice?: { msg: string; sub?: string } };
  /** จอที่ยังไม่เปิดในรุ่นนี้ (M17 คิว / M18 ข้อความ / M12 / M14 / M16 / แท็บอื่น) — มาในงานถัดไปของ plan/14 */
  Soon: { title: MessageKey; params?: Params; tab?: TabKey };
  /** lane mops — M6 แจ้งปัญหา (แท็บ) · M8 เบิกเงิน (แท็บ) · M15 บันทึกค่าใช้จ่าย · M7 ตรวจรถ · M11 งานใหม่ */
  Issue: undefined;
  Adv: { notice?: { msg: string; sub?: string } } | undefined;
  Exp: undefined;
  /** `startTripId` = มาจากปุ่มเริ่มงาน → ตรวจผ่านแล้วเริ่มงานนั้นต่อ (ต้นแบบ dvirReq) */
  Dvir: { startTripId?: string; notice?: { msg: string; sub?: string } } | undefined;
  NewJob: { tripId: string };
  Gallery: undefined;
};
