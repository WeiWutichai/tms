import type { TabKey } from '../components/BottomTabs';
import type { MessageKey, Params } from '../i18n';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  /** M10 — `fromMe` = เปิดจาก M9 "สิทธิ์ของแอป" (ต้นแบบ permFrom 'me': ย้อนกลับได้ ไม่มีปุ่มเริ่มใช้งาน) */
  Perm: { fromMe?: boolean } | undefined;
  Home: undefined;
  /** M3 รายละเอียดงาน */
  Job: { tripId: string; notice?: { msg: string; sub?: string } };
  /** จอที่ยังไม่เปิดในรุ่นนี้ (M17 คิว / M18 ข้อความ / M12 / M14 / M16 / แท็บอื่น) — มาในงานถัดไปของ plan/14 */
  Soon: { title: MessageKey; params?: Params; tab?: TabKey };
  /** M17 คิวส่งข้อมูล (+ S4) — P2D-ST3-T04 */
  Queue: undefined;
  /** M18 ข้อความจากฝ่ายจัดรถ — P2D-ST6-T02 */
  Notif: undefined;
  /** M9 ของฉัน (แท็บ) — P2D-ST6-T01 */
  Me: undefined;
  Gallery: undefined;
};
