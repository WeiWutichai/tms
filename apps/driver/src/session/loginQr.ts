/**
 * D-85 QR เข้าแอปที่บริษัทออกให้ — รุ่น 1: `TMSDRV1:` + token 43 ตัว (คู่กับ DRIVER_QR_PREFIX ใน apps/api driver-login-code.service.ts)
 * QR อื่นทุกชนิดตัดทิ้งในเครื่อง ไม่ส่งเนื้อหาไป server
 */
export type LoginQr = { kind: 'ok'; qrToken: string } | { kind: 'newer' } | { kind: 'other' };

export function parseLoginQr(data: string): LoginQr {
  const m = /^TMSDRV1:([A-Za-z0-9_-]{43})$/.exec(data);
  if (m) return { kind: 'ok', qrToken: m[1]! };
  return /^TMSDRV(?!1:)\d{1,3}:/.test(data) ? { kind: 'newer' } : { kind: 'other' };
}

/** รหัส 8 หลักใต้ QR — รับเฉพาะตัวเลข (พิมพ์/วางแบบมีเว้นวรรคหรือขีดได้) */
export const sanitizeLoginCode = (v: string): string => v.replace(/\D/g, '').slice(0, 8);
/** แสดงแบบเดียวกับบนเว็บ "4071 8265" */
export const showLoginCode = (c: string): string =>
  c.length > 4 ? `${c.slice(0, 4)} ${c.slice(4)}` : c;
