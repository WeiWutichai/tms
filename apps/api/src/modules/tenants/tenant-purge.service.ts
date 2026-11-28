import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../common/clock';
import { PrismaService } from '../../db/prisma.service';
import { readPlatformSetting } from '../../platform/platform-settings.service';

export interface TenantPurgeResult {
  /** ค่าตั้ง `retention.purgeEnabled` ตอนรัน */
  enabled: boolean;
  /** tenant ที่ยกเลิกแล้วและครบ `dataPurgeAt` */
  due: number;
  /** tenant ที่ลบข้อมูลแล้ว — ตอนนี้ 0 เสมอ (R-12) */
  purged: number;
  /** tenant ที่ครบกำหนดแต่ไม่ลบ (เปิดสวิตช์แล้วแต่ขอบเขตการลบยังไม่อนุมัติ — X-06) */
  held: string[];
}

/** ขอบเขตการลบยังไม่ได้รับอนุมัติจากทนาย/นักบัญชี (X-06) — ไม่มีโค้ดลบแถวใด ๆ */
export class PurgeNotApproved extends Error {
  constructor() {
    super('tenant purge scope is not approved (plan/13 R-12, X-06) — nothing is deleted');
    this.name = 'PurgeNotApproved';
  }
}

/**
 * P1-ST3-T07 งานลบข้อมูล tenant ที่ยกเลิกครบระยะเก็บ (docs/02 §4 "soft-delete 90 วัน → purge" · docs/04 J ลบ tenant P1)
 * **ปิดอยู่** — `retention.purgeEnabled = false` (plan/13 R-12 [DECISION — lead 27 พ.ย. 2569, ย้อนได้]: ระมัดระวังสุด = ไม่ลบ
 * จนกว่าทนาย/นักบัญชีตอบว่าลบเอกสารที่ออกเลขแล้วของลูกค้าได้เมื่อไร — ST9-T15 เอกสารเลขแล้วเก็บ ≥ 5 ปี ฐานข้อมูลปฏิเสธ DELETE)
 * - ปิด: นับ tenant ที่ครบกำหนดแล้วจบ (ไม่แตะข้อมูล)
 * - เปิด: ขอบเขตการลบยังไม่ได้กำหนด → ทุก tenant ที่ครบกำหนด = `held` (log error ให้ทีมงานเห็น) ไม่ลบอะไรเช่นกัน
 *   [DECISION — lead 28 พ.ย. 2569, ย้อนได้] เมื่อทนายตอบ: เขียน `purgeTenant` ตามขอบเขตที่อนุมัติ (+ ส่งมอบเอกสารภาษีก่อน — docs/04 J)
 * worker เรียกวันละครั้งพร้อม retention job · role platform (ข้าม tenant)
 */
@Injectable()
export class TenantPurgeService {
  private readonly logger = new Logger('TenantPurge');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async run(now: Date = this.clock.now()): Promise<TenantPurgeResult> {
    const db = this.prisma.platform;
    const enabled = (await readPlatformSetting<boolean>(db, 'retention.purgeEnabled')) === true;
    const due = await db.tenant.findMany({
      where: { status: 'CANCELLED', dataPurgeAt: { lte: now } },
      select: { id: true },
      orderBy: { dataPurgeAt: 'asc' },
    });
    const out: TenantPurgeResult = { enabled, due: due.length, purged: 0, held: [] };
    if (!enabled) {
      if (due.length)
        this.logger.log(
          `tenant purge disabled (retention.purgeEnabled=false, R-12): ${due.length} tenant(s) past retention — nothing deleted`,
        );
      return out;
    }
    for (const t of due) {
      try {
        await this.purgeTenant(t.id);
        out.purged++;
      } catch (e) {
        out.held.push(t.id);
        this.logger.error(`tenant purge held for ${t.id}: ${String(e)}`);
      }
    }
    return out;
  }

  /** ลบข้อมูลของ tenant — ยังไม่มีขอบเขตที่อนุมัติ จึงไม่ลบอะไร (R-12 / X-06) */
  async purgeTenant(_tenantId: string): Promise<void> {
    throw new PurgeNotApproved();
  }
}
