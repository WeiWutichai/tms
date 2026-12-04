// สร้างอัตโนมัติโดย scripts/build-i18n.mjs — อย่าแก้มือ (แก้ใน th.ts หรือ extra.mjs แล้วรันใหม่)
import type { Catalogs } from './core';

/** ข้อความของหน้าผิดพลาดตอนโหลดแอป (main.tsx → BootError) — ชุดย่อยของ th/en/zh */
export const BOOT_CATALOGS: Catalogs = {
  th: {
    'error.title': 'เกิดข้อผิดพลาด',
    'error.desc':
      'ระบบขัดข้อง ลองโหลดหน้าใหม่ หากยังไม่ได้ แจ้งรหัสอ้างอิงนี้กับผู้ดูแล: {requestId}',
    'error.reload': 'โหลดหน้าใหม่',
    'shell.loading': 'กำลังโหลด…',
  },
  en: {},
  zh: {},
};
