import type { MessageKey } from './i18n/th';

/**
 * เมนู — โครงและไอคอนตาม vNav() ของต้นแบบ (TMS v4) · แสดงเฉพาะหน้าที่อยู่ในเฟส 0 (PLAN.md §3)
 * หน้าที่ต้นแบบมีแต่อยู่นอกเฟส 0 (ศูนย์ข้อยกเว้นเต็มรูป (ST4-T02 ทำเฉพาะธง stop event), กล่องรับงาน, เงินเบิกคนขับ, ใบสั่งซ่อม, น้ำมัน, ยาง ฯลฯ,
 * ฟิลด์เพิ่มเติม, แพ็กเกจ) ไม่อยู่ในรายการนี้ (นักพัฒนา / Open API เปิดใน ST7-T01 เฉพาะแท็บ API keys) — เพิ่มเมื่อเจ้าของอนุมัติเข้าเฟส
 * `stage` = stage ใน plan/01-phase0-backlog.md ที่ทำหน้านั้น (ใช้แสดงในหน้า "ยังไม่เปิดใช้")
 * รายการเมนูเฟส 0 นี้ต้องทบทวนใน ST0-T19 พร้อมตารางตัดสินขอบเขต
 */
export interface NavItem {
  key: string;
  /** key ของ META หน้า (ชื่อ/กลุ่ม/คำอธิบาย) */
  page: string;
  label: MessageKey;
  path: string;
  stage: string;
  /** scope ที่ต้องมีอย่างน้อย 1 ตัว (ตาราง A3) — ไม่มี = ทุกคนเห็น */
  perm?: string[];
  /** ฟีเจอร์ของแพ็กเกจที่ต้องเปิด (ST1-T18 — /v1/me features) */
  feature?: string;
}
export interface NavGroup {
  key: string;
  page?: string;
  label: MessageKey;
  icon: string;
  path?: string;
  stage?: string;
  kids?: NavItem[];
  sepBefore?: boolean;
  devOnly?: boolean;
  perm?: string[];
  feature?: string;
}

export const NAV: NavGroup[] = [
  {
    key: 'fav',
    label: 'nav.fav',
    icon: 'star',
    kids: [
      {
        key: 'fav-so',
        perm: ['orders:read'],
        page: 'so',
        label: 'nav.fav.soRoute',
        path: '/so?tab=route',
        stage: 'ST3',
      },
      {
        key: 'fav-inv',
        perm: ['invoices:read'],
        page: 'pay',
        label: 'nav.fav.invOver',
        path: '/pay?tab=over',
        stage: 'ST5',
      },
    ],
  },
  {
    key: 'dash',
    page: 'dash',
    label: 'nav.dash',
    icon: 'layout-dashboard',
    path: '/',
    stage: 'ST9',
  },
  {
    key: 'ops',
    label: 'nav.ops',
    icon: 'truck',
    sepBefore: true,
    kids: [
      {
        key: 'plan',
        perm: ['trips:read'],
        page: 'plan',
        label: 'nav.ops.plan',
        path: '/plan',
        stage: 'ST3',
      },
      {
        key: 'trips',
        perm: ['trips:read'],
        page: 'trips',
        label: 'nav.ops.trips',
        path: '/trips',
        stage: 'ST3',
      },
      {
        // P2D-ST6-T05 ติดตามรถ (ต้นแบบ vNav: ระหว่าง เที่ยวรถ กับ ศูนย์ข้อยกเว้น · LOCK track) — PO 5 ธ.ค. 2569 สั่งทำ (DR-28 ไม่ตัด)
        key: 'track',
        feature: 'track',
        perm: ['trips:read'],
        page: 'track',
        label: 'nav.ops.track',
        path: '/track',
        stage: 'P2D-ST6',
      },
      {
        // ST4-T02 ศูนย์ข้อยกเว้น — เฉพาะธงของ stop event (ศูนย์เต็มรูป spec/04 §2 นอกเฟส 0) [DECISION — ย้อนได้ spec/12 §3, 17 พ.ย. 2569]
        key: 'exc',
        perm: ['trips:read'],
        page: 'exc',
        label: 'nav.ops.exc',
        path: '/exceptions',
        stage: 'ST4',
      },
      {
        key: 'so',
        perm: ['orders:read'],
        page: 'so',
        label: 'nav.ops.so',
        path: '/so',
        stage: 'ST3',
      },
      {
        // หน้าใบค้าง (ST3-T07) — ต้นแบบไม่มีเมนูนี้ [DECISION — ย้อนได้ spec/12 §3, PO 16 พ.ย. 2569]
        key: 'hold',
        perm: ['orders:read'],
        page: 'hold',
        label: 'nav.ops.hold',
        path: '/so/hold',
        stage: 'ST3',
      },
      {
        key: 'do',
        perm: ['orders:read'],
        page: 'do',
        label: 'nav.ops.do',
        path: '/do',
        stage: 'ST3',
      },
      {
        key: 'sub',
        feature: 'sub',
        perm: ['trips:read'],
        page: 'sub',
        label: 'nav.ops.sub',
        path: '/sub',
        stage: 'ST3',
      },
    ],
  },
  {
    key: 'acc',
    label: 'nav.acc',
    icon: 'receipt',
    sepBefore: true,
    kids: [
      {
        key: 'bill',
        perm: ['invoices:read'],
        page: 'bill',
        label: 'nav.acc.bill',
        path: '/bill',
        stage: 'ST5',
      },
      {
        key: 'pay',
        perm: ['invoices:read'],
        page: 'pay',
        label: 'nav.acc.pay',
        path: '/pay',
        stage: 'ST5',
      },
      {
        key: 'settle',
        feature: 'settle',
        perm: ['settlements:read'],
        page: 'settle',
        label: 'nav.acc.settle',
        path: '/settle',
        stage: 'ST6',
      },
      {
        // P2D-ST5-T04 เงินเบิกคนขับ (ต้นแบบ v4 kid('adv') ต่อจาก Settlement) — ฟีเจอร์ `settle` (docs/02 แถว "จ่ายรถร่วม/คนขับ … เงินเบิกล่วงหน้า")
        key: 'adv',
        feature: 'settle',
        perm: ['cash-advances:read'],
        page: 'adv',
        label: 'nav.acc.adv',
        path: '/adv',
        stage: 'P2D-ST5',
      },
      {
        // ST8-T12 คิวเชื่อมระบบบัญชี (ต้นแบบแสดงเมื่อเชื่อมระบบบัญชี — ที่นี่ตามแพ็กเกจ `conn` + สิทธิ์อ่านการเชื่อมต่อ;
        // role บัญชีไม่มีสิทธิ์อ่านรายการ connector จึงรู้ไม่ได้ว่าเชื่อมอยู่ไหม) [DECISION spec/12 §3 แถว ST8-T12]
        key: 'erp',
        feature: 'conn',
        perm: ['integrations:read'],
        page: 'erp',
        label: 'nav.acc.erp',
        path: '/erp',
        stage: 'ST8',
      },
    ],
  },
  {
    key: 'fleet',
    label: 'nav.fleet',
    icon: 'car-front',
    sepBefore: true,
    kids: [
      {
        key: 'fveh',
        feature: 'fleet',
        perm: ['master:read'],
        page: 'fveh',
        label: 'nav.fleet.fveh',
        path: '/fleet/vehicles',
        stage: 'ST2',
      },
      {
        // P2D-ST5-T01 ใบสั่งซ่อม (ต้นแบบ vNav kid('wo') — ต่อจากทะเบียนรถ)
        key: 'wo',
        feature: 'fleet',
        perm: ['work-orders:read'],
        page: 'wo',
        label: 'nav.fleet.wo',
        path: '/fleet/work-orders',
        stage: 'P2D-ST5',
      },
      {
        // PLAN §11.1 ปฏิทินซ่อมบำรุง / PM (ต้นแบบ vNav kid('fcal') — ต่อจากใบสั่งซ่อม · LOCK fcal: 'fleet')
        key: 'fcal',
        feature: 'fleet',
        perm: ['work-orders:read'],
        page: 'fcal',
        label: 'nav.fleet.fcal',
        path: '/fleet/maintenance',
        stage: 'P2-FLEET',
      },
      {
        // P2D-ST5-T06 น้ำมันและค่าใช้จ่าย (ต้นแบบ v4 kid('fuel') ระหว่างทะเบียนรถกับเอกสารรถ)
        key: 'fuel',
        feature: 'fleet',
        perm: ['fuel-logs:read'],
        page: 'fuel',
        label: 'nav.fleet.fuel',
        path: '/fleet/fuel',
        stage: 'P2D-ST5',
      },
      {
        key: 'fdoc',
        feature: 'fleet',
        perm: ['master:read'],
        page: 'fdoc',
        label: 'nav.fleet.fdoc',
        path: '/fleet/documents',
        stage: 'ST2',
      },
      {
        // P2D-ST7-T01 ผลตรวจรถก่อนออก (ต้นแบบ vNav kid('dvr') — ต่อจากเอกสารรถ ก่อนอุบัติเหตุ; ยางยังไม่มี)
        key: 'dvr',
        feature: 'fleet',
        perm: ['work-orders:read'],
        page: 'dvr',
        label: 'nav.fleet.dvr',
        path: '/fleet/dvir',
        stage: 'P2D-ST7',
      },
      {
        // P2D-ST5-T02 อุบัติเหตุและเคลม (ต้นแบบ vNav kid('acc') — ต่อจากเอกสารรถ; ผลตรวจรถ/ยางยังไม่มี)
        key: 'acc',
        feature: 'fleet',
        perm: ['incidents:read'],
        page: 'acc',
        label: 'nav.fleet.acc',
        path: '/fleet/incidents',
        stage: 'P2D-ST5',
      },
      {
        // P2-FLEET-DSCORE คะแนนการขับขี่ (ต้นแบบ vNav kid('dscore') — หลังอุบัติเหตุ/ใบสั่ง ก่อนอะไหล่/ถังน้ำมัน)
        // ฟีเจอร์ fleetx ตาม spec/06 ("fleet เต็ม") — ต้นแบบ LOCK dscore: 'fleet' [DECISION — lead 5 ธ.ค. 2569 spec/12 §3]
        key: 'dscore',
        feature: 'fleetx',
        perm: ['driving-scores:read'],
        page: 'dscore',
        label: 'nav.fleet.dscore',
        path: '/fleet/driving-score',
        stage: 'P2-FLEET',
      },
      {
        // P2-FLEET-T03 ถังน้ำมันบริษัท (ต้นแบบ vNav kid('tank') — หลังอะไหล่ ก่อนหางพ่วง; ระหว่างทางยังไม่มี = ต่อจากอุบัติเหตุ)
        // ฟีเจอร์แพ็กเกจ fleetx (ต้นแบบ LOCK tank: 'fleetx' — ยาง อะไหล่ ถังน้ำมัน)
        key: 'tank',
        feature: 'fleetx',
        perm: ['fuel-logs:read'],
        page: 'tank',
        label: 'nav.fleet.tank',
        path: '/fleet/fuel-tank',
        stage: 'P2-FLEET',
      },
      {
        key: 'veh',
        perm: ['master:read'],
        page: 'veh',
        label: 'nav.fleet.veh',
        path: '/fleet/drivers',
        stage: 'ST2',
      },
    ],
  },
  {
    key: 'report',
    feature: 'report',
    perm: ['reports.ops:read', 'reports.finance:read'],
    page: 'report',
    label: 'nav.report',
    icon: 'chart-column',
    path: '/reports',
    stage: 'ST9',
    sepBefore: true,
  },
  {
    key: 'master',
    label: 'nav.master',
    icon: 'database',
    kids: [
      {
        key: 'cust',
        perm: ['master:read'],
        page: 'cust',
        label: 'nav.master.cust',
        path: '/master/customers',
        stage: 'ST2',
      },
      {
        key: 'loc',
        perm: ['master:read'],
        page: 'loc',
        label: 'nav.master.loc',
        path: '/master/locations',
        stage: 'ST2',
      },
      // ST2-T09: ต้นแบบไม่มีหน้าเส้นทาง (docs/03 รวม "จุดส่ง+เส้นทาง") → หน้าแยกต่อจากสถานที่ [OPEN spec/12 §3]
      {
        key: 'route',
        perm: ['master:read'],
        page: 'route',
        label: 'nav.master.route',
        path: '/master/routes',
        stage: 'ST2',
      },
      {
        key: 'prod',
        perm: ['master:read'],
        page: 'prod',
        label: 'nav.master.prod',
        path: '/master/products',
        stage: 'ST2',
      },
      {
        key: 'vtype',
        perm: ['master:read'],
        page: 'vtype',
        label: 'nav.master.vtype',
        path: '/master/vehicle-types',
        stage: 'ST2',
      },
      {
        key: 'accsr',
        perm: ['master:read'],
        page: 'accsr',
        label: 'nav.master.accsr',
        path: '/master/accessorials',
        stage: 'ST2',
      },
      {
        // PLAN §11.1 ผู้ขาย / อู่ซ่อม (ต้นแบบ vNav kid('vend') — ระหว่างค่าบริการเสริมกับ Rate card · ไม่ล็อกตามแพ็กเกจ)
        key: 'vend',
        perm: ['master:read'],
        page: 'vend',
        label: 'nav.master.vend',
        path: '/master/vendors',
        stage: 'P2-FLEET',
      },
      {
        key: 'rate',
        perm: ['master:read'],
        page: 'rate',
        label: 'nav.master.rate',
        path: '/master/rate-cards',
        stage: 'ST2',
      },
    ],
  },
  {
    key: 'setg',
    label: 'nav.setg',
    icon: 'settings',
    kids: [
      {
        key: 'settings',
        // ST2-T12: master:read เห็น "ตั้งค่า" เพื่อเข้าหัวข้อ "เหตุผล" — ST9-T08: ทุกผู้ใช้เข้าได้ (หัวข้อ "การแจ้งเตือน" = ค่าของตัวเอง)
        // หัวข้ออื่นกรองสิทธิ์ต่อหัวข้อใน Settings.tsx (ไม่มี perm = ทุกคน)
        page: 'settings',
        label: 'nav.setg.settings',
        path: '/settings',
        stage: 'ST1',
      },
      // ST7-T01: ต้นแบบแสดงเฉพาะผู้ดูแลระบบ/นักพัฒนา (canDev) → สิทธิ์จัดการตั้งค่า (A3 "ตั้งค่า … / API key") + ฟีเจอร์ api ของแพ็กเกจ
      {
        key: 'api',
        perm: ['settings:write'],
        page: 'api',
        label: 'nav.setg.api',
        path: '/settings/api',
        stage: 'ST7',
        feature: 'api',
      },
      // P1-ST3-T03 ต้นแบบ vNav: kid('billing', 'แพ็กเกจและการเรียกเก็บเงิน') ท้ายกลุ่มตั้งค่า · billing.view (spec/01 §8)
      {
        key: 'billing',
        perm: ['billing:read'],
        page: 'billing',
        label: 'nav.setg.billing',
        path: '/billing',
        stage: 'P1-ST3',
      },
    ],
  },
  // หน้าสำหรับทีมพัฒนา — ซ่อนจาก build จริง (staging/production) ตามคำสั่ง PO 4 ธ.ค. 2569 (spec/12 §3)
  {
    key: 'ds',
    page: 'ds',
    label: 'nav.ds',
    icon: 'palette',
    path: '/design-system',
    stage: 'ST0',
    devOnly: true,
  },
];

/** หน้าย่อยที่ไม่อยู่ในเมนู → key ของหน้า (META) + path ของเมนูแม่ (สิทธิ์/แพ็กเกจเดียวกัน) */
export const SUBPAGES: { re: RegExp; page: string; parent: string }[] = [
  { re: /^\/fleet\/vehicles\/[^/]+$/, page: 'fprof', parent: '/fleet/vehicles' },
  // P1-ST3-T03 ปลายทางปุ่มในหน้าโมดูลที่ล็อก = หน้าแพ็กเกจ → กางกลุ่มตั้งค่า + เมนูแพ็กเกจ active
  { re: /^\/settings\/billing$/, page: 'billing', parent: '/billing' },
];
export const parentOf = (pathname: string) =>
  SUBPAGES.find((x) => x.re.test(pathname))?.parent ?? pathname;

/** หา key ของหน้า (META) จาก path */
export function pageOf(pathname: string): string | undefined {
  const subpage = SUBPAGES.find((x) => x.re.test(pathname));
  if (subpage) return subpage.page;
  for (const g of NAV) {
    if (g.path && g.path === pathname) return g.page;
    for (const k of g.kids ?? [])
      if (k.path.split('?')[0] === pathname && g.key !== 'fav') return k.page;
  }
  return undefined;
}

/** scope ที่ได้รับครอบ scope ที่ต้องการไหม — ตรรกะเดียวกับ scopeAllows ใน packages/domain/src/permissions.ts */
export function can(scopes: readonly string[], required: string): boolean {
  if (scopes.includes('*') || scopes.includes(required)) return true;
  return scopes.includes(`${required.split(':')[0]}:*`);
}
export const canAny = (scopes: readonly string[], perm?: string[]) =>
  !perm || perm.some((p) => can(scopes, p));

/** เมนูที่ผู้ใช้เห็นตามสิทธิ์ (PLT-132: ซ่อนที่ UI + API ตอบ 403 — UI ไม่ใช่ด่านเดียว) */
export function navFor(scopes: readonly string[]): NavGroup[] {
  return NAV.filter((g) => (!g.devOnly || import.meta.env.DEV) && canAny(scopes, g.perm))
    .map((g) => (g.kids ? { ...g, kids: g.kids.filter((k) => canAny(scopes, k.perm)) } : g))
    .filter((g) => !g.kids || g.kids.length > 0);
}

/** สิทธิ์ที่ต้องใช้ของ path (ใช้กันเข้าทาง URL ตรง) */
export function permOf(path: string): string[] | undefined {
  const pathname = parentOf(path);
  for (const g of NAV) {
    if (g.path && g.path === pathname) return g.perm;
    for (const k of g.kids ?? []) if (k.path.split('?')[0] === pathname) return k.perm;
  }
  return undefined;
}

/** ฟีเจอร์ของแพ็กเกจที่ path นี้ต้องใช้ (ST1-T18) */
export function featureOf(path: string): string | undefined {
  const pathname = parentOf(path);
  for (const g of NAV) {
    if (g.path && g.path === pathname) return g.feature;
    for (const k of g.kids ?? []) if (k.path.split('?')[0] === pathname) return k.feature;
  }
  return undefined;
}

/**
 * สิทธิ์จัดการแพ็กเกจ (ปุ่ม "อัปเกรด/ซื้อ Add-on" ในหน้าโมดูลที่ล็อก — PLT-076; ปุ่มในหน้าแพ็กเกจ) = `billing.manage`
 * → scope `billing:write` (P1-ST3-T03 — แทน `settings:write` ชั่วคราวของ P1-ST1-T02/T05) ตัวเดียวกับ API (`BILLING_MANAGE_SCOPE`)
 */
export const BILLING_MANAGE = 'billing:write';
/** สิทธิ์ดูหน้าแพ็กเกจและการเรียกเก็บเงิน (`billing.view` — owner, admin, accounting) */
export const BILLING_VIEW = 'billing:read';

/**
 * ฟีเจอร์ที่ไม่รวมในแพ็กเกจ → แสดงเมนูพร้อมไอคอน 🔒 (ไม่ซ่อน — spec/01 PLT-076, ต้นแบบ lockOf)
 * `locks` = `locks` ของ /me (P1-ST1-T02): คิดจากแพ็กเกจ + add-on + override ก่อนตัดตามสถานะ tenant และไม่มีฟีเจอร์พื้นฐานเลย
 * → ฟีเจอร์พื้นฐานไม่ขึ้น 🔒 ทุกกรณี (PLT-077) · tenant ถูกระงับไม่ทำให้ทุกเมนูขึ้น 🔒 (banner สถานะเป็นคนบอก)
 */
export const isLocked = (feature: string | undefined, locks?: Readonly<Record<string, unknown>>) =>
  !!feature && !!locks && Object.prototype.hasOwnProperty.call(locks, feature);
