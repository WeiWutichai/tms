import type { TabKey } from '../components/BottomTabs';
import type { MessageKey, Params } from '../i18n';
import type { DocKind } from '../media/pipeline';
import type { DoneSummary, PodDraft } from '../screens/exec/model';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  /** M10 — `fromMe` = เปิดจาก M9 "สิทธิ์ของแอป" (ต้นแบบ permFrom 'me': ย้อนกลับได้ ไม่มีปุ่มเริ่มใช้งาน) */
  Perm: { fromMe?: boolean } | undefined;
  /** M2 — `notice` = toast จากจอก่อนหน้า (M16 ปิดใบคุมรถ / M7 ตรวจรถเสร็จ / M11) · `openVeh` = เปิดแผ่นเลือกรถ (M7 "เปลี่ยนรถ") */
  Home: { notice?: { msg: string; sub?: string }; openVeh?: boolean } | undefined;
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
  /** lane mops — M6 แจ้งปัญหา (แท็บ) · M8 เบิกเงิน (แท็บ) · M15 บันทึกค่าใช้จ่าย · M7 ตรวจรถ · M11 งานใหม่ */
  Issue: undefined;
  Adv: { notice?: { msg: string; sub?: string } } | undefined;
  Exp: undefined;
  /** `startTripId` = มาจากปุ่มเริ่มงาน → ตรวจผ่านแล้วเริ่มงานนั้นต่อ (ต้นแบบ dvirReq) */
  Dvir: { startTripId?: string; notice?: { msg: string; sub?: string } } | undefined;
  NewJob: { tripId: string };
  Gallery: undefined;
  // ---- P2D-ST4 งานหน้างาน ----
  /** จอกล้อง (P2D-ST4-T01) — `req` = คำขอใน captureBus (ผลส่งกลับจอที่เรียก) */
  Camera: { req: string; kind: DocKind; title: MessageKey };
  /** M12 ขึ้นของที่ต้นทาง */
  Load: { tripId: string; stopId: string };
  /** M14 เวลารอลงของ */
  Wait: { tripId: string; stopId: string };
  /** M4 ยืนยันการส่ง */
  Pod: { tripId: string; stopId: string };
  /** M13 ส่งไม่สำเร็จ / บางส่วน — `draft` = หลักฐานจาก M4 (โหมดบางส่วน) */
  Fail: { tripId: string; stopId: string; mode: 'fail' | 'part'; draft?: PodDraft };
  /** M5 สรุปการส่ง */
  Done: { tripId: string; stopId: string; summary: DoneSummary };
  /** M16 จบเที่ยว */
  End: { tripId: string };
};
