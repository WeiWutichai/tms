import type { SecureKv } from '../api/session';

/**
 * กุญแจเข้ารหัสฐานในเครื่อง แยกต่อ tenant (DRV-069, DRV-103) — สุ่ม 256 bit ครั้งแรกแล้วเก็บใน secure storage
 * (Android Keystore / iOS Keychain) · ไม่เคยเขียนลงไฟล์ธรรมดา · **ไม่เขียนทับกุญแจเดิม** (ค่าเสีย = ย้ายฐานไปช่องใหม่ — open.ts)
 *
 * "ช่อง" (generation) ต่อ tenant: ฐาน/กุญแจที่เปิดไม่ได้ถูกกักไว้ที่ช่องเดิม (ไม่ลบ) แล้วเริ่มช่องใหม่
 */

/**
 * ชื่อที่ใช้ใน key/ไฟล์ — expo-secure-store รับเฉพาะ [A-Za-z0-9._-]
 * แปลงแบบไม่ชนกัน: ตัวอื่นทั้งหมด (รวม `_`) → `_` + hex ของแต่ละ byte UTF-8 (`a/b` ≠ `a_b`)
 * **ห้ามเปลี่ยนรูปแบบหลังปล่อยแอป** — ชื่อไฟล์ฐาน/กุญแจในเครื่องคนขับผูกกับผลของฟังก์ชันนี้ (เปลี่ยน = หาฐาน/กุญแจเดิมไม่เจอ)
 * ถ้าจำเป็นต้องเปลี่ยน ต้องมี migration ย้ายชื่อ (test `keys` ตรึงผลไว้)
 */
export function safeId(s: string): string {
  let out = '';
  for (const ch of s) {
    if (/^[A-Za-z0-9.-]$/.test(ch)) out += ch;
    else for (const b of new TextEncoder().encode(ch)) out += `_${b.toString(16).padStart(2, '0')}`;
  }
  return out;
}

const suffix = (gen: number) => (gen > 0 ? `.g${gen}` : '');

export function dbFileName(tenantId: string, gen = 0): string {
  return `tms-driver-${safeId(tenantId)}${suffix(gen)}.db`;
}

export function dbKeyName(tenantId: string, gen = 0): string {
  return `tms.driver.dbkey.${safeId(tenantId)}${suffix(gen)}`;
}

export function dbGenName(tenantId: string): string {
  return `tms.driver.dbgen.${safeId(tenantId)}`;
}

const HEX64 = /^[0-9a-f]{64}$/;

export class InvalidDbKeyError extends Error {
  override name = 'InvalidDbKeyError';
}

export async function currentDbGen(tenantId: string, kv: SecureKv): Promise<number> {
  const v = Number(await kv.getItemAsync(dbGenName(tenantId)));
  return Number.isInteger(v) && v > 0 ? v : 0;
}

/** ช่องถัดไป — เขียนแล้วอ่านกลับเพื่อยืนยันว่าเก็บจริง */
export async function bumpDbGen(tenantId: string, kv: SecureKv): Promise<number> {
  const next = (await currentDbGen(tenantId, kv)) + 1;
  await kv.setItemAsync(dbGenName(tenantId), String(next));
  if ((await currentDbGen(tenantId, kv)) !== next)
    throw new Error('secure store did not persist db generation');
  return next;
}

export type DbKeyLookup =
  { status: 'ok'; key: string } | { status: 'created'; key: string } | { status: 'invalid' };

/** กุญแจของช่อง `gen`: มีและถูกรูป = ใช้ · ไม่มี = สร้างใหม่ (ยืนยันว่าเก็บจริง) · มีแต่เสีย = `invalid` (ไม่เขียนทับ) */
export async function lookupDbKey(
  tenantId: string,
  kv: SecureKv,
  randomBytes: (n: number) => Uint8Array,
  gen = 0,
): Promise<DbKeyLookup> {
  const name = dbKeyName(tenantId, gen);
  const existing = await kv.getItemAsync(name);
  if (existing !== null)
    return HEX64.test(existing) ? { status: 'ok', key: existing } : { status: 'invalid' };
  const hex = Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
  if (!HEX64.test(hex)) throw new Error('random key generation failed');
  await kv.setItemAsync(name, hex);
  // ใช้กุญแจที่เก็บได้จริงเท่านั้น — ถ้าเก็บไม่ได้ ฐานที่เข้ารหัสด้วยกุญแจนี้จะเปิดไม่ได้อีกเลย
  if ((await kv.getItemAsync(name)) !== hex) throw new Error('secure store did not persist db key');
  return { status: 'created', key: hex };
}

/** กุญแจของช่อง `gen` (สร้างถ้ายังไม่มี) · ค่าเสีย → InvalidDbKeyError (ไม่เขียนทับ) */
export async function dbKeyFor(
  tenantId: string,
  kv: SecureKv,
  randomBytes: (n: number) => Uint8Array,
  gen = 0,
): Promise<string> {
  const r = await lookupDbKey(tenantId, kv, randomBytes, gen);
  if (r.status === 'invalid')
    throw new InvalidDbKeyError(`db key for ${dbKeyName(tenantId, gen)} is malformed`);
  return r.key;
}
