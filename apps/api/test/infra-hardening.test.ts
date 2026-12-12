import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertJwtSecret } from '../src/auth/tokens';
import { logUnhandledRejections } from '../src/common/logger';
import { assertAppRoleRestricted } from '../src/db/prisma.service';
import {
  IDEMPOTENCY_PURGE_GRACE_MS,
  purgeExpiredIdempotencyKeys,
} from '../src/http/idempotency-maintenance';
import { observe } from '../src/modules/monitoring/alert-evaluator';
import {
  AlertWebhook,
  EVALUATOR_FAILURE_NOTICE_GAP_MS,
} from '../src/modules/monitoring/alert-webhook';
import { migrationState, readyzCacheMs } from '../src/modules/monitoring/availability.service';
import { readBackupStatus, tlsTarget } from '../src/modules/monitoring/backup-status';
import { HttpMetrics } from '../src/modules/monitoring/http-metrics';
import {
  MonitorCollector,
  type MonitorSnapshot,
} from '../src/modules/monitoring/monitor-collector';
import { DEFAULT_RULES, tlsWarnDays } from '../src/modules/monitoring/monitor-config';
import { renderPrometheus } from '../src/modules/monitoring/prometheus';
import { createTenant, platform, truncateAll } from './helpers';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** review 12 ธ.ค. 2569 (06 infra/platform) — M2 M4 M5 H3 L2 L3 L12 ส่วนที่เป็นโค้ดแอป */
describe('infra hardening (review 12 ธ.ค. 2569)', () => {
  const db = platform();
  const appDb = new PrismaClient({ datasources: { db: { url: process.env.APP_DATABASE_URL } } });
  let tenantId: string;

  beforeAll(async () => {
    await truncateAll();
    tenantId = (await createTenant(db)).id;
  });
  afterAll(async () => {
    await Promise.all([db.$disconnect(), appDb.$disconnect()]);
  });

  describe('M5 idempotency_key หมดอายุถูกลบเป็นชุด', () => {
    const NOW = new Date('2026-12-12T05:00:00.000Z');
    async function seed(key: string, expiresAt: Date, body: unknown = { ok: true }) {
      await db.idempotencyKey.create({
        data: {
          tenantId,
          key,
          path: 'POST /v1/sales-orders',
          requestHash: 'h',
          responseStatus: 201,
          responseBody: body as object,
          expiresAt,
        },
      });
    }

    it('ลบเฉพาะแถวที่หมดอายุเกิน 1 วัน · แถวที่ยังใช้ replay ได้/เพิ่งหมดอายุไม่แตะ · วนหลายชุดจนหมด', async () => {
      await db.idempotencyKey.deleteMany({});
      for (let i = 0; i < 7; i++)
        await seed(
          `old-${i}`,
          new Date(NOW.getTime() - IDEMPOTENCY_PURGE_GRACE_MS - (i + 1) * HOUR),
        );
      await seed('just-expired', new Date(NOW.getTime() - HOUR)); // หมดอายุแล้วแต่ยังไม่เกินระยะเผื่อ
      await seed('live', new Date(NOW.getTime() + 12 * HOUR), { price: '1500.00' });
      const r = await purgeExpiredIdempotencyKeys(db, NOW, { batch: 3 });
      expect(r).toEqual({ deleted: 7, more: false });
      const left = await db.idempotencyKey.findMany({ orderBy: { key: 'asc' } });
      expect(left.map((x) => x.key)).toEqual(['just-expired', 'live']);
      expect(left[1]!.responseBody).toEqual({ price: '1500.00' });
      // รันซ้ำ = ไม่มีอะไรให้ลบ
      expect(await purgeExpiredIdempotencyKeys(db, NOW, { batch: 3 })).toEqual({
        deleted: 0,
        more: false,
      });
    });

    it('ถึงเพดานชุดต่อรอบ = หยุด บอกว่ายังเหลือ (รอบถัดไปทำต่อ) · แถวที่ถูกล็อกอยู่ถูกข้าม ไม่รอ', async () => {
      await db.idempotencyKey.deleteMany({});
      for (let i = 0; i < 5; i++)
        await seed(`cap-${i}`, new Date(NOW.getTime() - 3 * DAY - i * HOUR));
      const first = await purgeExpiredIdempotencyKeys(db, NOW, { batch: 2, maxBatches: 2 });
      expect(first).toEqual({ deleted: 4, more: true });
      expect(await db.idempotencyKey.count()).toBe(1);
      // แถวสุดท้ายถูกคำขออื่นล็อก (FOR UPDATE) → SKIP LOCKED: งานรายวันไม่ค้างรอ
      const other = new PrismaClient({
        datasources: { db: { url: process.env.PLATFORM_DATABASE_URL } },
      });
      try {
        await other.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM idempotency_key WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
          expect(await purgeExpiredIdempotencyKeys(db, NOW, { batch: 2 })).toEqual({
            deleted: 0,
            more: false,
          });
        });
      } finally {
        await other.$disconnect();
      }
      expect(await purgeExpiredIdempotencyKeys(db, NOW)).toEqual({ deleted: 1, more: false });
    });
  });

  describe('M2/L12 สถานะ migration ของ readyz', () => {
    const row = (name: string, finished = true, rolledBack = false) => ({
      name,
      finished,
      rolledBack,
    });
    const expected = ['0001_a', '0002_b', '0003_c'];

    it('ครบ = ok · ขาดตัวใดตัวหนึ่ง (แม้เลขต่ำกว่าตัวล่าสุดที่มี) = pending และไม่รับคำขอ', () => {
      expect(
        migrationState(
          expected.map((n) => row(n)),
          expected,
        ),
      ).toEqual({
        migrations: 'ok',
        blocking: false,
      });
      // เดิมเทียบแค่ชื่อสูงสุด: มี 0003 แล้วถือว่าครบ ทั้งที่ 0002 (merge ทีหลัง) ยังไม่ถูกรัน
      expect(migrationState([row('0001_a'), row('0003_c')], expected)).toEqual({
        migrations: 'pending',
        blocking: true,
      });
      // ฐานมี migration ของรุ่นใหม่กว่าโค้ด (หลัง rollback image) = ยังใช้ได้
      expect(
        migrationState(
          [...expected, '0004_d'].map((n) => row(n)),
          expected,
        ).migrations,
      ).toBe('ok');
    });

    it('migration ของรุ่นถัดไปล้ม (แถวค้าง) แต่ชุดของโค้ดนี้ครบ = failed ที่ไม่ขวาง (รุ่นที่รันอยู่ยังให้บริการ)', () => {
      const rows = [...expected.map((n) => row(n)), row('0004_d', false)];
      expect(migrationState(rows, expected)).toEqual({ migrations: 'failed', blocking: false });
      // migration ที่โค้ดนี้ต้องใช้ล้มเอง = pending (ขวาง)
      expect(
        migrationState([row('0001_a'), row('0002_b'), row('0003_c', false)], expected),
      ).toEqual({
        migrations: 'pending',
        blocking: true,
      });
      // resolve --rolled-back แล้วรันใหม่สำเร็จ: แถวเก่า rolled back + แถวใหม่สำเร็จ = ok
      expect(
        migrationState([...expected.map((n) => row(n)), row('0003_c', false, true)], expected),
      ).toEqual({ migrations: 'ok', blocking: false });
      // ไม่รู้ชุดที่โค้ดต้องใช้ + มีแถวค้าง = ขวางไว้ก่อน
      expect(migrationState([row('0001_a', false)], null)).toEqual({
        migrations: 'failed',
        blocking: true,
      });
    });

    it('READYZ_CACHE_MS: ค่าเริ่ม 3000 · 0 = ปิด · ค่าผิดรูป = ค่าเริ่ม · เพดาน 60000', () => {
      expect(readyzCacheMs(undefined)).toBe(3000);
      expect(readyzCacheMs('')).toBe(3000);
      expect(readyzCacheMs('0')).toBe(0);
      expect(readyzCacheMs('500')).toBe(500);
      expect(readyzCacheMs('abc')).toBe(3000);
      expect(readyzCacheMs('-1')).toBe(3000);
      expect(readyzCacheMs('999999')).toBe(60_000);
    });
  });

  describe('L2/L3/L12 ตรวจตอนบูต', () => {
    it('AUTH_JWT_SECRET: นอก dev/test ไม่ตั้ง/สั้น = ไม่ยอมเริ่ม (ไม่ fallback ไป AUTH_DEV_SECRET)', () => {
      const keep = { ...process.env };
      try {
        process.env.NODE_ENV = 'production';
        delete process.env.AUTH_JWT_SECRET;
        process.env.AUTH_DEV_SECRET = 'd'.repeat(40);
        expect(() => assertJwtSecret()).toThrow(/AUTH_JWT_SECRET/);
        process.env.AUTH_JWT_SECRET = 'short';
        expect(() => assertJwtSecret()).toThrow(/AUTH_JWT_SECRET/);
        process.env.AUTH_JWT_SECRET = 's'.repeat(32);
        expect(() => assertJwtSecret()).not.toThrow();
      } finally {
        process.env = keep;
      }
    });

    it('role ของ APP_DATABASE_URL: tms_app ผ่าน · role ที่มี BYPASSRLS = ไม่ยอมเริ่มนอก dev/test (dev เตือน) · ตรวจไม่ได้ = ไม่ยอมเริ่ม', async () => {
      const warn = vi.fn();
      await expect(assertAppRoleRestricted(appDb, false, warn)).resolves.toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
      // platform = BYPASSRLS — ถ้ามีคนชี้ APP_DATABASE_URL มาที่ role นี้ RLS จะไม่ทำงาน
      await expect(assertAppRoleRestricted(db, false, warn)).rejects.toThrow(/BYPASSRLS/);
      await expect(assertAppRoleRestricted(db, true, warn)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      const down = {
        $queryRaw: () => Promise.reject(Object.assign(new Error('x'), { name: 'ConnError' })),
      };
      await expect(assertAppRoleRestricted(down, false, warn)).rejects.toThrow(/ตรวจ role/);
      await expect(assertAppRoleRestricted(down, true, warn)).resolves.toBeUndefined();
    });

    it('unhandledRejection: ลง log ระดับ error พร้อม err (ไม่ปิด process)', () => {
      const handlers: Record<string, (r: unknown) => void> = {};
      const error = vi.fn();
      logUnhandledRejections(
        { error } as never,
        { on: (ev: string, fn: (r: unknown) => void) => ((handlers[ev] = fn), process) } as never,
      );
      handlers.unhandledRejection!(new Error('boom'));
      handlers.unhandledRejection!('text');
      expect(error).toHaveBeenCalledTimes(2);
      expect(error.mock.calls[0]![0].err.message).toBe('boom');
      expect(error.mock.calls[1]![0].err).toBeInstanceOf(Error);
    });
  });

  describe('H3 สถานะ backup / WAL / TLS → ค่าที่กฎ alert ใช้', () => {
    const NOW = new Date('2026-12-12T05:00:00.000Z');
    const sec = (d: Date) => String(Math.floor(d.getTime() / 1000));
    const base: MonitorSnapshot = {
      at: NOW,
      outbox: [],
      webhook: { delivered: 0, failed: 0, exhausted: 0, autoDisabled: 0 },
      jobs: { pending: 0, running: 0, lagSec: 0, failedWindow: 0 },
      email: { pending: 0, lagSec: 0, failedWindow: 0 },
      connectors: [],
      inbound: { stuck: 0, oldestSec: 0 },
      disk: null,
      worker: { newestBeatAgeSec: 5, instances: 1 },
      http: { total: 0, errors: 0 },
      probe: { total: 5, failed: 0 },
    };
    const val = (s: MonitorSnapshot, rule: string) =>
      observe(s, DEFAULT_RULES).find((o) => o.rule === rule)?.value;

    it('readBackupStatus: ไม่ตั้งโฟลเดอร์ = null (ไม่ประเมิน) · marker = อายุเป็นวินาที · ไม่มี/ผิดรูป = null', async () => {
      expect(await readBackupStatus(NOW, undefined)).toBeNull();
      const dir = mkdtempSync(join(tmpdir(), 'tms-bk-'));
      try {
        expect(await readBackupStatus(NOW, dir)).toEqual({
          baseAgeSec: null,
          filesSyncAgeSec: null,
          offsite: 'unknown',
          offsiteAgeSec: null,
          offsiteBaseAgeSec: null,
        });
        writeFileSync(join(dir, 'base_backup_ok'), `${sec(new Date(NOW.getTime() - 2 * HOUR))}\n`);
        writeFileSync(join(dir, 'files_sync_ok'), 'not-a-number\n');
        writeFileSync(join(dir, 'offsite_state'), 'enabled\n');
        writeFileSync(join(dir, 'offsite_ok'), `${sec(new Date(NOW.getTime() - 600_000))}\n`);
        writeFileSync(join(dir, 'offsite_base_ok'), `${sec(new Date(NOW.getTime() - 3 * HOUR))}\n`);
        expect(await readBackupStatus(NOW, dir)).toEqual({
          baseAgeSec: 7200,
          filesSyncAgeSec: null,
          offsite: 'enabled',
          offsiteAgeSec: 600,
          offsiteBaseAgeSec: 10_800,
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('observe: ไม่มีข้อมูล = ไม่มีกฎ backup/WAL/TLS · มี = ค่าตามจริง · off-site ที่ยังไม่ตั้งไม่ถูกประเมิน', () => {
      const none = observe(base, DEFAULT_RULES).map((o) => o.rule);
      for (const r of [
        'backup_base_age',
        'backup_files_sync_age',
        'backup_offsite_age',
        'wal_archive_failing',
        'tls_cert_expiring',
      ])
        expect(none).not.toContain(r);

      const s: MonitorSnapshot = {
        ...base,
        backup: {
          baseAgeSec: 27 * 3600,
          filesSyncAgeSec: null,
          offsite: 'disabled',
          offsiteAgeSec: null,
        },
        walArchive: { failing: true, failedCount: 4, lastArchivedAgeSec: 900 },
        tls: { target: 'app.example.com:443', secondsLeft: 10 * 86_400 },
      };
      expect(val(s, 'backup_base_age')).toBe(27 * 3600);
      expect(val(s, 'backup_base_age')!).toBeGreaterThan(DEFAULT_RULES.backup_base_age.threshold);
      expect(val(s, 'backup_files_sync_age')!).toBeGreaterThan(1e8); // ไม่เคยสำเร็จ = เกินเกณฑ์เสมอ
      expect(val(s, 'backup_offsite_age')).toBeUndefined();
      expect(val(s, 'wal_archive_failing')).toBe(1);
      expect(tlsWarnDays(undefined)).toBe(14);
      expect(val(s, 'tls_cert_expiring')).toBe(1); // เหลือ 10 วัน < 14
      const ok: MonitorSnapshot = {
        ...s,
        backup: { baseAgeSec: 3600, filesSyncAgeSec: 60, offsite: 'enabled', offsiteAgeSec: null },
        walArchive: { failing: false, failedCount: 4, lastArchivedAgeSec: 30 },
        tls: { target: 'app.example.com:443', secondsLeft: 60 * 86_400 },
      };
      expect(val(ok, 'backup_base_age')!).toBeLessThan(DEFAULT_RULES.backup_base_age.threshold);
      expect(val(ok, 'backup_offsite_age')!).toBeGreaterThan(1e8); // ตั้งแล้วแต่ยังไม่เคยส่งสำเร็จ
      // base ส่งแยก: ยังไม่เคยจบ = ยังไม่ประเมิน · จบแล้วเก่าเกิน 34 ชม. = เกินเกณฑ์ (WAL/ไฟล์สดอยู่ก็ตาม)
      expect(val(ok, 'backup_offsite_base_age')).toBeUndefined();
      const lag = {
        ...ok,
        backup: { ...ok.backup!, offsiteAgeSec: 60, offsiteBaseAgeSec: 40 * 3600 },
      };
      expect(val(lag, 'backup_offsite_age')).toBe(60);
      expect(val(lag, 'backup_offsite_base_age')!).toBeGreaterThan(
        DEFAULT_RULES.backup_offsite_base_age.threshold,
      );
      expect(val(ok, 'wal_archive_failing')).toBe(0);
      expect(val(ok, 'tls_cert_expiring')).toBe(0);
      for (const r of [
        'backup_base_age',
        'backup_offsite_age',
        'wal_archive_failing',
        'tls_cert_expiring',
      ] as const)
        expect(DEFAULT_RULES[r].severity).toBe('critical');
    });

    it('metrics: ค่าของ backup / WAL / TLS ออกใน /v1/metrics เมื่อมีข้อมูลเท่านั้น', () => {
      const extra = { availabilityRatio: null, month: '2026-12', alerts: [] };
      const off = renderPrometheus(base, new HttpMetrics(), extra);
      expect(off).not.toContain('tms_backup_age_seconds');
      expect(off).not.toContain('tms_wal_archive_failing');
      const on = renderPrometheus(
        {
          ...base,
          backup: { baseAgeSec: 120, filesSyncAgeSec: null, offsite: 'enabled', offsiteAgeSec: 60 },
          walArchive: { failing: true, failedCount: 4, lastArchivedAgeSec: null },
          tls: { target: 'app.example.com:443', secondsLeft: 864_000 },
        },
        new HttpMetrics(),
        extra,
      );
      expect(on).toContain('tms_backup_age_seconds{kind="base"} 120');
      expect(on).toContain('tms_backup_age_seconds{kind="files_sync"} -1');
      expect(on).toContain('tms_backup_age_seconds{kind="offsite"} 60');
      expect(on).toContain('tms_backup_offsite_enabled 1');
      expect(on).toContain('tms_wal_archive_failing 1');
      expect(on).toContain('tms_wal_archive_failed_total 4');
      expect(on).toContain('tms_wal_last_archived_age_seconds -1');
      expect(on).toContain('tms_tls_cert_expiry_seconds{target="app.example.com:443"} 864000');
    });

    it('tlsTarget: ค่าเริ่ม = host ของ PUBLIC_API_BASE_URL (https, นอก dev) · ตั้งเอง · off · ผิดรูป = ล้มตอนเริ่ม', () => {
      expect(tlsTarget({ PUBLIC_API_BASE_URL: 'https://app.example.com' }, false)).toEqual({
        host: 'app.example.com',
        port: 443,
      });
      expect(tlsTarget({ PUBLIC_API_BASE_URL: 'https://app.example.com' }, true)).toBeNull();
      expect(tlsTarget({ PUBLIC_API_BASE_URL: 'http://app.example.com' }, false)).toBeNull();
      expect(tlsTarget({}, false)).toBeNull();
      expect(tlsTarget({ MONITOR_TLS_TARGET: 'proxy:8443' }, true)).toEqual({
        host: 'proxy',
        port: 8443,
      });
      expect(
        tlsTarget({ MONITOR_TLS_TARGET: 'OFF', PUBLIC_API_BASE_URL: 'https://a.b' }, false),
      ).toBeNull();
      expect(() => tlsTarget({ MONITOR_TLS_TARGET: 'https://x/y' }, false)).toThrow(
        /MONITOR_TLS_TARGET/,
      );
    });

    it('collector: ตรวจใบรับรองซ้ำไม่เกินชั่วโมงละครั้ง (ต่อไม่ได้ = ลองใหม่ใน 5 นาที) · เวลาที่เหลือคิดใหม่ทุกครั้ง · WAL archive ปิด (dev) = ไม่ประเมิน', async () => {
      const c = new MonitorCollector({ platform: db } as never);
      const t = { host: 'app.example.com', port: 443 };
      const exp = new Date(NOW.getTime() + 20 * DAY);
      let probes = 0;
      let answer: Date | null = null;
      c.tlsProbe = async () => (probes++, answer);
      expect(await c.tlsStat(NOW, null)).toBeNull();
      expect(await c.tlsStat(NOW, t)).toBeNull(); // ต่อไม่ได้
      expect(await c.tlsStat(new Date(NOW.getTime() + 60_000), t)).toBeNull();
      expect(probes).toBe(1);
      answer = exp;
      expect(await c.tlsStat(new Date(NOW.getTime() + 301_000), t)).toEqual({
        target: 'app.example.com:443',
        secondsLeft: 20 * 86_400 - 301,
      });
      expect(probes).toBe(2);
      const later = await c.tlsStat(new Date(NOW.getTime() + 301_000 + 30 * 60_000), t);
      expect(later!.secondsLeft).toBe(20 * 86_400 - 301 - 1800);
      expect(probes).toBe(2);
      await c.tlsStat(new Date(NOW.getTime() + 301_000 + HOUR), t);
      expect(probes).toBe(3);
      const snap = await c.collect(new Date());
      expect(snap.walArchive).toBeNull(); // ฐาน dev/test ไม่เปิด archive_mode
      expect(snap.backup).toBeNull(); // ไม่ได้ตั้ง BACKUP_STATUS_DIR
    });
  });

  describe('H3 ช่องทางที่สองของ alert (webhook)', () => {
    const payload = {
      text: '[วิกฤต] ทดสอบ',
      status: 'firing' as const,
      severity: 'critical',
      rule: 'backup_base_age',
      subject: null,
      key: 'backup_base_age',
      value: 100_000,
      threshold: 93_600,
      openedAt: '2026-12-12T05:00:00.000Z',
      resolvedAt: null,
    };
    const withUrl = async (url: string | undefined, fn: () => Promise<void>) => {
      const keep = process.env.MONITOR_ALERT_WEBHOOK_URL;
      if (url === undefined) delete process.env.MONITOR_ALERT_WEBHOOK_URL;
      else process.env.MONITOR_ALERT_WEBHOOK_URL = url;
      try {
        await fn();
      } finally {
        if (keep === undefined) delete process.env.MONITOR_ALERT_WEBHOOK_URL;
        else process.env.MONITOR_ALERT_WEBHOOK_URL = keep;
      }
    };

    it('ไม่ตั้ง = ไม่ส่ง · ต้องเป็น https นอก dev/test · ส่ง JSON (text + content) · ล้มแล้วลองใหม่ ไม่ throw', async () => {
      const w = new AlertWebhook();
      w.retryDelayMs = 1;
      const calls: { url: string; body: Record<string, unknown> }[] = [];
      let fail = 0;
      w.fetcher = (async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        if (fail-- > 0) return new Response('no', { status: 500 });
        return new Response('ok', { status: 200 });
      }) as never;
      await withUrl(undefined, async () => {
        expect(await w.post(payload)).toBe(false);
      });
      expect(w.url({ MONITOR_ALERT_WEBHOOK_URL: 'http://hooks.example.test/x' }, false)).toBeNull();
      expect(w.url({ MONITOR_ALERT_WEBHOOK_URL: 'not a url' }, false)).toBeNull();
      expect(w.url({ MONITOR_ALERT_WEBHOOK_URL: 'https://hooks.example.test/x' }, false)).toBe(
        'https://hooks.example.test/x',
      );
      await withUrl('https://hooks.example.test/x', async () => {
        fail = 2; // 2 ครั้งแรก 500 → ครั้งที่ 3 สำเร็จ
        expect(await w.post(payload)).toBe(true);
        expect(calls).toHaveLength(3);
        expect(calls[2]!.url).toBe('https://hooks.example.test/x');
        expect(calls[2]!.body).toMatchObject({
          text: payload.text,
          content: payload.text,
          status: 'firing',
          rule: 'backup_base_age',
          source: 'tms-monitoring',
        });
        calls.length = 0;
        fail = 99; // ล้มตลอด
        expect(await w.post(payload)).toBe(false);
        expect(calls).toHaveLength(3);
        w.fetcher = (async () => {
          throw new Error('network');
        }) as never;
        expect(await w.post(payload)).toBe(false);
      });
    });

    it('postAll: ส่งพร้อมกัน · webhook ค้างไม่ทำให้รอบประเมินรอเกินเพดานเวลา · เกิน 20 รายการส่งแค่ 20', async () => {
      const w = new AlertWebhook();
      w.attempts = 1;
      let started = 0;
      w.fetcher = (() => (started++, new Promise(() => undefined))) as never; // ไม่ตอบเลย
      await withUrl('https://hooks.example.test/x', async () => {
        const t0 = Date.now();
        await w.postAll(
          Array.from({ length: 25 }, (_, i) => ({ ...payload, key: `k${i}` })),
          150,
        );
        expect(Date.now() - t0).toBeLessThan(2000);
        expect(started).toBe(20);
      });
      await withUrl(undefined, async () => {
        await w.postAll([payload], 50); // ไม่ตั้ง URL = ไม่ทำอะไร
        expect(started).toBe(20);
      });
    });

    it('ตัวประเมินล้ม (ฐานล่ม): แจ้งทันที 1 ครั้ง แล้วไม่ถี่กว่า 15 นาที · ไม่ส่งข้อความ error ดิบ', async () => {
      const w = new AlertWebhook();
      const bodies: Record<string, unknown>[] = [];
      w.fetcher = (async (_u: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response('ok');
      }) as never;
      const err = Object.assign(new Error("Can't reach database server at `postgres:5432`"), {
        name: 'PrismaClientInitializationError',
      });
      await withUrl('https://hooks.example.test/x', async () => {
        const t0 = 1_800_000_000_000;
        expect(await w.evaluatorFailed('worker', err, t0)).toBe(true);
        expect(await w.evaluatorFailed('worker', err, t0 + 60_000)).toBe(false);
        expect(await w.evaluatorFailed('api', err, t0 + EVALUATOR_FAILURE_NOTICE_GAP_MS)).toBe(
          true,
        );
      });
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({
        rule: 'evaluator_failed',
        key: 'evaluator_failed:worker',
        severity: 'critical',
      });
      expect(String(bodies[0]!.text)).toContain('PrismaClientInitializationError');
      expect(String(bodies[0]!.text)).not.toContain('postgres:5432');
      await withUrl(undefined, async () => {
        expect(await w.evaluatorFailed('worker', err, 1_900_000_000_000)).toBe(false);
      });
    });
  });

  describe('M2 migration lint (scripts/lint-migrations.mjs)', () => {
    const script = resolve(__dirname, '../../../scripts/lint-migrations.mjs');
    const run = (dir: string, ...args: string[]) => {
      try {
        const out = execFileSync(process.execPath, [script, '--dir', dir, ...args], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { code: 0, out };
      } catch (e) {
        const x = e as { status: number; stdout: string; stderr: string };
        return { code: x.status, out: `${x.stdout}${x.stderr}` };
      }
    };
    const mk = (files: Record<string, string>) => {
      const dir = mkdtempSync(join(tmpdir(), 'tms-miglint-'));
      for (const [name, sql] of Object.entries(files)) {
        mkdirSync(join(dir, name));
        writeFileSync(join(dir, name, 'migration.sql'), sql);
      }
      return dir;
    };

    it('ชุด migration จริงของ repo ผ่าน (ของเดิมไม่นับ)', () => {
      const r = run(resolve(__dirname, '../prisma/migrations'));
      expect(r.out).toContain('migration lint');
      expect(r.code).toBe(0);
    });

    it('migration ใหม่: คำสั่งทำลายข้อมูล / ล็อกยาวบนตารางเดิม = แดง พร้อมไฟล์:บรรทัดและชื่อกฎ', () => {
      const dir = mk({
        '0010_old': 'DROP TABLE "legacy";\nALTER TABLE "a" DROP COLUMN "x";',
        '0011_new': [
          '-- คำอธิบาย: DROP TABLE ใน comment ไม่นับ',
          'ALTER TABLE "delivery_order" DROP COLUMN "old_note",',
          '  ADD COLUMN "must" TEXT NOT NULL;',
          'ALTER TABLE "delivery_order" ALTER COLUMN "qty" SET DATA TYPE DECIMAL(14,2);',
          'ALTER TABLE "delivery_order" ALTER COLUMN "qty" SET NOT NULL;',
          'CREATE INDEX "delivery_order_customer_idx" ON "delivery_order"("tenant_id", "customer_id");',
          'ALTER TABLE "delivery_order" ADD CONSTRAINT "do_site_fk" FOREIGN KEY ("site_id") REFERENCES "site"("id");',
          'ALTER TABLE "delivery_order" RENAME COLUMN "a" TO "b";',
          'DROP TABLE "old_thing";',
          'TRUNCATE "job";',
          'DELETE FROM "job";',
          "INSERT INTO note (body) VALUES ('DROP TABLE x; TRUNCATE y');",
        ].join('\n'),
      });
      try {
        const r = run(dir, '--baseline', '10');
        expect(r.code).toBe(1);
        for (const rule of [
          'drop-column',
          'add-not-null-no-default',
          'alter-column-type',
          'set-not-null',
          'index-not-concurrent',
          'constraint-validates',
          'rename',
          'drop-table',
          'truncate',
          'delete-without-where',
        ])
          expect(r.out).toContain(`[${rule}]`);
        expect(r.out).toContain('0011_new/migration.sql:2 [drop-column]');
        expect(r.out).not.toContain('0010_old'); // ของเดิมไม่ตรวจ
        expect(r.out.match(/\[drop-table\]/g)).toHaveLength(1); // ใน comment / string ไม่นับ
        expect(r.out).toContain('migration-lint-allow');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('ตารางที่สร้างในไฟล์เดียวกัน (ยังว่าง) ไม่นับ · แบบที่ปลอดภัยผ่าน · DO block ถูกตรวจ แต่เนื้อ function ไม่ถูกตรวจ', () => {
      const ok = mk({
        '0011_new': [
          'CREATE TABLE "new_thing" ("id" UUID NOT NULL, "tenant_id" UUID NOT NULL, CONSTRAINT "new_thing_pkey" PRIMARY KEY ("id"));',
          'CREATE INDEX "new_thing_tenant_idx" ON "new_thing"("tenant_id");',
          'ALTER TABLE "new_thing" ADD CONSTRAINT "new_thing_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;',
          'ALTER TABLE "new_thing" ALTER COLUMN "id" SET NOT NULL;',
          'ALTER TABLE "delivery_order" ADD COLUMN "note" TEXT, ADD COLUMN "flag" BOOLEAN NOT NULL DEFAULT false;',
          'ALTER TABLE "delivery_order" ADD CONSTRAINT "do_x_fk" FOREIGN KEY ("x") REFERENCES "x"("id") NOT VALID;',
          'ALTER TABLE "delivery_order" DROP CONSTRAINT "old_chk", ALTER COLUMN "note" DROP NOT NULL, ALTER COLUMN "note" SET DEFAULT \'\';',
          'CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $fn$ BEGIN DELETE FROM job; TRUNCATE x; RETURN NEW; END $fn$ LANGUAGE plpgsql;',
          'DELETE FROM "job" WHERE "status" = \'DONE\';',
          "SELECT tms_enable_tenant_rls('new_thing');",
        ].join('\n'),
      });
      // CONCURRENTLY: ต้องเป็นคำสั่งเดียวของไฟล์ + ยืนยันว่าจะ deploy ด้วย MIGRATE_LOCK_TIMEOUT=0 (lock_timeout 5s ของ migrate ทำให้ index ค้าง INVALID ได้)
      const cic =
        'CREATE INDEX CONCURRENTLY "do_customer_idx" ON "delivery_order"("tenant_id", "customer_id");';
      const ack =
        '-- migration-lint-allow: concurrent-index — deploy release นี้ด้วย MIGRATE_LOCK_TIMEOUT=0 (จดใน release checklist แล้ว)\n';
      const concurrent = mk({ '0012_idx': ack + cic });
      const cicNoAck = mk({ '0012_idx': cic });
      const cicWithSet = mk({ '0012_idx': `${ack}SET lock_timeout = 0;\n${cic}` });
      const cicWaived = mk({
        '0012_idx': `-- migration-lint-allow: concurrent-index, concurrent-index-not-alone — พยายามยกเว้นกฎที่ยกเว้นไม่ได้\nSET lock_timeout = 0;\n${cic}`,
      });
      const doBlock = mk({
        '0013_do': 'DO $$ BEGIN ALTER TABLE "delivery_order" DROP COLUMN "x"; END $$;',
      });
      try {
        expect(run(ok, '--baseline', '10')).toMatchObject({ code: 0 });
        expect(run(concurrent, '--baseline', '10')).toMatchObject({ code: 0 });
        const na = run(cicNoAck, '--baseline', '10');
        expect(na.code).toBe(1);
        expect(na.out).toContain('[concurrent-index]');
        expect(na.out).toContain('MIGRATE_LOCK_TIMEOUT=0');
        const ws = run(cicWithSet, '--baseline', '10');
        expect(ws.code).toBe(1);
        expect(ws.out).toContain('[concurrent-index-not-alone]');
        const wv = run(cicWaived, '--baseline', '10');
        expect(wv.code).toBe(1);
        expect(wv.out).toContain('ยกเว้นไม่ได้');
        const r = run(doBlock, '--baseline', '10');
        expect(r.code).toBe(1);
        expect(r.out).toContain('[drop-column]');
      } finally {
        for (const d of [ok, concurrent, cicNoAck, cicWithSet, cicWaived, doBlock])
          rmSync(d, { recursive: true, force: true });
      }
    });

    it('ยกเว้นอย่างตั้งใจ: migration-lint-allow ต้องระบุกฎที่มีจริง + เหตุผล · ยกเว้นเฉพาะกฎที่ระบุ', () => {
      const sql = 'ALTER TABLE "a" DROP COLUMN "x";\nCREATE INDEX "a_idx" ON "a"("y");\n';
      const allowed = mk({
        '0011_new': `-- migration-lint-allow: drop-column, index-not-concurrent — ตาราง a เพิ่งเพิ่มใน release นี้ ยังไม่มีข้อมูลและไม่มีโค้ดรุ่นเก่าใช้\n${sql}`,
      });
      const partial = mk({
        '0011_new': `-- migration-lint-allow: drop-column — คอลัมน์ x เลิกใช้ตั้งแต่ release ก่อน\n${sql}`,
      });
      const noReason = mk({ '0011_new': `-- migration-lint-allow: drop-column — \n${sql}` });
      const unknown = mk({
        '0011_new': `-- migration-lint-allow: drop-everything — เหตุผลยาวพอสมควรแล้ว\n${sql}`,
      });
      try {
        expect(run(allowed, '--baseline', '10')).toMatchObject({ code: 0 });
        const p = run(partial, '--baseline', '10');
        expect(p.code).toBe(1);
        expect(p.out).toContain('[index-not-concurrent]');
        expect(p.out).not.toContain('[drop-column]');
        const n = run(noReason, '--baseline', '10');
        expect(n.code).toBe(1);
        expect(n.out).toContain('เหตุผล');
        const u = run(unknown, '--baseline', '10');
        expect(u.code).toBe(1);
        expect(u.out).toContain("ไม่รู้จักกฎ 'drop-everything'");
      } finally {
        for (const d of [allowed, partial, noReason, unknown])
          rmSync(d, { recursive: true, force: true });
      }
    });
  });
});
