import { CameraView, useCameraPermissions } from 'expo-camera';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useT } from '../i18n';
import { color, radius, size, space, text } from '../theme';

/**
 * ถ่ายรูปของจอปฏิบัติการ (แจ้งปัญหา / ใบเสร็จ / ตรวจรถ) — interface เล็ก ๆ ให้จอใช้ (lane mops)
 *
 * [DECISION — lead 6 ธ.ค. 2569, ย้อนได้] โมดูลกล้องกลาง (P2D-ST4-T01: บีบอัด ≤ 1 MB, EXIF, ลายน้ำ, S3) อยู่ใน lane mexec
 * ยังไม่อยู่ใน main → ใช้กล้องในแอปแบบเรียบ (`expo-camera` — ไม่เลือกจากคลังภาพ, DRV-166) หลัง interface นี้ไปก่อน
 * เมื่อโมดูลกลางเข้า main: ให้ `PhotoCaptureProvider` ของแอปส่ง `take` ของโมดูลกลาง แล้วลบ `CameraModal` ด้านล่าง
 */
export interface CapturedPhoto {
  uri: string;
  mime: string;
  bytes: number;
  /** เวลาถ่าย (epoch ms) — ป้ายเวลาบนรูปย่อ (ต้นแบบ ph.t) */
  takenAt: number;
}

export type PhotoKind = 'ISSUE_PHOTO' | 'DVIR_PHOTO' | 'RECEIPT';

/** ผลการถ่าย: รูป / ยกเลิก (null) / ไม่ได้สิทธิ์กล้อง */
export type CaptureResult = CapturedPhoto | null | 'denied';

export interface PhotoCapture {
  take(kind: PhotoKind): Promise<CaptureResult>;
}

const Ctx = createContext<PhotoCapture | null>(null);

/** ใส่ตัวถ่ายรูปเอง (test / โมดูลกล้องกลางภายหลัง) — ไม่ใส่ = กล้องในแอปแบบเรียบ */
export function PhotoCaptureProvider({
  value,
  children,
}: {
  value: PhotoCapture;
  children: ReactNode;
}) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** `take(kind)` + `modal` (ต้องวางไว้ท้ายจอ — แสดงกล้องเมื่อไม่มี provider) */
export function usePhotoCapture(): { take: PhotoCapture['take']; modal: ReactNode } {
  const injected = useContext(Ctx);
  const [open, setOpen] = useState(false);
  const pending = useRef<((r: CaptureResult) => void) | null>(null);
  if (injected) return { take: (k) => injected.take(k), modal: null };
  const finish = (r: CaptureResult) => {
    setOpen(false);
    const p = pending.current;
    pending.current = null;
    p?.(r);
  };
  return {
    take: () =>
      new Promise<CaptureResult>((resolve) => {
        pending.current = resolve;
        setOpen(true);
      }),
    modal: open ? <CameraModal onDone={finish} /> : null,
  };
}

/** กล้องเต็มจอ: ปุ่มถ่าย + ยกเลิก · ไม่ได้สิทธิ์ = 'denied' (จอแจ้ง "ไม่ได้ให้สิทธิ์กล้อง" ตามต้นแบบ addPh) */
function CameraModal({ onDone }: { onDone: (r: CaptureResult) => void }) {
  const { t } = useT();
  const [perm, ask] = useCameraPermissions();
  const cam = useRef<CameraView | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!perm || perm.granted) return;
    if (perm.canAskAgain) void ask().then((p) => (p.granted ? undefined : onDone('denied')));
    else onDone('denied');
  }, [perm, ask, onDone]);
  const shoot = async () => {
    if (busy || !cam.current) return;
    setBusy(true);
    try {
      const pic = await cam.current.takePictureAsync({ quality: 0.8, exif: false });
      if (!pic) return onDone(null);
      let bytes = 0;
      try {
        bytes = (await (await fetch(pic.uri)).blob()).size;
      } catch {
        bytes = 0;
      }
      onDone({ uri: pic.uri, mime: 'image/jpeg', bytes, takenAt: Date.now() });
    } catch {
      onDone(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal visible animationType="slide" onRequestClose={() => onDone(null)}>
      <View style={s.root}>
        {perm?.granted ? <CameraView ref={cam} style={s.cam} facing="back" /> : null}
        <View style={s.bar}>
          <Pressable accessibilityRole="button" onPress={() => onDone(null)} style={s.btn}>
            <Text style={s.btnText}>{t('common.cancel')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('photo.shoot')}
            onPress={() => void shoot()}
            style={s.shutter}
          />
          <View style={s.btn} />
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.text },
  cam: { flex: 1 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space[16],
    paddingVertical: space[24],
  },
  btn: { minWidth: size.segMin, minHeight: size.touch, justifyContent: 'center' },
  btnText: { ...text.button, color: color.onAccent },
  shutter: {
    width: size.primary,
    height: size.primary,
    borderRadius: radius.pill,
    backgroundColor: color.surface,
  },
});
