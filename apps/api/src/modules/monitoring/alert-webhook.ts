import { Injectable, Logger } from '@nestjs/common';
import { isLocalEnv } from '../../auth/tokens';

export interface AlertWebhookPayload {
  /** ข้อความพร้อมอ่าน (ภาษาไทย) — ชื่อ field ตรงกับ webhook ขาเข้าของ Slack / Google Chat / Teams workflow */
  text: string;
  status: 'firing' | 'resolved';
  severity: string;
  rule: string;
  subject: string | null;
  key: string;
  value: number | null;
  threshold: number | null;
  openedAt: string | null;
  resolvedAt: string | null;
}

/** จำนวนรายการสูงสุดที่ส่ง webhook ต่อรอบประเมิน */
export const MAX_PER_ROUND = 20;

/** ไม่แจ้ง "ตัวประเมินล้ม" ถี่กว่านี้ (ฐานล่ม = ล้มทุกนาทีจากทั้ง worker และ API) */
export const EVALUATOR_FAILURE_NOTICE_GAP_MS = 15 * 60_000;

/**
 * H3 (review 12 ธ.ค. 2569) ช่องทางที่สองของ alert — POST JSON ไป `MONITOR_ALERT_WEBHOOK_URL` (webhook ขาเข้าของแชตทีม)
 * ไม่ผ่านฐานข้อมูล ไม่ผ่าน SMTP: ใช้ได้แม้ฐานล่ม (แจ้งว่าตัวประเมินอ่านฐานไม่ได้) หรือผู้ให้บริการอีเมลล่ม
 * ไม่ตั้ง = ปิด · ต้องเป็น https (http ได้เฉพาะ dev/test) · ล้ม = ลอง 3 ครั้งแล้ว log — ไม่ทำให้รอบประเมินล้ม
 * ข้อมูลที่ส่ง: ชื่อกฎ/ค่า/เกณฑ์/รหัส sink-connector เท่านั้น (ชุดเดียวกับอีเมล alert) ไม่มีข้อมูลลูกค้า
 */
@Injectable()
export class AlertWebhook {
  private readonly logger = new Logger('Monitoring');
  private lastFailureNoticeAt = 0;
  private warnedBadUrl = false;
  /** test ใส่ตัวส่งจำลองได้ */
  fetcher: typeof fetch = (...a) => fetch(...a);
  attempts = 3;
  retryDelayMs = 1000;

  url(env: NodeJS.ProcessEnv = process.env, local = isLocalEnv()): string | null {
    const raw = env.MONITOR_ALERT_WEBHOOK_URL?.trim();
    if (!raw) return null;
    let ok = false;
    try {
      const u = new URL(raw);
      ok = u.protocol === 'https:' || (local && u.protocol === 'http:');
    } catch {
      ok = false;
    }
    if (!ok) {
      if (!this.warnedBadUrl)
        this.logger.error(
          'MONITOR_ALERT_WEBHOOK_URL ต้องเป็น https:// — ช่องทางที่สองของ alert ปิดอยู่',
        );
      this.warnedBadUrl = true;
      return null;
    }
    return raw;
  }

  /** true = ส่งสำเร็จ · false = ไม่ได้ตั้ง/ส่งไม่สำเร็จ (ไม่ throw) */
  async post(p: AlertWebhookPayload): Promise<boolean> {
    const url = this.url();
    if (!url) return false;
    // `content` = ชื่อ field ของ Discord (ตัวอื่นไม่สน field ที่ไม่รู้จัก)
    const body = JSON.stringify({ ...p, content: p.text, source: 'tms-monitoring' });
    for (let i = 1; i <= this.attempts; i++) {
      try {
        const res = await this.fetcher(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        await res.body?.cancel().catch(() => undefined);
        if (res.status >= 200 && res.status < 300) return true;
        this.logger.warn(`alert webhook ตอบ ${res.status} (ครั้งที่ ${i}/${this.attempts})`);
      } catch (e) {
        this.logger.warn(
          `alert webhook ส่งไม่ได้: ${(e as Error).name} (ครั้งที่ ${i}/${this.attempts})`,
        );
      }
      if (i < this.attempts) await new Promise((r) => setTimeout(r, this.retryDelayMs));
    }
    this.logger.error(`alert webhook ส่งไม่สำเร็จ: ${p.key} (${p.status})`);
    return false;
  }

  /**
   * ส่งหลายรายการพร้อมกัน ภายในเพดานเวลารวม `capMs` (ค่าเริ่ม 20 วิ) และไม่เกิน `MAX_PER_ROUND` รายการต่อรอบ
   * (ที่เหลือลง log — อีเมลยังครบ) · ถึงเพดานแล้วคืนทันที: การส่งที่ค้างจบเองเบื้องหลัง ไม่ throw
   */
  async postAll(payloads: AlertWebhookPayload[], capMs = 20_000): Promise<void> {
    if (!payloads.length || !this.url()) return;
    const batch = payloads.slice(0, MAX_PER_ROUND);
    if (payloads.length > batch.length)
      this.logger.warn(
        `alert webhook: รอบนี้มี ${payloads.length} รายการ ส่ง ${batch.length} รายการแรก (ที่เหลือดูอีเมล / API)`,
      );
    let timer: NodeJS.Timeout | undefined;
    const cap = new Promise<'cap'>((ok) => {
      timer = setTimeout(() => ok('cap'), capMs);
      timer.unref();
    });
    const all = Promise.allSettled(batch.map((p) => this.post(p)));
    if ((await Promise.race([all, cap])) === 'cap')
      this.logger.error(`alert webhook: เกินเพดานเวลา ${capMs} ms — ไม่รอต่อ`);
    clearTimeout(timer);
  }

  /** ตัวประเมิน alert ล้ม (ปกติ = อ่านฐานข้อมูลไม่ได้) — แจ้งไม่ถี่กว่า 15 นาที/ครั้งต่อ process */
  async evaluatorFailed(source: 'worker' | 'api', e: unknown, now = Date.now()): Promise<boolean> {
    if (!this.url()) return false;
    if (now - this.lastFailureNoticeAt < EVALUATOR_FAILURE_NOTICE_GAP_MS) return false;
    this.lastFailureNoticeAt = now;
    // ไม่ส่งข้อความ error ดิบ (อาจมี host/ชื่อฐาน) — ชนิด error พอให้รู้ว่าต้องไปดู log
    const kind = (e as Error)?.name || 'Error';
    return this.post({
      text: `[วิกฤต] ตัวประเมิน alert ของ TMS (${source}) ทำงานไม่ได้ — มักแปลว่าต่อฐานข้อมูลไม่ได้ (${kind}) · ระหว่างนี้ alert ทางอีเมลจะไม่ออก · ดู log ของ ${source} และ runbook §4.6`,
      status: 'firing',
      severity: 'critical',
      rule: 'evaluator_failed',
      subject: source,
      key: `evaluator_failed:${source}`,
      value: null,
      threshold: null,
      openedAt: new Date(now).toISOString(),
      resolvedAt: null,
    });
  }
}
