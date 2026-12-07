import type { ComponentType } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { Img, PhotoCodec } from './pipeline';

/** ตัวควบคุมกล้องที่จอได้จาก `Camera` (ของจริง = CameraView ของ expo-camera) */
export interface CameraHandle {
  /** ถ่าย 1 ใบ → ไฟล์ดิบ (ยังไม่ย่อ/ลายน้ำ) · ล้ม = null */
  takePicture(): Promise<Img | null>;
}

export interface CameraSurfaceProps {
  /** photo = ถ่ายรูป · scan = อ่านบาร์โค้ด/QR (ไม่ถ่าย) */
  mode: 'photo' | 'scan';
  onReady?: (h: CameraHandle | null) => void;
  /** โหมด scan: อ่านได้ (เรียกซ้ำได้ — จอกรองรหัสซ้ำเอง DRV-151) */
  onBarcode?: (code: string) => void;
  /** โหมด scan: อ่านเฉพาะ QR (D-85 — บาร์โค้ดอื่นในภาพไม่รบกวน) */
  qrOnly?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * กล้อง/รูป/ลายเซ็นของเครื่อง (P2D-ST4-T01) — interface แยกจาก native module เพื่อ test ได้ (ของจริง `media/device.ts`)
 * ไม่ขอสิทธิ์เอง — สิทธิ์กล้องขอผ่าน `PermissionGateway` เดิม (`cam` — M10 / S3)
 */
export interface MediaGateway {
  Camera: ComponentType<CameraSurfaceProps>;
  /** วาดลายน้ำต้องมี view ที่ mount อยู่ (react-native-view-shot) — จอกล้องวางไว้ (ของปลอม = ไม่มี) */
  StampHost?: ComponentType;
  codec: PhotoCodec;
  /** เลือกรูปจากคลังภาพ (เฉพาะบริษัทเปิด `allowGalleryPhotos` — DRV-166) · ยกเลิก = null */
  pickFromGallery(): Promise<(Img & { takenAt?: Date | null }) | null>;
  /** Svg ของลายเซ็น (ref ของ react-native-svg) → PNG */
  signaturePng(svg: unknown, size: { width: number; height: number }): Promise<Uint8Array>;
  /** ยี่ห้อ/รุ่นเครื่อง (EXIF Make/Model) */
  device: { make?: string; model?: string };
}
