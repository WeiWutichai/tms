import type { TabKey } from '../components/BottomTabs';
import type { MessageKey, Params } from '../i18n';
import type { DocKind } from '../media/pipeline';
import type { DoneSummary, PodDraft } from '../screens/exec/model';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  Perm: undefined;
  /** M2 — `notice` = toast จากจอก่อนหน้า (M16 ปิดใบคุมรถ) */
  Home: { notice?: { msg: string; sub?: string } } | undefined;
  /** M3 รายละเอียดงาน */
  Job: { tripId: string; notice?: { msg: string; sub?: string } };
  /** จอที่ยังไม่เปิดในรุ่นนี้ (M17 คิว / M18 ข้อความ / M12 / M14 / M16 / แท็บอื่น) — มาในงานถัดไปของ plan/14 */
  Soon: { title: MessageKey; params?: Params; tab?: TabKey };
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
