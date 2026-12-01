import type { TabKey } from '../components/BottomTabs';
import type { MessageKey, Params } from '../i18n';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  Perm: undefined;
  Home: undefined;
  /** M3 รายละเอียดงาน */
  Job: { tripId: string; notice?: { msg: string; sub?: string } };
  /** จอที่ยังไม่เปิดในรุ่นนี้ (M17 คิว / M18 ข้อความ / M12 / M14 / M16 / แท็บอื่น) — มาในงานถัดไปของ plan/14 */
  Soon: { title: MessageKey; params?: Params; tab?: TabKey };
  Gallery: undefined;
};
