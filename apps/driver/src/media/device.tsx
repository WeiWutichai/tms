import { CameraView } from 'expo-camera';
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Image, PixelRatio, Platform, StyleSheet, Text, View } from 'react-native';
import { captureRef } from 'react-native-view-shot';
import { color, text } from '../theme';
import type { CameraSurfaceProps, MediaGateway } from './gateway';
import { fromBase64, isInAppCache, type Img, type PhotoCodec } from './pipeline';
import type { PutFile } from './upload';

/**
 * กล้อง/รูปของเครื่องจริง (P2D-ST4-T01) — test ใช้ `media/testing.tsx`
 * ย่อ = expo-image-manipulator · ลายน้ำ = วาด view (รูป + แถบข้อความมุมล่าง) แล้วจับภาพด้วย react-native-view-shot (native ล้วน —
 * เร็วบนเครื่องรุ่นเก่า) · EXIF ใส่ด้วย TS (`exif.ts`) · ไฟล์เก็บใน `Paths.document/tms-media` (ระบบไม่ลบเองเหมือน cache)
 */

/** คุณภาพตอนย่อ (ก่อนลายน้ำ) — สูงไว้ ให้การบีบอัดจริงเกิดครั้งเดียวที่ขั้นลายน้ำ */
const RESIZE_QUALITY = 0.92;
/** สัดส่วนตัวอักษรลายน้ำต่อด้านกว้างของรูป */
const WM_FONT_RATIO = 1 / 42;

const BARCODES = [
  'qr',
  'ean13',
  'ean8',
  'code128',
  'code39',
  'code93',
  'upc_a',
  'upc_e',
  'itf14',
  'datamatrix',
  'pdf417',
] as const;

function DeviceCamera({ mode, onReady, onBarcode, qrOnly, style }: CameraSurfaceProps) {
  const ref = useRef<CameraView | null>(null);
  useEffect(() => {
    onReady?.({
      async takePicture() {
        const p = await ref.current?.takePictureAsync({ quality: 1, skipProcessing: false });
        return p ? { uri: p.uri, width: p.width, height: p.height } : null;
      },
    });
    return () => onReady?.(null);
  }, [onReady]);
  return (
    <CameraView
      ref={ref}
      style={style ?? StyleSheet.absoluteFill}
      facing="back"
      mode="picture"
      {...(mode === 'scan'
        ? {
            barcodeScannerSettings: { barcodeTypes: qrOnly ? ['qr' as const] : [...BARCODES] },
            onBarcodeScanned: (r: { data: string }) => onBarcode?.(r.data),
          }
        : {})}
    />
  );
}

/** งานลายน้ำที่รอ view วาด */
type StampJob = {
  img: Img;
  lines: readonly string[];
  quality: number;
  done: (r: Img | Error) => void;
};
let stampQueue: ((j: StampJob) => void) | null = null;

/**
 * view ซ่อนสำหรับวาดลายน้ำ (วางนอกจอ) — จอกล้องวางไว้ · ขนาด view = ขนาดรูปจริง ÷ PixelRatio แล้วจับภาพที่ขนาดรูปจริง
 * แถบลายน้ำ: มุมล่างซ้าย พื้น scrim ตัวอักษรขาว (ไม่บังกลางรูป — DR-06)
 */
function StampHost() {
  const [job, setJob] = useState<StampJob | null>(null);
  const view = useRef<ComponentRef<typeof View> | null>(null);
  useEffect(() => {
    stampQueue = (j) => setJob(j);
    return () => {
      stampQueue = null;
    };
  }, []);
  if (!job) return null;
  const pr = PixelRatio.get();
  const w = job.img.width / pr;
  const h = job.img.height / pr;
  const fs = Math.max(job.img.width * WM_FONT_RATIO, 12) / pr;
  const onLoad = () => {
    captureRef(view, {
      format: 'jpg',
      quality: job.quality,
      width: job.img.width,
      height: job.img.height,
      result: 'tmpfile',
    })
      .then((uri) => job.done({ uri, width: job.img.width, height: job.img.height }))
      .catch((e: unknown) => job.done(e instanceof Error ? e : new Error(String(e))))
      .finally(() => setJob(null));
  };
  return (
    <View
      ref={view}
      collapsable={false}
      pointerEvents="none"
      style={[st.host, { width: w, height: h, left: -(w + h) }]}
    >
      <Image source={{ uri: job.img.uri }} style={{ width: w, height: h }} onLoad={onLoad} />
      <View style={[st.band, { padding: fs * 0.6 }]}>
        {job.lines.map((l) => (
          <Text key={l} style={[st.wm, { fontSize: fs, lineHeight: fs * 1.3 }]}>
            {l}
          </Text>
        ))}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  host: { position: 'absolute', top: 0 },
  band: { position: 'absolute', left: 0, bottom: 0, backgroundColor: color.scrim },
  wm: { ...text.thumb, color: color.onAccent, fontVariant: ['tabular-nums'] },
});

const mediaDir = () => {
  const d = new Directory(Paths.document, 'tms-media');
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
};

const codec: PhotoCodec = {
  async resize(img, maxSide) {
    const long = Math.max(img.width, img.height);
    const ctx = ImageManipulator.manipulate(img.uri);
    if (long > maxSide)
      ctx.resize(img.width >= img.height ? { width: maxSide } : { height: maxSide });
    const ref = await ctx.renderAsync();
    const r = await ref.saveAsync({ compress: RESIZE_QUALITY, format: SaveFormat.JPEG });
    return { uri: r.uri, width: r.width, height: r.height };
  },
  stamp(img, lines, quality) {
    return new Promise<Img>((resolve, reject) => {
      if (!stampQueue) {
        reject(new Error('stamp host is not mounted'));
        return;
      }
      stampQueue({
        img,
        lines,
        quality,
        done: (r) => (r instanceof Error ? reject(r) : resolve(r)),
      });
    });
  },
  async read(uri) {
    return new File(uri).bytes();
  },
  async write(name, bytes) {
    const f = new File(mediaDir(), name);
    if (f.exists) f.delete();
    f.create();
    f.write(bytes);
    return f.uri;
  },
  async remove(uri) {
    const f = new File(uri);
    if (f.exists) f.delete();
  },
  async discardOriginal(uri) {
    // เฉพาะไฟล์ใน cache ของแอป (รูปจากกล้อง / สำเนาที่ตัวเลือกคลังภาพสร้าง) — uri อื่น (เช่น content:// ของคลังภาพ) ไม่ลบ
    if (!isInAppCache(uri, Paths.cache.uri)) return;
    const f = new File(uri);
    if (f.exists) f.delete();
  },
  async freeBytes() {
    try {
      return Paths.availableDiskSpace;
    } catch {
      return null;
    }
  },
};

/** "YYYY:MM:DD HH:MM:SS" ของ EXIF (เวลาเครื่อง) → Date */
function exifDate(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  const d = new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  return Number.isNaN(d.getTime()) ? null : d;
}

const consts = Platform.constants as { Brand?: string; Manufacturer?: string; Model?: string };

export const deviceMedia: MediaGateway = {
  Camera: DeviceCamera,
  StampHost,
  codec,
  async pickFromGallery() {
    const r = await launchImageLibraryAsync({ mediaTypes: ['images'], exif: true, quality: 1 });
    const a = r.canceled ? null : r.assets[0];
    if (!a) return null;
    return {
      uri: a.uri,
      width: a.width,
      height: a.height,
      takenAt: exifDate((a.exif as Record<string, unknown> | null)?.DateTimeOriginal),
    };
  },
  signaturePng(svg, size) {
    return new Promise((resolve, reject) => {
      const s = svg as { toDataURL?: (cb: (b64: string) => void, o?: object) => void } | null;
      if (!s?.toDataURL) {
        reject(new Error('signature view is not ready'));
        return;
      }
      s.toDataURL((b64) => resolve(fromBase64(b64)), size);
    });
  },
  device: { make: consts.Manufacturer ?? consts.Brand, model: consts.Model },
};

/** PUT เนื้อไฟล์ (raw body) ไปที่ uploadUrl — native upload ของ expo-file-system (ไม่โหลดไฟล์เข้า JS) */
export const devicePutFile: PutFile = async (url, uri, mime) => {
  const r = await new File(uri).upload(url, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers: { 'Content-Type': mime },
  });
  return { status: r.status, body: r.body };
};

/** ลบไฟล์ในเครื่องตอน purge ของ outbox (DRV-069) */
export const deviceRemoveFile = (uri: string) => codec.remove(uri);
