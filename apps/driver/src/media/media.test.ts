import jpeg from 'jpeg-js';
import { ApiProblemError, NetworkError } from '../api/errors';
import type { DriverCreateDocument } from '../api/types';
import type { QueuedFile } from '../offline/sync';
import { buildExif, insertExif, readExif } from './exif';
import {
  LOW_STORAGE_SIDE,
  MAX_PHOTO_BYTES,
  MAX_SIDE,
  fromBase64,
  isInAppCache,
  processPhoto,
  toNewFile,
  watermarkLines,
} from './pipeline';
import { fakeJpeg, fakeMedia } from './testing';
import { createUploader } from './upload';

/**
 * P2D-ST4-T01 กล้องและรูป — เกณฑ์ตรวจรับ "รูปออกมา ≤ 1 MB มี EXIF ครบ + ลายน้ำ" (ส่วนที่ตรวจได้ใน node)
 * ภาพจริง/pixel มุมล่าง + เวลาประมวลผลบนเครื่องรุ่นเก่า = ตรวจบนเครื่อง (README §ตรวจบนเครื่อง)
 */
const AT = new Date('2026-12-06T03:15:02.000Z'); // 10:15:02 เวลาไทย
const GPS = { lat: 13.700123, lng: 100.500456, accuracyM: 8 };

/** JPEG จริงขนาดเล็ก (jpeg-js) */
function realJpeg(w = 64, h = 48): Uint8Array {
  const data = Buffer.alloc(w * h * 4, 0x80);
  return Uint8Array.from(jpeg.encode({ data, width: w, height: h }, 80).data);
}

describe('EXIF (DR-06 · docs/04 E2.2)', () => {
  it('ใส่ EXIF ใน JPEG จริง: ยังถอดรหัสได้ · DateTimeOriginal + offset + GPS + Make/Model ครบ', () => {
    const src = realJpeg();
    const out = insertExif(
      src,
      buildExif({ takenAt: AT, offsetMin: 420, ...GPS, make: 'Samsung', model: 'A05' }),
    );
    const back = jpeg.decode(Buffer.from(out));
    expect([back.width, back.height]).toEqual([64, 48]);
    const x = readExif(out)!;
    expect(x).toMatchObject({
      make: 'Samsung',
      model: 'A05',
      dateTimeOriginal: '2026:12:06 10:15:02',
      offsetTimeOriginal: '+07:00',
    });
    expect(x.lat).toBeCloseTo(GPS.lat, 5);
    expect(x.lng).toBeCloseTo(GPS.lng, 5);
  });

  it('ซีกโลกใต้/ตะวันตก · ไม่มีพิกัด = ไม่มี GPS IFD · ใส่ซ้ำ = แทน APP1 เดิม (ไม่ซ้อน)', () => {
    const one = insertExif(
      realJpeg(),
      buildExif({ takenAt: AT, offsetMin: 420, lat: -33.5, lng: -70.25 }),
    );
    expect(readExif(one)).toMatchObject({ lat: -33.5, lng: -70.25 });
    const two = insertExif(one, buildExif({ takenAt: AT, offsetMin: 420 }));
    expect(readExif(two)).toMatchObject({
      lat: null,
      lng: null,
      dateTimeOriginal: '2026:12:06 10:15:02',
    });
    const count = [...two].filter((b, i) => b === 0xff && two[i + 1] === 0xe1).length;
    expect(count).toBe(1);
    expect(() => insertExif(Uint8Array.from([1, 2, 3]), buildExif({ takenAt: AT }))).toThrow();
  });
});

describe('processPhoto — ย่อ ≤ 1600 · ≤ 1 MB · ลายน้ำ · EXIF · เครื่องเหลือที่น้อย', () => {
  const ctx = {
    clientDocumentId: 'c0ffee00-0000-4000-8000-000000000001',
    kind: 'POD_PHOTO' as const,
  };

  it('รูป 12 MP → ด้านยาว 1600 · q 0.8 · ลายน้ำเวลา/พิกัด · EXIF · เขียนลงที่เก็บของแอป · ลบไฟล์ชั่วคราว', async () => {
    const m = fakeMedia();
    const shot = await processPhoto(
      m.media.codec,
      { uri: 'file:///cache/raw.jpg', width: 4032, height: 3024 },
      { ...ctx, takenAt: AT, gps: GPS, device: { make: 'M', model: 'X' } },
    );
    expect(m.resizes).toEqual([MAX_SIDE]);
    expect(m.stamps).toHaveLength(1);
    expect(m.stamps[0]).toMatchObject({ quality: 0.8, width: 1600, height: 1200 });
    expect(m.stamps[0]!.lines).toEqual(watermarkLines(AT, GPS));
    expect(shot).toMatchObject({
      uri: `file:///doc/tms-media/${ctx.clientDocumentId}.jpg`,
      mime: 'image/jpeg',
      lat: GPS.lat,
    });
    expect(shot.bytes).toBeLessThanOrEqual(MAX_PHOTO_BYTES);
    const saved = m.files.get(shot.uri)!;
    expect(readExif(saved)).toMatchObject({ make: 'M', model: 'X' });
    expect(readExif(saved)!.lat).toBeCloseTo(GPS.lat, 5);
    // ไฟล์ชั่วคราว (ลายน้ำ) ถูกลบ — เหลือแค่ไฟล์ที่เก็บ
    expect([...m.files.keys()]).toEqual([shot.uri]);
    expect(shot.lowStorage).toBeUndefined();
  });

  it('เกิน 1 MB → ลดคุณภาพทีละขั้น แล้วย่อด้านยาวลงอีก จน ≤ 1 MB', async () => {
    // 1600/0.8 = 2 MB … ลดคุณภาพยังเกิน → ย่อ 1200 แล้วผ่านที่ q 0.7
    const m = fakeMedia({ sizeFor: (side, q) => Math.round((side / 1600) ** 2 * q * 2_500_000) });
    const shot = await processPhoto(
      m.media.codec,
      { uri: 'r', width: 4000, height: 3000 },
      { ...ctx, takenAt: AT, gps: null },
    );
    expect(shot.bytes).toBeLessThanOrEqual(MAX_PHOTO_BYTES);
    expect(m.resizes).toEqual([1600, 1200]);
    expect(m.stamps.map((s) => s.quality)).toEqual([0.8, 0.7, 0.6, 0.5, 0.8, 0.7]);
    expect(m.stamps[0]!.lines[1]).toBe('GPS —');
  });

  it('เครื่องเหลือ < 200 MB → ย่อ 1024 px + บอกให้เตือน', async () => {
    const m = fakeMedia({ freeBytes: 150 * 1024 * 1024 });
    const shot = await processPhoto(
      m.media.codec,
      { uri: 'r', width: 4032, height: 3024 },
      { ...ctx, takenAt: AT, gps: GPS },
    );
    expect(m.resizes).toEqual([LOW_STORAGE_SIDE]);
    expect(shot.lowStorage).toBe(true);
  });

  it('ไฟล์ของ outbox ใช้ id เดียวกับที่หลักฐานอ้าง + EXIF ใน metadata (docs/01 §5.5 exif)', () => {
    const f = toNewFile({
      clientDocumentId: ctx.clientDocumentId,
      kind: 'POD_PHOTO',
      uri: 'file:///x.jpg',
      mime: 'image/jpeg',
      bytes: 1000,
      takenAt: '2026-12-06T10:15:02+07:00',
      lat: 13.7,
      lng: 100.5,
    });
    expect(f).toMatchObject({
      clientDocumentId: ctx.clientDocumentId,
      kind: 'POD_PHOTO',
      meta: { exif: { takenAt: '2026-12-06T10:15:02+07:00', lat: 13.7, lng: 100.5 } },
    });
    expect(Array.from(fromBase64('data:image/png;base64,iVBORw0KGgo='))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(fakeJpeg(10)[0]).toBe(0xff);
  });
});

describe('review L-1 ต้นฉบับรูปใน cache ของแอป', () => {
  it('isInAppCache: เฉพาะไฟล์ใต้โฟลเดอร์ cache ของแอป — คลังภาพ / content:// / path ที่มี .. = ไม่ใช่', () => {
    const cache = 'file:///data/user/0/th.co.innovera.tms.driver/cache/';
    expect(isInAppCache(`${cache}Camera/a.jpg`, cache)).toBe(true);
    expect(isInAppCache(`${cache}ImagePicker/b%20c.jpg`, cache)).toBe(true);
    expect(isInAppCache('/data/user/0/th.co.innovera.tms.driver/cache/x.jpg', cache)).toBe(true);
    expect(isInAppCache('file:///storage/emulated/0/DCIM/Camera/a.jpg', cache)).toBe(false);
    expect(isInAppCache('content://media/external/images/media/12', cache)).toBe(false);
    expect(isInAppCache(`${cache}../files/tms-media/a.jpg`, cache)).toBe(false);
    expect(isInAppCache('file:///data/user/0/th.co.innovera.tms.driver/cache2/a.jpg', cache)).toBe(
      false,
    );
    expect(isInAppCache(`${cache}a.jpg`, '')).toBe(false);
    expect(isInAppCache(`${cache}a.jpg`, 'file:///')).toBe(false);
  });
});

describe('อัปโหลดไฟล์ของ outbox (POST /v1/documents → PUT)', () => {
  const file: QueuedFile = {
    clientDocumentId: 'c0ffee00-0000-4000-8000-000000000009',
    clientEventId: 'e0000000-0000-4000-8000-000000000001',
    eventServerId: 'evt_1',
    kind: 'POD_PHOTO',
    uri: 'file:///doc/x.jpg',
    mime: 'image/jpeg',
    bytes: 12345,
    meta: {
      filename: 'pod.jpg',
      exif: { takenAt: '2026-12-06T10:15:02+07:00', lat: 13.7, lng: 100.5 },
    },
  };
  const make = (
    doc: { id: string; status: 'pending' | 'ready'; uploadUrl?: string },
    put: number | Error,
  ) => {
    const created: DriverCreateDocument[] = [];
    const puts: string[] = [];
    const up = createUploader({
      api: {
        async createDocument(b) {
          created.push(b);
          return doc;
        },
      },
      async putFile(url) {
        puts.push(url);
        if (put instanceof Error) throw put;
        return {
          status: put,
          body: put >= 400 ? JSON.stringify({ code: 'validation_failed', status: put }) : '{}',
        };
      },
    });
    return { up, created, puts };
  };

  it('จองด้วย clientDocumentId + clientEventId + exif → PUT ไป uploadUrl → documentId', async () => {
    const x = make({ id: 'doc_1', status: 'pending', uploadUrl: 'https://api/x?sig' }, 200);
    await expect(x.up(file)).resolves.toEqual({ documentId: 'doc_1' });
    expect(x.created[0]).toEqual({
      kind: 'POD_PHOTO',
      mime: 'image/jpeg',
      bytes: 12345,
      clientDocumentId: file.clientDocumentId,
      clientEventId: file.clientEventId,
      filename: 'pod.jpg',
      exif: file.meta!.exif,
    });
    expect(x.puts).toEqual(['https://api/x?sig']);
  });

  it('อัปโหลดเสร็จไปแล้ว (ready / PUT 409) = สำเร็จ · ลิงก์หมดอายุ 404 / 5xx / เน็ตหลุด = ลองใหม่ · 422 = ไฟล์ผิด (failed)', async () => {
    await expect(make({ id: 'doc_2', status: 'ready' }, 500).up(file)).resolves.toEqual({
      documentId: 'doc_2',
    });
    const pend = { id: 'doc_3', status: 'pending' as const, uploadUrl: 'u' };
    await expect(make({ id: 'doc_4', status: 'pending' }, 200).up(file)).rejects.toBeInstanceOf(
      NetworkError,
    );
    await expect(make(pend, 409).up(file)).resolves.toEqual({ documentId: 'doc_3' });
    await expect(make(pend, 404).up(file)).rejects.toBeInstanceOf(NetworkError);
    await expect(make(pend, 503).up(file)).rejects.toBeInstanceOf(NetworkError);
    await expect(make(pend, new Error('offline')).up(file)).rejects.toBeInstanceOf(NetworkError);
    const e = await make(pend, 422)
      .up(file)
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiProblemError);
    expect((e as ApiProblemError).permanent).toBe(true);
  });
});
