// สร้าง src/components/icons.gen.ts — เฉพาะไอคอนที่แอปใช้ จาก lucide 0.460.0 (รุ่นเดียวกับต้นแบบ TMS Driver App.dc.html)
// เพิ่มไอคอน: เติมชื่อ kebab-case ใน ICONS แล้วรัน `pnpm --filter @tms/driver icons:gen` (test ตรวจว่าไฟล์ตรงกับรายการ)
// ไม่ import ทั้งชุดเข้า bundle (Metro ไม่ tree-shake — lucide ทั้งชุด ~1,500 ไอคอน)
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { format, resolveConfig } from 'prettier';

export const ICONS = [
  // M1
  'truck',
  'message-square',
  'log-in', // M1 ขั้นเลือกบริษัท
  'arrow-right', // M10 เริ่มใช้งาน
  'camera', // M10 แถวสิทธิ์
  // แถบหัว (AB) / แท็บล่าง (TABS)
  'arrow-left',
  'bell',
  'cloud-upload',
  'cloud', // ต้นแบบเขียน cloud-check ซึ่งไม่มีใน lucide 0.460.0 (จอต้นแบบเป็นช่องว่าง) — DECISION spec/12 §3 P2D-ST1-T02
  'cloud-off',
  'clipboard-list',
  'triangle-alert',
  'wallet',
  'user-round',
  // callout (CO) / ป้ายสถานะ (BM) / แถวรายการ
  'info',
  'circle-alert',
  'clock',
  'navigation',
  'map-pin',
  'circle-check',
  'circle-x',
  'check',
  'hourglass',
  'x',
  'banknote',
  'timer',
  'alarm-clock',
  'chevron-right',
  'id-card',
  'locate-off',
  'clipboard-check',
  'shield-check',
  // M2 งานวันนี้ / M3 รายละเอียดงาน / S1 (P2D-ST3-T03)
  'calendar-check', // S1 ไม่มีงานวันนี้
  'play', // เริ่มงาน
  'package', // ขึ้นของ (จุดรับ)
  'flag', // จบเที่ยว
  'locate-fixed', // สถานะตำแหน่งใน M3
  'phone', // โทร
  'message-square-text', // หมายเหตุของจุด
  'circle', // จุดที่ยังไม่ถึงใน stepper
  'minus', // จุดที่ส่งบางส่วน / ปุ่มลดจำนวน
  // P2D-ST4 งานหน้างาน (ld / pd / fl / dn / en / S3)
  'plus', // ปุ่มเพิ่มจำนวน
  'scan-barcode', // M12 สแกนบาร์โค้ด
  'scan-qr-code', // M4 สแกน QR / บาร์โค้ด
  'camera-off', // S3 ไม่ให้สิทธิ์กล้อง
  'package-check', // M12 ขึ้นของเสร็จ (act)
  'save', // M13 บันทึก
  'lock', // M16 ปิดใบคุมรถ
  'image', // จอกล้อง: เลือกจากคลังภาพ
  // M17 คิวส่งข้อมูล / M9 ของฉัน (P2D-ST3-T04 · P2D-ST6-T01)
  'refresh-cw', // ส่งซ้ำทั้งหมด
  'log-out', // ออกจากระบบ
  'gauge', // แถวเลขไมล์ในคิว (ต้นแบบไม่มี — ประกอบ)
  // M6 แจ้งปัญหา / M8 เบิกเงิน / M15 ค่าใช้จ่าย / M7 ตรวจรถ / M11 งานใหม่ (lane mops)
  'send',
  'octagon-x',
  'fuel',
  'milestone',
  'square-parking',
  'receipt',
];

const require = createRequire(import.meta.url);
const { icons } = require('lucide');
const pas = (n) =>
  n
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
const body = ICONS.map((n) => {
  const node = icons[pas(n)];
  if (!node) throw new Error(`lucide ไม่มีไอคอน ${n}`);
  return `  '${n}': ${JSON.stringify(node[2])},`;
}).join('\n');
const file = new URL('../src/components/icons.gen.ts', import.meta.url).pathname;
const src = `// สร้างอัตโนมัติโดย scripts/gen-icons.mjs จาก lucide ${require('lucide/package.json').version} — อย่าแก้มือ\nexport type IconChild = readonly [string, Readonly<Record<string, string | number>>];\n\nexport const ICON_NODES = {\n${body}\n} as const satisfies Record<string, readonly IconChild[]>;\n\nexport type IconName = keyof typeof ICON_NODES;\n`;
writeFileSync(file, await format(src, { ...(await resolveConfig(file)), filepath: file }));
console.log(`icons.gen.ts: ${ICONS.length} icons`);
