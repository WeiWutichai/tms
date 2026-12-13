import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppBar } from '../../components/AppBar';
import { BottomBar, toastBottom } from '../../components/BottomBar';
import { Toast, useToast } from '../../components/Toast';
import { useT } from '../../i18n';
import { useJobs } from '../../jobs/context';
import type { CameraHandle } from '../../media/gateway';
import { processPhoto, type Img, type Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import { useApp } from '../../session/context';
import { color } from '../../theme';
import { resolveCapture } from './capture';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * จอกล้องในแอป (P2D-ST4-T01 · DRV-166) — ต้นแบบไม่มีจอนี้ (ปุ่ม "ถ่ายรูป" ของต้นแบบเพิ่มรูปทันที): ประกอบจากแถบหัว (AB) +
 * ภาพจากกล้องเต็มพื้นที่ + แถบปุ่มล่าง (ปุ่มหลัก "ถ่ายรูป" · ปุ่มรอง "เลือกจากคลังภาพ" เฉพาะบริษัทเปิด `allowGalleryPhotos`)
 * [DECISION — lead 6 ธ.ค. 2569, ย้อนได้] spec/12 §3
 * ถ่ายแล้วประมวลผลทันที (ย่อ ≤ 1600 / ≤ 1 MB / ลายน้ำ / EXIF — media/pipeline.ts) เก็บในที่เก็บของแอป แล้วกลับจอเดิมพร้อมรูป
 */
export function CameraScreen() {
  const { t } = useT();
  const { app } = useApp();
  const { store, jobs } = useJobs();
  const nav = useNavigation<Nav>();
  const { req, kind, title } = useRoute<RouteProp<RootStackParamList, 'Camera'>>().params;
  const inset = useSafeAreaInsets().bottom;
  const [toast, say, toastSub] = useToast();
  const cam = useRef<CameraHandle | null>(null);
  const done = useRef(false);
  const [busy, setBusy] = useState(false);
  const media = app.media;
  const gallery = jobs.data?.appSettings?.allowGalleryPhotos === true;

  // ออกจากจอโดยไม่ได้รูป (ย้อนกลับ) = null
  useEffect(
    () => () => {
      if (!done.current) resolveCapture(req, null);
    },
    [req],
  );
  const onReady = useCallback((h: CameraHandle | null) => {
    cam.current = h;
  }, []);

  async function finish(raw: Img | null, takenAt: Date | null, gallery = false) {
    if (!raw || !media) return;
    // คลังภาพ: พิกัดตอนนี้ไม่ใช่ที่ถ่ายรูป → ไม่ใส่ (ลายน้ำ/EXIF ไม่มีพิกัด + ป้าย "จากคลังภาพ")
    const gps = gallery ? null : await store.quickPosition();
    const id = app.newId?.() ?? globalThis.crypto.randomUUID();
    let shot: Shot;
    try {
      shot = await processPhoto(media.codec, raw, {
        clientDocumentId: id,
        kind,
        takenAt: takenAt ?? new Date(),
        gps,
        device: media.device,
        ...(gallery ? { galleryLabel: t('cam.fromGallery') } : {}),
      });
    } finally {
      // review 12 ธ.ค. L-1: ต้นฉบับเต็มความละเอียด (ไม่มีลายน้ำ) ใน cache ของแอป — ไฟล์จากกล้อง หรือสำเนาที่ตัวเลือกคลังภาพสร้าง
      // ใช้เสร็จแล้วลบ ไม่รอให้ระบบล้าง cache (ของจริงลบเฉพาะไฟล์ใน cache ของแอป — ไม่แตะคลังภาพของผู้ใช้)
      await media.codec.discardOriginal?.(raw.uri).catch(() => undefined);
    }
    done.current = true;
    resolveCapture(req, shot);
    nav.goBack();
  }

  async function run(f: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await f();
    } catch (e) {
      app.onError(e);
      say(t('cam.failed'));
    } finally {
      setBusy(false);
    }
  }

  const Camera = media?.Camera;
  const Host = media?.StampHost;
  return (
    <View style={s.root} testID="screen-camera">
      <AppBar title={t(title)} onBack={() => nav.goBack()} />
      <View style={s.view}>
        {Camera ? <Camera mode="photo" onReady={onReady} style={StyleSheet.absoluteFill} /> : null}
      </View>
      {Host ? <Host /> : null}
      <BottomBar
        primary={{
          label: busy ? t('cam.saving') : t('cam.shoot'),
          icon: 'camera',
          ok: !busy && !!Camera,
          why: busy ? t('cam.saving') : t('cam.unavailable'),
          testID: 'camera-shoot',
          onPress: () =>
            void run(async () => finish((await cam.current?.takePicture()) ?? null, null)),
        }}
        {...(gallery && media
          ? {
              secondary: {
                label: t('cam.gallery'),
                onPress: () =>
                  void run(async () => {
                    const p = await media.pickFromGallery();
                    await finish(p, p?.takenAt ?? null, true);
                  }),
              },
            }
          : {})}
        onBlocked={say}
      />
      <Toast
        message={toast}
        sub={toastSub}
        bottom={toastBottom({ bar: gallery ? 'pri+sec' : 'pri', inset })}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.text },
  view: { flex: 1, backgroundColor: color.text },
});
