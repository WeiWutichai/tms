import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { createLogger, PinoNestLogger } from './common/logger';
import { assertNoDevKeys } from './common/crypto';
import { JobQueue } from './jobs/job-queue.service';
import { installProcessGuards, jobConcurrency, WorkerLoop } from './jobs/worker-loop';
import { EmailDispatcher } from './modules/email/email.service';
import { MessageDispatcher } from './modules/messaging/message-dispatcher';
import { DriverPushDispatcher } from './modules/driver-app/push/driver-push.dispatcher';
import { OutboxDispatcher } from './modules/integration/outbox.dispatcher';
import { OutboxWorkerPool } from './modules/integration/outbox-worker';
import { purgeAuthData } from './auth/maintenance';
import { purgeExpiredIdempotencyKeys } from './http/idempotency-maintenance';
import { signupMaintenance } from './modules/signup/signup.service';
import { companyLookupMaintenance } from './modules/signup/company-lookup/company-lookup.service';
import { PrismaService } from './db/prisma.service';
import { MonitorScheduler } from './modules/monitoring/monitor-scheduler';
import {
  PAYMENT_PULL_CHECK_EVERY_MS,
  PaymentStatusPullService,
} from './modules/erp/payment-status-pull.service';
import {
  AFTER_PUSH_CHECK_EVERY_MS,
  DocumentReconcileService,
  RECONCILE_CHECK_EVERY_MS,
} from './modules/erp/document-reconcile.service';
import { AvailabilityService } from './modules/monitoring/availability.service';
import { WebhookRetentionService } from './modules/webhooks/webhook-retention';
import { RetentionService } from './modules/retention/retention.service';
import { TenantPurgeService } from './modules/tenants/tenant-purge.service';
import {
  CONNECTOR_PULL_EVERY_MS,
  ConnectorPullScheduler,
} from './modules/connectors/connector-pull.scheduler';
import { ConnectorsService, HEALTH_RECHECK_EVERY_MS } from './modules/erp/connectors.service';
import { InboundWebhookService } from './modules/erp/inbound-webhook.service';
import { ExpiryReminderService } from './modules/reminders/expiry-reminder.service';
import { PaymentDueReminderService } from './modules/reminders/payment-due-reminder.service';
import { UnbilledReminderService } from './modules/reminders/unbilled-reminder.service';
import { PmReminderService } from './modules/reminders/pm-reminder.service';
import { InvoiceStatusService } from './modules/invoices/invoice-status.service';
import { DailyDigestService } from './modules/notifications/daily-digest.service';
import { DepreciationService } from './modules/depreciation/depreciation.service';
import { ServiceUntilService } from './modules/tenants/service-until.service';
import { TenantLifecycleService } from './modules/tenants/tenant-lifecycle.service';
import { DunningService } from './modules/platform-invoices/dunning.service';
import { PlanChangeService } from './modules/billing-account/plan-change.service';
import { PlanMigrationService } from './platform/plan-migration.service';
import {
  KPI_SNAPSHOT_CHECK_EVERY_MS,
  PlatformOverviewService,
} from './platform/platform-overview.service';
import {
  USAGE_FINALIZE_EVERY_MS,
  UsageFinalizeService,
} from './modules/usage/usage-finalize.service';
import { QuotaAlertService } from './modules/usage/quota-alert.service';
import { DrivingScoresService } from './modules/driving-scores/driving-scores.service';
import {
  OFFER_TIMEOUT_EVERY_MS,
  SubconTimeoutService,
} from './modules/trips/subcon-timeout.service';
import {
  DRIVER_RESPONSE_TIMEOUT_EVERY_MS,
  DriverResponseTimeoutService,
} from './modules/driver-app/driver-response-timeout.service';

/**
 * Worker process (outbox, webhook, job) — ใช้โค้ดร่วมกับ api (plan/02 T-01)
 * คิวละลูป (review 12 ธ.ค. M3): อีเมล · LINE/SMS · push คนขับ · job (หลาย slot, tenant ละ 1 งาน) · integration outbox (ST7-T03)
 * — งานยาวของคิวหนึ่ง/ของบริษัทหนึ่งไม่ทำให้อีเมลลืมรหัสผ่านหรืองานของบริษัทอื่นรอ
 */
async function main() {
  const log = createLogger();
  // review 12 ธ.ค. M1: promise ที่ reject โดยไม่มีคนรับ = ลง log แล้วทำงานต่อ (ไม่ทิ้งงานที่กำลังทำทั้ง process) ·
  // exception ที่ไม่มีคนรับ = ปิดแบบปกติแล้วออกด้วยรหัส 1 (ปิดไม่จบใน 60 วิ = ออกเลย)
  let exitCode = 0;
  let requestStop: (() => void) | null = null;
  installProcessGuards(log, () => {
    exitCode = 1;
    if (!requestStop) process.exit(1); // ยังบูตไม่เสร็จ — ไม่มีอะไรให้ปิด
    setTimeout(() => process.exit(1), 60_000).unref();
    requestStop();
  });
  assertNoDevKeys(); // R2-M01 นอก dev/test ห้ามใช้กุญแจตัวอย่างของ repo (เหมือน API ตอนบูต)
  const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  ctx.useLogger(new PinoNestLogger(log, ['error', 'warn', 'fatal'])); // ST9-T13 R2 (L-02) — log ของโมดูลออกทาง pino (requestId/tenantId + redact)
  const queue = ctx.get(JobQueue);
  const mail = ctx.get(EmailDispatcher);
  mail.init();
  // ST3-T21 LINE/SMS outbox (ผู้ให้บริการเลือกจาก env ตอนสร้าง context — ตั้งผิด = ล้มตั้งแต่บูต)
  const messages = ctx.get(MessageDispatcher);
  // P2D-ST2-T06 push ถึงแอปคนขับ (FCM HTTP v1 — ไม่ได้ตั้ง = ข้าม/SKIPPED)
  const driverPush = ctx.get(DriverPushDispatcher);
  // ST7-T03 integration outbox (webhook ST7-T04 / ERP push ST7-T16 เสียบเป็น sink)
  const outbox = ctx.get(OutboxDispatcher);
  // ST7-T03 outbox ลูปแยก (sink ช้าไม่ขวางอีเมล/job) — ส่งพร้อมกัน OUTBOX_CONCURRENCY (ค่าเริ่ม 4)
  const outboxPool = new OutboxWorkerPool(outbox, {
    concurrency: Number(process.env.OUTBOX_CONCURRENCY) || 4,
  });
  outboxPool.start();
  // คิวละลูป: อีเมล (ลิงก์ลืมรหัสผ่านอายุ 30 นาที — ST1-T03) / LINE-SMS / push ไม่รอ job · job รันพร้อมกัน JOB_CONCURRENCY (ค่าเริ่ม 3)
  // โดย tenant เดียวกันรันได้ทีละงาน (JobQueue.claim) — บริษัทเดียวกินทุก slot ไม่ได้
  const onLoopError = (e: unknown) => log.error(e);
  const mailLoop = new WorkerLoop('email', () => mail.runOnce(), { onError: onLoopError });
  const messageLoop = new WorkerLoop('message', () => messages.runOnce(), {
    onError: onLoopError,
  });
  const pushLoop = new WorkerLoop('driver-push', () => driverPush.runOnce(), {
    onError: onLoopError,
  });
  // จำนวน slot ไม่เกินครึ่งของ connection pool (job 1 งานถือ connection 1 ตัวตลอด transaction — ที่เหลือให้ outbox/อีเมล/งานรายรอบ)
  const jobSlots = jobConcurrency(process.env.JOB_CONCURRENCY, process.env.APP_DATABASE_URL);
  if (jobSlots.clamped)
    log.warn(
      jobSlots,
      'JOB_CONCURRENCY ลดลงตามขนาด connection pool (ตั้ง connection_limit ใน APP_DATABASE_URL เพื่อเพิ่ม)',
    );
  const jobLoop = new WorkerLoop('job', () => queue.runOnce(), {
    concurrency: jobSlots.slots,
    onError: onLoopError,
  });
  const loops = [mailLoop, messageLoop, pushLoop, jobLoop];
  // SIGTERM: หยุดหยิบงานทุกคิวทันที → รอรายการที่กำลังทำไม่เกิน WORKER_SHUTDOWN_GRACE_MS (ค่าเริ่ม 25 วิ — ต้องสั้นกว่า
  // stop_grace_period ของ container) → job ที่ยังไม่จบคืนเป็น PENDING · outbox: รอไม่เกิน OUTBOX_SHUTDOWN_GRACE_MS (ค่าเริ่ม 8 วิ) → คืนที่ค้าง
  const graceMs = Number(process.env.WORKER_SHUTDOWN_GRACE_MS) || 25_000;
  let outboxStopped: Promise<number> | undefined;
  let loopsStopped: Promise<boolean[]> | undefined;
  const stopRequested = new Promise<void>((r) => (requestStop = r));
  const shutdown = () => {
    outboxStopped ??= outboxPool
      .stop(Number(process.env.OUTBOX_SHUTDOWN_GRACE_MS) || 8000)
      .catch((e) => (log.error(e), 0));
    loopsStopped ??= Promise.all(loops.map((l) => l.stop(graceMs)));
    requestStop?.();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  log.info('worker started');
  // งานบำรุงรักษารายวัน — รันตอนเริ่มและทุก 24 ชม.
  const prisma = ctx.get(PrismaService);
  // ST7-T05 ประวัติการส่ง webhook เก็บ 30 วัน + คำสั่งที่พักเพราะบริษัทถูกระงับเกิน 30 วันทิ้ง (INT-109)
  const webhookRetention = ctx.get(WebhookRetentionService);
  const connectors = ctx.get(ConnectorsService);
  // ST7-T22 webhook ขาเข้า: ล้าง payload เกิน 30 วัน (แถว ledger ไม่ลบ — archive หลัง 24 เดือน = [OPEN — PO])
  const inbound = ctx.get(InboundWebhookService);
  // ST9-T19 heartbeat ทุก 30 วิ + self-probe / ประเมิน alert ทุก 1 นาที (MONITOR=off ปิด)
  const monitor = ctx.get(MonitorScheduler);
  monitor.startWorker();
  const availability = ctx.get(AvailabilityService);
  // ST9-T14 ระยะเก็บต่อ tenant (docs/04 J): audit log / ประวัติ login / GPS / ไฟล์ POD / ไฟล์ส่งออก 7 วัน
  const retention = ctx.get(RetentionService);
  // P1-ST3-T07 ลบข้อมูล tenant ที่ยกเลิกครบระยะเก็บ — ปิดอยู่ (retention.purgeEnabled=false, R-12): นับอย่างเดียว ไม่ลบ
  const tenantPurge = ctx.get(TenantPurgeService);
  const daily = () =>
    Promise.all([
      // ST9-T19 heartbeat เก่า 1 วัน · probe 400 วัน · ตัวนับคำขอ 35 วัน
      availability
        .purge()
        .then((r) => log.info({ monitoring: r }, 'monitoring retention'))
        .catch((e) => log.error(e)),
      inbound
        .purge()
        .then((r) => log.info({ inbound: r }, 'inbound webhook retention'))
        .catch((e) => log.error(e)),
      retention
        .run()
        .then((r) => log.info({ retention: r }, 'retention'))
        .catch((e) => log.error(e)),
      tenantPurge
        .run()
        .then((r) => r.due && log.info({ tenantPurge: r }, 'tenant purge'))
        .catch((e) => log.error(e)),
      purgeAuthData(prisma.platform)
        .then((r) => log.info({ purged: r }, 'auth maintenance'))
        .catch((e) => log.error(e)),
      // M5 (review 12 ธ.ค. 2569) แถว idempotency_key ที่หมดอายุเกิน 1 วัน — ลบเป็นชุด
      purgeExpiredIdempotencyKeys(prisma.platform)
        .then((r) => r.deleted && log.info({ idempotency: r }, 'idempotency keys purged'))
        .catch((e) => log.error(e)),
      // P1-ST2-T03 การสมัครไม่เคลื่อน 7 วัน → abandoned · 30 วัน → ลบข้อมูลส่วนบุคคล (spec/01 §2 ข้อ 6)
      signupMaintenance(prisma.platform)
        .then((r) => log.info({ signup: r }, 'signup maintenance'))
        .catch((e) => log.error(e)),
      // P1-ST2-T04 raw response ของการค้นข้อมูลบริษัทเก็บ 90 วัน (PLT-023)
      companyLookupMaintenance(prisma.platform)
        .then((r) => log.info({ companyLookup: r }, 'company lookup maintenance'))
        .catch((e) => log.error(e)),
      // ST7-T10 งานที่ client สั่ง (bulk/นำเข้า) เก็บ 7 วันหลังจบ (docs/04 G1)
      queue
        .purgeExpired()
        .then((n) => n && log.info({ jobs: n }, 'public jobs purged'))
        .catch((e) => log.error(e)),
      webhookRetention
        .purge()
        .then((r) => log.info({ webhook: r }, 'webhook retention'))
        .catch((e) => log.error(e)),
      // ST7-T14 หมุน key เข้ารหัส: credential ของ connector ที่เข้ารหัสด้วย key เก่า → เข้ารหัสใหม่ด้วย key ปัจจุบัน
      connectors
        .reencryptCredentials()
        .then(
          (r) => r.reencrypted && log.info({ connectors: r }, 'connector credentials re-encrypted'),
        )
        .catch((e) => log.error(e)),
    ]);
  void daily();
  const timer = setInterval(daily, 24 * 60 * 60 * 1000);
  // P1-ST1-T03 วงจรสถานะ tenant: ตรวจทุก 10 นาที — ตั้งแต่ 00:30 เวลาไทยกวาดวันละครั้ง (trial หมด / ค้างชำระ → read_only → suspended → cancelled)
  const lifecycle = ctx.get(TenantLifecycleService);
  // P1-ST3-T09 (PO 29 พ.ย. 2569) เลยวันใช้งานได้ถึง → ระงับ + เข้าระบบไม่ได้: ทุก 10 นาที ก่อนกวาดวงจรสถานะ (trial ที่หมดไปทางหมดอายุก่อน)
  const serviceUntil = ctx.get(ServiceUntilService);
  const scheduleLifecycle = () =>
    serviceUntil
      .expireDue()
      .then((r) => (r.expired || r.failed) && log.info({ serviceExpiry: r }, 'service expiry'))
      .catch((e) => log.error(e))
      .then(() => lifecycle.scheduleDue())
      .then(
        (r) => r && (r.transitions || r.failed) && log.info({ lifecycle: r }, 'tenant lifecycle'),
      )
      .catch((e) => log.error(e));
  void scheduleLifecycle();
  const lifecycleTimer = setInterval(scheduleLifecycle, 10 * 60 * 1000);
  // P1-ST3-T06 เตือนค้างชำระค่าบริการตาราง `dunning.reminderDays`: ตรวจทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทยวันละครั้ง (ครั้งเดียวต่อขั้น — unique)
  const dunning = ctx.get(DunningService);
  const scheduleDunning = () =>
    dunning
      .scheduleDue()
      .then((r) => r && (r.sent || r.failed) && log.info({ dunning: r }, 'dunning reminders'))
      .catch((e) => log.error(e));
  void scheduleDunning();
  const dunningTimer = setInterval(scheduleDunning, 10 * 60 * 1000);
  // P1-ST3-T05 ถึงสิ้นรอบ: ยกเลิกที่ขอไว้ → cancelled · ดาวน์เกรดที่รอ → มีผล · เลื่อนรอบบิล · ทดลองใช้ที่เลือกแพ็กเกจแล้วครบ → active — ทุก 10 นาที
  const planChanges = ctx.get(PlanChangeService);
  const runPlanChanges = () =>
    planChanges
      .applyDue()
      .then(
        (r) => (r.applied || r.failed) && log.info({ planChanges: r }, 'subscription period end'),
      )
      .catch((e) => log.error(e));
  void runPlanChanges();
  const planChangeTimer = setInterval(runPlanChanges, 10 * 60 * 1000);
  // P1-ST4-T03 ย้ายลูกค้าเดิมเมื่อถึงวันมีผล + ใช้ nextPlanVersionId ที่ถึงสิ้นรอบ + ชื่อ/badge ของเวอร์ชันที่เพิ่งมีผล — ทุก 10 นาที
  const planMigrations = ctx.get(PlanMigrationService);
  const runPlanMigrations = () =>
    planMigrations
      .tick()
      .then(
        (r) => (r.executed || r.metaSynced) && log.info({ planMigrations: r }, 'plan migrations'),
      )
      .catch((e) => log.error(e));
  void runPlanMigrations();
  const planMigrationTimer = setInterval(runPlanMigrations, 10 * 60 * 1000);
  // P1-ST4-T01 KPI ภาพรวม Console (PLT-100): snapshot รายชั่วโมง — ตรวจทุก 10 นาที สร้างเมื่อชั่วโมงใหม่เริ่ม (ล้ม = รอบถัดไป)
  const overview = ctx.get(PlatformOverviewService);
  const snapshotKpis = () =>
    overview
      .scheduleDue()
      .then((r) => r && log.info({ kpiSnapshot: r.hour.toISOString() }, 'platform KPI snapshot'))
      .catch((e) => log.error(e));
  void snapshotKpis();
  const kpiTimer = setInterval(snapshotKpis, KPI_SNAPSHOT_CHECK_EVERY_MS);
  // ST2-T18 เตือนต่ออายุ: ตรวจทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทย (docs/04 I) สร้าง job ของวันนี้ให้ tenant ที่ยังไม่มี (ซ้ำได้ ไม่เตือนซ้ำ)
  const reminders = ctx.get(ExpiryReminderService);
  const schedule = () =>
    reminders
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'expiry reminders scheduled'))
      .catch((e) => log.error(e));
  void schedule();
  const reminderTimer = setInterval(schedule, 10 * 60 * 1000);
  // ST9-T08 สรุปรายวัน 08:00: ตรวจทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทย สร้าง job ของวันนี้ (ซ้ำได้ ส่งครั้งเดียวต่อคนต่อวัน)
  const digests = ctx.get(DailyDigestService);
  const scheduleDigest = () =>
    digests
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'daily digest scheduled'))
      .catch((e) => log.error(e));
  void scheduleDigest();
  const digestTimer = setInterval(scheduleDigest, 10 * 60 * 1000);
  // ST5-T18 ใบแจ้งหนี้เกินกำหนด: ตรวจทุก 10 นาที — ตั้งแต่ 00:05 เวลาไทย สร้าง job ของวันนี้ให้ tenant ที่ยังไม่มี (spec/05 BIL-040 · idempotent)
  const invoiceStatus = ctx.get(InvoiceStatusService);
  const scheduleOverdue = () =>
    invoiceStatus
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'invoice overdue scheduled'))
      .catch((e) => log.error(e));
  void scheduleOverdue();
  const overdueTimer = setInterval(scheduleOverdue, 10 * 60 * 1000);
  // ST5-T22 เตือนครบกำหนดชำระ: ตรวจทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทย สร้าง job ของวันนี้ (spec/05 BIL-121 · ไม่เตือนซ้ำ)
  const paymentDue = ctx.get(PaymentDueReminderService);
  const schedulePaymentDue = () =>
    paymentDue
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'payment due reminders scheduled'))
      .catch((e) => log.error(e));
  void schedulePaymentDue();
  const paymentDueTimer = setInterval(schedulePaymentDue, 10 * 60 * 1000);
  // ST9-T06 DO ยังไม่วางบิลเกิน N วัน: ตรวจทุก 10 นาที — ตั้งแต่ 08:00 เวลาไทย สร้าง job ของวันนี้ (แจ้งผู้วางบิลเมื่อมี DO เพิ่งเกินเกณฑ์)
  const unbilled = ctx.get(UnbilledReminderService);
  const scheduleUnbilled = () =>
    unbilled
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'unbilled DO reminders scheduled'))
      .catch((e) => log.error(e));
  void scheduleUnbilled();
  const unbilledTimer = setInterval(scheduleUnbilled, 10 * 60 * 1000);
  // P2 fleet-alerts (spec/06 FLT-064) สรุปครบกำหนดซ่อมบำรุง (PM) รายวัน 08:00 → ผู้เปิดใบสั่งซ่อมได้
  const pmReminders = ctx.get(PmReminderService);
  const schedulePm = () =>
    pmReminders
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'PM due reminders scheduled'))
      .catch((e) => log.error(e));
  void schedulePm();
  const pmTimer = setInterval(schedulePm, 10 * 60 * 1000);
  // ST2-T22 ค่าเสื่อมรายเดือน: ตรวจทุก 10 นาที — ตั้งแต่วันที่ 1 เวลา 02:00 น. ไทย สร้าง job ของเดือนที่เพิ่งปิดให้ tenant ที่ยังไม่มี (ซ้ำได้ ไม่ลงซ้ำ)
  const depreciation = ctx.get(DepreciationService);
  const scheduleDepreciation = () =>
    depreciation
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'depreciation scheduled'))
      .catch((e) => log.error(e));
  void scheduleDepreciation();
  const depreciationTimer = setInterval(scheduleDepreciation, 10 * 60 * 1000);
  // P2-FLEET-DSCORE คะแนนการขับ: ตรวจทุก 10 นาที — ตั้งแต่ 02:00 น. ไทย สร้าง job ของวันนี้ให้ tenant ที่มี fleetx (spec/06 FLT-243 · ซ้ำได้)
  const drivingScores = ctx.get(DrivingScoresService);
  const scheduleDrivingScores = () =>
    drivingScores
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'driving scores scheduled'))
      .catch((e) => log.error(e));
  void scheduleDrivingScores();
  const drivingScoreTimer = setInterval(scheduleDrivingScores, 10 * 60 * 1000);
  // P1-ST1-T06 ปิดยอดรถ active: ตรวจทุก 10 นาที — ตั้งแต่วันที่ 1 เวลา 02:00 น. ไทย ปิดยอดเดือนที่เพิ่งจบให้ tenant ที่ยังไม่ปิด (spec/01 PLT-074 · ซ้ำได้)
  const usageFinalize = ctx.get(UsageFinalizeService);
  const quotaAlerts = ctx.get(QuotaAlertService);
  const scheduleUsageFinalize = () =>
    usageFinalize
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'active vehicle usage finalized'))
      // P1-ST1-T07 ยอดรายวัน (DO / ใบแจ้งหนี้ / snapshot POD-connector-ผู้ใช้) — หลังปิดยอด (เดือนที่ปิดแล้วไม่แตะ)
      .then(() => usageFinalize.rollupDaily())
      // P1-ST1-T08 แจ้งผู้ดูแลเมื่อรถ active ถึง 80/90/100% ของโควตา (ครั้งเดียวต่อระดับต่อเดือน — PLT-082)
      .then(() => quotaAlerts.scheduleDue())
      .catch((e) => log.error(e));
  void scheduleUsageFinalize();
  const usageFinalizeTimer = setInterval(scheduleUsageFinalize, USAGE_FINALIZE_EVERY_MS);
  // ST3-T24 ข้อเสนองานรถร่วม: ครบ N ชม. ยังไม่ตอบ → แจ้งผู้จัดรถ · ลิงก์หมดอายุ → EXPIRED — ตรวจทุก 1 นาที (spec/03 PLN-154)
  const offerTimeouts = ctx.get(SubconTimeoutService);
  const scheduleOfferTimeouts = () =>
    offerTimeouts
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'offer timeouts scheduled'))
      .catch((e) => log.error(e));
  void scheduleOfferTimeouts();
  const offerTimeoutTimer = setInterval(scheduleOfferTimeouts, OFFER_TIMEOUT_EVERY_MS);
  // P2D-ST6-T03 คนขับไม่ตอบรับงานภายใน 30 นาที (ค่าตั้ง requireAcceptance) → แจ้งผู้จ่ายงานครั้งเดียว — ตรวจทุก 1 นาที
  const responseTimeouts = ctx.get(DriverResponseTimeoutService);
  const scheduleResponseTimeouts = () =>
    responseTimeouts
      .scheduleDue()
      .then((n) => n && log.info({ tenants: n }, 'driver response timeouts scheduled'))
      .catch((e) => log.error(e));
  void scheduleResponseTimeouts();
  const responseTimeoutTimer = setInterval(
    scheduleResponseTimeouts,
    DRIVER_RESPONSE_TIMEOUT_EVERY_MS,
  );
  // ST7-T14 ดึง order ผ่าน connector ที่เปิด pullOrders ทุก 5 นาที (docs/01 §6.1) — job ค้างของ connector เดิมไม่สร้างซ้ำ
  const pulls = ctx.get(ConnectorPullScheduler);
  const schedulePulls = () =>
    pulls
      .scheduleDue()
      .then((n) => n && log.info({ connectors: n }, 'connector pulls scheduled'))
      .catch((e) => log.error(e));
  void schedulePulls();
  const pullTimer = setInterval(schedulePulls, CONNECTOR_PULL_EVERY_MS);
  // ST7-T21 ดึงสถานะรับชำระจากระบบบัญชีที่เปิด fetchPaymentStatus: ตรวจทุก 10 นาที — ตั้งแต่ 06:00 เวลาไทย สร้าง job ของวันนี้ต่อ connector (docs/01 §6.1 "scheduler รายวัน")
  const paymentPull = ctx.get(PaymentStatusPullService);
  const schedulePaymentPull = () =>
    paymentPull
      .scheduleDue()
      .then((n) => n && log.info({ connectors: n }, 'payment status pulls scheduled'))
      .catch((e) => log.error(e));
  void schedulePaymentPull();
  const paymentPullTimer = setInterval(schedulePaymentPull, PAYMENT_PULL_CHECK_EVERY_MS);
  // ST8-T11 reconcile เอกสารกับระบบบัญชี (docs/01 §6.5) → คำสั่ง FETCH_DOCUMENT เข้าคิวของ connector:
  // AFTER_PUSH ตรวจทุก 1 นาที (ครบค่าหน่วงของ connector หลังส่งสำเร็จ + อีกครั้ง +60 นาที — PO 24 พ.ย. 2569 #89) ·
  // NIGHTLY ตั้งแต่ 02:00 · PRE_CLOSE วันทำการสุดท้ายของเดือนตั้งแต่ 17:00 (เวลาไทย) ตรวจทุก 5 นาที
  const reconcile = ctx.get(DocumentReconcileService);
  let afterPushBusy = false;
  const scheduleAfterPush = () => {
    if (afterPushBusy) return; // รอบก่อนยังไม่จบ (ไม่ซ้อน)
    afterPushBusy = true;
    reconcile
      .scheduleAfterPush()
      .then((n) => n && log.info({ afterPush: n }, 'after-push reconcile scheduled'))
      .catch((e) => log.error(e))
      .finally(() => (afterPushBusy = false));
  };
  const scheduleReconcile = () =>
    reconcile
      .scheduleRounds()
      .then((n) => n && log.info({ rounds: n }, 'reconcile rounds scheduled'))
      .catch((e) => log.error(e));
  scheduleAfterPush();
  void scheduleReconcile();
  const afterPushTimer = setInterval(scheduleAfterPush, AFTER_PUSH_CHECK_EVERY_MS);
  const reconcileTimer = setInterval(scheduleReconcile, RECONCILE_CHECK_EVERY_MS);
  // ST8-T03 ตรวจซ้ำ connector ที่ปลายทางไม่ตอบ (ACTIVE ล้มต่อเนื่อง ≥ 30 นาที → ERROR) และคืน ERROR(TRANSIENT) → ACTIVE เมื่อกลับมา
  const recheckHealth = () =>
    connectors
      .recheckUnhealthy()
      .then((n) => n && log.info({ connectors: n }, 'connector health rechecked'))
      .catch((e) => log.error(e));
  // ST9-T04 healthCheck ทุก 5 นาทีของ connector ACTIVE ที่ยังปกติ (docs/01 §A.4) — ปลายทางล่มแล้ว dashboard เห็น health แดงแม้ไม่มีคำสั่งส่ง
  const sweepHealth = () =>
    connectors
      .healthSweep()
      .then((n) => n && log.info({ connectors: n }, 'connector health sweep'))
      .catch((e) => log.error(e));
  const healthTimer = setInterval(() => {
    recheckHealth();
    sweepHealth();
  }, HEALTH_RECHECK_EVERY_MS);
  // ตัวเลขคิว outbox ทุก 5 นาที ลง log (ST9-T19: metrics/alert อ่านจากฐานโดยตรง — /v1/metrics, AlertEvaluator)
  const outboxStats = () =>
    outbox
      .stats()
      .then((s) => log.info({ outbox: s }, 'outbox stats'))
      .catch((e) => log.error(e));
  void outboxStats(); // บรรทัดแรกตอนเริ่ม
  const outboxStatsTimer = setInterval(outboxStats, 5 * 60 * 1000);
  for (const l of loops) l.start();
  await stopRequested;
  clearInterval(timer);
  clearInterval(reminderTimer);
  clearInterval(lifecycleTimer);
  clearInterval(dunningTimer);
  clearInterval(planMigrationTimer);
  clearInterval(planChangeTimer);
  clearInterval(kpiTimer);
  clearInterval(digestTimer);
  clearInterval(overdueTimer);
  clearInterval(paymentDueTimer);
  clearInterval(unbilledTimer);
  clearInterval(pmTimer);
  clearInterval(depreciationTimer);
  clearInterval(drivingScoreTimer);
  clearInterval(usageFinalizeTimer);
  clearInterval(offerTimeoutTimer);
  clearInterval(responseTimeoutTimer);
  clearInterval(pullTimer);
  clearInterval(paymentPullTimer);
  clearInterval(reconcileTimer);
  clearInterval(afterPushTimer);
  clearInterval(healthTimer);
  clearInterval(outboxStatsTimer);
  monitor.stop();
  shutdown();
  const drained = await loopsStopped!;
  const released = await outboxStopped!;
  if (released) log.warn({ released }, 'outbox commands released on shutdown');
  const left = loops.filter((_, i) => !drained[i]).map((l) => l.name);
  if (left.length) {
    // รอครบเวลาแล้วยังไม่จบ: job คืนเป็น PENDING (worker ตัวถัดไปหยิบได้ทันที) · อีเมล/ข้อความ/push ที่กำลังส่ง ไม่คืน
    // (คืน = เสี่ยงส่งซ้ำ) ปล่อยให้ lease หมดตามเดิม · แล้วออกเลย — ไม่รอ handler ที่ค้าง
    // (job ที่ครบจำนวนครั้งแล้วไม่คืน — ปิดเป็น FAILED + แจ้งผู้สั่ง)
    const jobs = await queue.releaseInFlight().catch((e) => (log.error(e), null));
    log.warn({ unfinished: left, jobs }, 'worker stopped with work in flight');
    // ออกทันทีหลังคืนงาน (ไม่ปิด context ก่อน) — handler ที่ค้างต้องไม่ทำงานต่อซ้อนกับรอบใหม่ของ worker อื่น
    process.exit(exitCode);
  }
  await ctx.close();
  // งานรายรอบที่ยังค้างคำตอบ (timer ถูกล้างแล้ว) ไม่ควรถือ process ไว้
  process.exit(exitCode);
}

main().catch((e) => {
  createLogger().fatal(e, 'worker failed to start');
  process.exit(1);
});
