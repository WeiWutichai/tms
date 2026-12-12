/**
 * กล้อง/รูปปลอมสำหรับ test (P2D-ST4-T01) — ไม่ถูก import จากโค้ดแอป
 * ไฟล์อยู่ในหน่วยความจำ · รูปเป็น JPEG จำลอง (SOI + APP0 + SOS + ข้อมูล + EOI) ขนาดตามคุณภาพ/ด้านยาว
 */
import { useEffect } from 'react';
import { View } from 'react-native';
import type { CameraHandle, CameraSurfaceProps, MediaGateway } from './gateway';
import type { Img, PhotoCodec } from './pipeline';

/** JPEG จำลอง `n` byte (โครงสร้างพอให้ insertExif/readExif ใช้ได้) */
export function fakeJpeg(n: number): Uint8Array {
  const head = [
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0,
  ];
  const sos = [0xff, 0xda, 0x00, 0x02];
  const out = new Uint8Array(Math.max(n, head.length + sos.length + 2));
  out.set(head, 0);
  out.set(sos, head.length);
  out.fill(0x55, head.length + sos.length, out.length - 2);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

/** ขนาดรูปดิบจากกล้อง 12 MP (4:3) */
const [RAW_W, RAW_H] = [4032, 3024];
const RAW = { width: RAW_W, height: RAW_H };

export function fakeMedia(
  o: {
    /** ขนาดไฟล์หลังลายน้ำ (byte) ตามด้านยาวและคุณภาพ — ค่าเริ่ม ~ 0.4 MB ที่ 1600/0.8 */
    sizeFor?: (side: number, q: number) => number;
    freeBytes?: number | null;
    gallery?: (Img & { takenAt?: Date | null }) | null;
  } = {},
) {
  const files = new Map<string, Uint8Array>();
  const stamps: {
    uri: string;
    lines: readonly string[];
    quality: number;
    width: number;
    height: number;
  }[] = [];
  const resizes: number[] = [];
  /** ต้นฉบับจากกล้อง/คลังภาพที่ถูกสั่งลบหลังประมวลผล */
  const discarded: string[] = [];
  let shots = 0;
  let scanCb: ((code: string) => void) | null = null;
  const sizeFor =
    o.sizeFor ?? ((side: number, q: number) => Math.round((side / 1600) ** 2 * q * 500_000));
  const state = { free: o.freeBytes === undefined ? 8e9 : o.freeBytes, gallery: o.gallery ?? null };

  const codec: PhotoCodec = {
    async resize(img, maxSide) {
      resizes.push(maxSide);
      const long = Math.max(img.width, img.height);
      const k = long > maxSide ? maxSide / long : 1;
      return {
        uri: `${img.uri}#r${maxSide}`,
        width: Math.round(img.width * k),
        height: Math.round(img.height * k),
      };
    },
    async stamp(img, lines, quality) {
      const uri = `${img.uri}#q${quality}`;
      stamps.push({ uri, lines, quality, width: img.width, height: img.height });
      files.set(uri, fakeJpeg(sizeFor(Math.max(img.width, img.height), quality)));
      return { ...img, uri };
    },
    async read(uri) {
      const b = files.get(uri);
      if (!b) throw new Error(`no file ${uri}`);
      return b;
    },
    async write(name, bytes) {
      const uri = `file:///doc/tms-media/${name}`;
      files.set(uri, bytes);
      return uri;
    },
    async remove(uri) {
      files.delete(uri);
    },
    async discardOriginal(uri) {
      discarded.push(uri);
    },
    async freeBytes() {
      return state.free;
    },
  };

  function Camera({ mode, onReady, onBarcode }: CameraSurfaceProps) {
    useEffect(() => {
      const h: CameraHandle = {
        async takePicture() {
          shots += 1;
          return { uri: `file:///cache/raw-${shots}.jpg`, ...RAW };
        },
      };
      onReady?.(h);
      return () => onReady?.(null);
    }, [onReady]);
    useEffect(() => {
      scanCb = mode === 'scan' ? (onBarcode ?? null) : scanCb;
      return () => {
        if (mode === 'scan') scanCb = null;
      };
    }, [mode, onBarcode]);
    return <View testID={`camera-surface-${mode}`} />;
  }

  const media: MediaGateway = {
    Camera,
    codec,
    async pickFromGallery() {
      return state.gallery;
    },
    async signaturePng() {
      // PNG จำลอง (หัว PNG + ข้อมูล)
      return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    },
    device: { make: 'TestMaker', model: 'TestPhone' },
  };
  return {
    media,
    files,
    stamps,
    resizes,
    discarded,
    state,
    /** จำลองกล้องอ่านบาร์โค้ดได้ (sheet สแกนต้องเปิดอยู่) */
    scan(code: string) {
      if (!scanCb) throw new Error('scanner is not open');
      scanCb(code);
    },
  };
}
