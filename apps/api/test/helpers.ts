import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, PrismaClient } from '@prisma/client';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { signDevToken } from '../src/auth/auth.guard';
import { signAccessToken } from '../src/auth/tokens';
import { createApp } from '../src/bootstrap';
import { INVOICE_TEMPLATE_VERSION } from '../src/modules/invoices/invoice.template';
import { ensureSubscription } from '../src/modules/entitlements/subscription';

export const platform = () =>
  new PrismaClient({ datasources: { db: { url: process.env.PLATFORM_DATABASE_URL } } });

/** ข้อมูลอ้างอิงที่มากับ migration (ไม่ใช่ข้อมูลของ tenant) — ห้ามล้าง */
const REFERENCE_TABLES = [
  '_prisma_migrations',
  'plan',
  'plan_entitlement',
  'plan_version',
  'feature',
  // P1-ST4-T04 แคตตาล็อก add-on (seed ใน migration 0208 ตาม docs/02 §3.1)
  'add_on',
];

/** ลบข้อมูลทุกตาราง business (ใช้ role owner เพื่อ TRUNCATE ได้) */
export async function truncateAll(): Promise<void> {
  // กันล้างฐาน dev/production โดยไม่ตั้งใจ — ล้างได้เฉพาะฐานที่ชื่อลงท้าย _test / _e2e / _qa
  const dbName = new URL(process.env.DATABASE_URL ?? 'postgres://x/none').pathname.slice(1);
  if (!/_(test|e2e|qa)$/.test(dbName)) {
    throw new Error(`truncateAll ปฏิเสธฐาน "${dbName}" — ใช้ได้เฉพาะฐาน *_test / *_e2e / *_qa`);
  }
  const owner = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  const tables = await owner.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> ALL(${REFERENCE_TABLES})`;
  if (tables.length) {
    await owner.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`,
    );
  }
  await owner.$disconnect();
}

export async function createTenant(db: PrismaClient, name = `tenant-${randomUUID().slice(0, 8)}`) {
  // P1-ST1-T01: tenant live ต้องมี subscription เมื่อจบ transaction (guard 0177)
  return db.$transaction(async (tx) => {
    const t = await tx.tenant.create({ data: { name } });
    await ensureSubscription(tx, t.id);
    return t;
  });
}

export async function tokenFor(tenantId: string, scope = '*', sub = 'user-test') {
  return signDevToken({ sub, tid: tenantId, scope });
}

export async function bootApp(): Promise<NestExpressApplication> {
  return createApp();
}

/** สร้างเลขผู้เสียภาษีที่ checksum ถูกต้องจาก seed ตัวเลข */
export function validTaxId(seed: number): string {
  const base = String(1_000_000_000_00 + seed)
    .padStart(12, '0')
    .slice(-12);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base[i]) * (13 - i);
  return base + String((11 - (sum % 11)) % 10);
}

/**
 * D-67 (step-up 2FA ขยาย — PO 22 พ.ย. 2569): route ที่เพิ่ม step-up ในรอบนี้ — `api()` แนบ `X-Step-Up` ที่ถูกต้องของผู้เรียก
 * (token ผู้ใช้/dev) ให้อัตโนมัติ เพื่อให้ test เดิมที่ทดสอบเรื่องอื่นของ route เหล่านี้ยังเป็น "ผู้ใช้ที่ยืนยัน 2FA แล้ว"
 * ด่าน step-up เองทดสอบใน `test/step-up-d67.test.ts` (ส่ง `X-Step-Up` ว่างทับ = ไม่ได้ยืนยัน)
 * route step-up เดิม (role/เชิญ/รหัสสำรอง/อนุมัติใบสำคัญจ่าย/ตั้งค่า) **ไม่อยู่ในรายการ** — test ของมันส่ง header เอง
 */
const D67_STEP_UP_ROUTES: [string, RegExp][] = [
  ['POST', /^\/v1\/api-keys(\/[^/?]+\/rotate)?(\?|$)/],
  ['POST', /^\/v1\/webhooks(\/[^/?]+\/rotate-secret)?(\?|$)/],
  ['POST', /^\/v1\/connectors(\/[^/?]+\/inbound-token\/rotate)?(\?|$)/],
  ['PUT', /^\/v1\/connectors\/[^/?]+\/credentials(\?|$)/],
  ['PATCH', /^\/v1\/connectors\/[^/?]+(\?|$)/],
  ['PATCH', /^\/v1\/api-keys\/[^/?]+(\?|$)/],
  ['PATCH', /^\/v1\/webhooks\/[^/?]+(\?|$)/],
  ['POST', /^\/v1\/carriers(\/[^/?]+\/reveal)?(\?|$)/],
  ['PATCH', /^\/v1\/carriers\/[^?]+$/],
  ['PUT', /^\/v1\/carriers\/external\/[^/?]+(\?|$)/],
  ['POST', /^\/v1\/exports(\/tenant)?(\?|$)/],
  ['GET', /^\/v1\/[\w-]+\/export(\?|$)/],
  ['POST', /^\/v1\/invoices\/[^/?]+\/void(\?|$)/],
  ['POST', /^\/v1\/billing-notes\/[^/?]+\/cancel(\?|$)/],
  ['POST', /^\/v1\/imports\/[^/?]+\/commit(\?|$)/],
  // D-77 (PO 23 พ.ย. 2569): Platform Console — token Console ได้ step-up ของ Console (`pur: platform_step_up`)
  ['POST', /^\/v1\/platform\/tenants\/[^/?]+\/connectors(\?|$)/],
  ['PUT', /^\/v1\/platform\/connectors\/[^/?]+\/credentials(\?|$)/],
  // ST9-T13 R2-M02: เข้าใช้งานแทนต้อง step-up ของ Console
  ['POST', /^\/v1\/platform\/tenants\/[^/?]+\/impersonate(\?|$)/],
  // P1-ST3-T02 review S6: ยกเลิกใบแจ้งหนี้ค่าบริการต้อง step-up ของ Console
  ['POST', /^\/v1\/platform\/invoices\/[^/?]+\/void(\?|$)/],
];

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/** step-up token (HS256 แบบเดียวกับ signStepUpToken) แบบ sync — ใช้ใน `api()` */
export function stepUpHeaderFor(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null; // API key `tk_…`
  let claims: { sub?: string; tid?: string; pt?: string; pur?: string; tv?: number };
  try {
    claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const now = Math.floor(Date.now() / 1000);
  let payload: object;
  if (claims.pur === 'platform' && claims.sub && typeof claims.tv === 'number')
    payload = { pur: 'platform_step_up', tv: claims.tv, sub: claims.sub, iat: now, exp: now + 300 };
  else if (!claims.sub || !claims.tid || (claims.pt !== 'dev' && claims.pt !== 'user')) return null;
  else payload = { tid: claims.tid, pur: 'step_up', sub: claims.sub, iat: now, exp: now + 300 };
  const secret = process.env.AUTH_JWT_SECRET ?? process.env.AUTH_DEV_SECRET ?? '';
  const head = b64url(JSON.stringify({ alg: 'HS256' }));
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

export function api(app: NestExpressApplication, token?: string) {
  const server = app.getHttpServer();
  const withAuth = (method: string, url: string, t: request.Test) => {
    if (!token) return t;
    t.set('Authorization', `Bearer ${token}`);
    if (D67_STEP_UP_ROUTES.some(([m, re]) => m === method && re.test(url))) {
      const su = stepUpHeaderFor(token);
      if (su) t.set('X-Step-Up', su);
    }
    return t;
  };
  return {
    get: (url: string) => withAuth('GET', url, request(server).get(url)),
    post: (url: string) => withAuth('POST', url, request(server).post(url)),
    patch: (url: string) => withAuth('PATCH', url, request(server).patch(url)),
    put: (url: string) => withAuth('PUT', url, request(server).put(url)),
    delete: (url: string) => withAuth('DELETE', url, request(server).delete(url)),
  };
}

/**
 * รหัส TOTP ที่ server รับแน่นอนโดยไม่ขึ้นกับจังหวะนาฬิกา (กัน test 2FA flaky — ST2-T11 fix):
 * - ไม่ออกรหัสในช่วง 3 วินาทีสุดท้ายของ time-step (รอข้ามขอบก่อน) → server ซึ่งอ่านนาฬิกาเครื่องเดียวกันอยู่ step เดียวกัน
 * - จำ step ที่ใช้ไปแล้วต่อ secret แล้วออก step ถัดไปเสมอ (server ไม่รับ step ≤ ที่ใช้ล่าสุด — กันใช้รหัสซ้ำ)
 *   แต่ไม่เกิน step ปัจจุบัน + 1 (หน้าต่างที่ server ยอม) — เกินแล้วรอ step ถัดไป
 * ใช้แทน `hotp(secret, currentStep())` / `currentStep() + 1` ที่ขึ้นกับเวลาและลำดับ test
 * ⚠ secret เดียวใช้ได้ 2 รหัสโดยไม่รอ (step ปัจจุบัน + step ถัดไป) — รหัสที่ 3 ภายใน step เดียวกันต้องรอข้าม step
 *   (สูงสุด ~30 วินาที) → test ที่ใช้ ≥ 3 รหัสต่อ secret ต้องตั้ง timeout เกิน 30 วินาที
 */
const usedTotpStep = new Map<string, number>();
export async function freshOtp(secret: string): Promise<string> {
  const { hotp, currentStep, TOTP_PERIOD } = await import('../src/auth/totp');
  const period = TOTP_PERIOD * 1000;
  for (;;) {
    const now = Date.now();
    const step = currentStep(now);
    const msLeft = period - (now % period);
    const next = Math.max(step, (usedTotpStep.get(secret) ?? -Infinity) + 1);
    if (msLeft > 3000 && next <= step + 1) {
      usedTotpStep.set(secret, next);
      return hotp(secret, next);
    }
    await new Promise((r) => setTimeout(r, Math.min(msLeft + 50, 1000)));
  }
}

/**
 * login ผ่าน API จริง (PKCE) และจัดการ 2FA อัตโนมัติ (ST1-T05): role ที่บังคับ 2FA จะถูกตั้ง TOTP ให้ตอน login แรก
 * คืน access token + secret (ถ้าตั้งให้) เพื่อใช้ step-up ต่อ
 */
export async function loginFull(
  app: NestExpressApplication,
  email: string,
  password: string,
  ip: string,
  totp?: { secret?: string },
): Promise<{ access: string; cookie: string; secret?: string }> {
  const { pkceChallenge } = await import('../src/auth/tokens');
  const { randomBytes } = await import('node:crypto');
  const v = randomBytes(32).toString('base64url');
  const srv = app.getHttpServer();
  const r1 = await request(srv)
    .post('/v1/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ email, password, codeChallenge: pkceChallenge(v) });
  let code: string;
  let secret = totp?.secret;
  if (r1.status === 200) code = r1.body.code;
  else if (r1.body.code === 'mfa_enrollment_required') {
    const s = await request(srv).post('/v1/auth/2fa/enroll').send({ mfaToken: r1.body.mfaToken });
    secret = s.body.secret as string;
    const c = await request(srv)
      .post('/v1/auth/2fa/enroll/confirm')
      .send({ mfaToken: r1.body.mfaToken, otp: await freshOtp(secret) });
    if (c.status !== 200) throw new Error(`enroll ${c.status} ${JSON.stringify(c.body)}`);
    code = c.body.code;
  } else if (r1.body.code === 'mfa_required' && secret) {
    const c = await request(srv)
      .post('/v1/auth/2fa/verify')
      .send({ mfaToken: r1.body.mfaToken, otp: await freshOtp(secret) });
    if (c.status !== 200) throw new Error(`verify ${c.status} ${JSON.stringify(c.body)}`);
    code = c.body.code;
  } else throw new Error(`login ${r1.status} ${JSON.stringify(r1.body)}`);
  const r2 = await request(srv)
    .post('/v1/oauth/token')
    .send({ grantType: 'authorization_code', code, codeVerifier: v });
  const cookie = ((r2.headers['set-cookie'] as unknown as string[]) ?? [])[0]?.split(';')[0] ?? '';
  return { access: r2.body.accessToken as string, cookie, secret };
}

/**
 * ทดสอบ: ทำให้บรรทัดต้นทุนที่ตรงเงื่อนไข "อยู่ในใบสำคัญจ่ายแล้ว" ด้วยข้อมูลจริง (ST6-T03 — trigger ระดับ DB บังคับให้
 * `trip_cost.settlement_line_id` ชี้บรรทัดที่ยังใช้ของ cost เดียวกัน และยอดหัวใบ = ยอดบรรทัด) · 1 ใบต่อรถร่วม · คืนจำนวนบรรทัด
 */
export async function settleTripCostsForTest(
  db: PrismaClient,
  where: Prisma.TripCostWhereInput,
  /** ผู้สร้างใบ/บรรทัด (ST6-T07 — อนุมัติต้องรู้ผู้เตรียม) · ไม่ระบุ = ว่าง */
  createdBy: string | null = null,
): Promise<number> {
  return db.$transaction(async (tx) => {
    const costs = await tx.tripCost.findMany({
      where: { ...where, settlementLineId: null },
      orderBy: { id: 'asc' },
    });
    const byCarrier = new Map<string, typeof costs>();
    for (const c of costs) {
      if (!c.carrierId) throw new Error(`trip_cost ${c.id} has no carrier`);
      byCarrier.set(c.carrierId, [...(byCarrier.get(c.carrierId) ?? []), c]);
    }
    for (const [carrierId, cs] of byCarrier) {
      const gross = cs.reduce((a, c) => a.add(c.amount), new Prisma.Decimal(0));
      const s = await tx.carrierSettlement.create({
        data: {
          tenantId: cs[0]!.tenantId,
          carrierId,
          carrierSnapshot: {},
          periodFrom: new Date('2026-11-01T00:00:00Z'),
          periodTo: new Date('2026-11-30T00:00:00Z'),
          grossAmount: gross,
          netPayable: gross,
          createdBy,
        },
      });
      let no = 0;
      for (const c of cs) {
        const l = await tx.settlementLine.create({
          data: {
            tenantId: c.tenantId,
            settlementId: s.id,
            lineNo: ++no,
            lineType: c.costType === 'CARRIER_FEE' ? 'FREIGHT' : 'SURCHARGE',
            tripCostId: c.id,
            tripId: c.tripId,
            description: c.description ?? c.costType,
            amount: c.amount,
            createdBy,
          },
        });
        await tx.tripCost.update({ where: { id: c.id }, data: { settlementLineId: l.id } });
      }
    }
    return costs.length;
  });
}

/**
 * ST5-T09 (migration 0140): ใบที่ไม่ใช่ร่าง/ร่างที่ยกเลิก ต้องมีข้อมูล ณ วันออกครบ (CHECK `invoice_issued_fields_check`) —
 * test ที่ตั้งสถานะใบเองโดยไม่ผ่าน `POST /invoices/{id}/finalize` ใช้ค่านี้
 */
export function issuedTestFields(invoiceNo: string) {
  return {
    invoiceNo,
    issuedAt: new Date(),
    issuedBy: 'test',
    issueDate: new Date('2026-11-20T00:00:00.000Z'),
    dueDate: new Date('2026-12-20T00:00:00.000Z'),
    customerSnapshot: { name: 'ลูกค้าทดสอบ', taxId: null, branchCode: null, address: '' },
    issuerSnapshot: { name: 'ผู้ออกทดสอบ', taxId: null, branchCode: '00000', address: '' },
    printOptions: {
      yearStyle: 'BE',
      whtMinimumAmount: 0,
      templateVersion: INVOICE_TEMPLATE_VERSION,
    },
  };
}

/**
 * P1-ST3-T03 ใบค่าบริการ TMS ของ tenant (`platform_invoice` ที่ฝ่ายการเงินบันทึก — P1-ST3-T02) พร้อม PDF ที่แนบแล้ว
 * เขียนด้วย client platform (BYPASSRLS) แบบที่ Console ทำ · คืน uuid ของใบ
 */
export async function platformInvoiceWithPdf(
  db: PrismaClient,
  tenantId: string,
  n: number,
  over: Partial<Prisma.PlatformInvoiceUncheckedCreateInput> = {},
  pdf = true,
): Promise<string> {
  const { putFileLocked } = await import('../src/pdf/file-store');
  return db.$transaction(async (tx) => {
    const inv = await tx.platformInvoice.create({
      data: {
        tenantId,
        number: `TMS-INV-${n}-${randomUUID().slice(0, 6)}`,
        period: '2026-10',
        description: `ค่าบริการ TMS ต.ค. 2569 · ${n}`,
        issueDate: new Date('2026-11-01T00:00:00Z'),
        dueDate: new Date('2026-11-08T00:00:00Z'),
        subtotal: '1000.00',
        vatAmount: '70.00',
        total: '1070.00',
        ...over,
      },
    });
    if (!pdf) return inv.id;
    const data = Buffer.from(`%PDF-1.4\n% platform invoice ${inv.id}\n%%EOF\n`);
    const f = await putFileLocked(tx, tenantId, data, 'pdf');
    const doc = await tx.storedDocument.create({
      data: {
        tenantId,
        status: 'READY',
        kind: 'PDF',
        mimeType: 'application/pdf',
        sizeBytes: f.size,
        fileKey: f.key,
        sha256: f.sha256,
        filename: `${inv.number}.pdf`,
        entityType: 'platform_invoice',
        entityId: inv.id,
        createdBy: 'platform:test',
      },
    });
    await tx.platformInvoice.update({ where: { id: inv.id }, data: { pdfDocumentId: doc.id } });
    return inv.id;
  });
}

/**
 * P2-ST2-T02 token แอปคนขับ (pt=driver, scope `driver`) สำหรับ test ที่ไม่ได้ทดสอบขั้น login — ไม่ผ่าน endpoint OTP
 * (เส้นทาง auth ของ P2-ST2-T01 เปลี่ยนได้โดยไม่กระทบ test เหล่านี้): สร้าง `driver_device` ที่ยังใช้ได้ + เปิด add-on `driver_app`
 * ให้บริษัท (ครั้งเดียว) แล้วเซ็น access token แบบเดียวกับที่ login ออก · ผู้เรียกต้อง invalidate cache ของ EntitlementService เอง
 */
export async function driverTokenFor(
  db: PrismaClient,
  tenantId: string,
  driverId: string,
  opts: { grantApp?: boolean } = {},
): Promise<{ token: string; deviceId: string }> {
  if (opts.grantApp !== false) {
    const has = await db.tenantEntitlementOverride.findFirst({
      where: { tenantId, featureKey: 'driver_app' },
    });
    if (!has)
      await db.tenantEntitlementOverride.create({
        data: { tenantId, featureKey: 'driver_app', mode: 'grant', reason: 'test add-on' },
      });
  }
  const dev = await db.driverDevice.create({
    data: {
      tenantId,
      driverId,
      deviceId: `inst-${randomUUID()}`,
      platform: 'ANDROID',
      appVersion: '1.0.0',
      refreshTokenHash: createHmac('sha256', 'test').update(randomUUID()).digest('base64url'),
      trustedUntil: new Date(Date.now() + 30 * 86_400_000),
    },
  });
  const token = await signAccessToken({
    sub: driverId,
    tid: tenantId,
    scope: 'driver',
    pt: 'driver',
    dev: dev.id,
  });
  return { token, deviceId: dev.id };
}
