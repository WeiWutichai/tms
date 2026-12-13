import { cpus } from 'node:os';

export interface WorkerLoopOptions {
  /** จำนวน slot ที่วนพร้อมกันใน process นี้ (ค่าเริ่ม 1) */
  concurrency?: number;
  /** พักเมื่อไม่มีงาน / รอบที่ล้ม (ms — ค่าเริ่ม 1000) */
  idleMs?: number;
  onError?: (e: unknown) => void;
}

/**
 * ลูปของ worker 1 คิว (review 12 ธ.ค. M3): เรียก `runOnce` (หยิบ + ทำ 1 รายการ, คืน true ถ้ามีงาน) วนไปเรื่อย ๆ
 * แต่ละคิว (อีเมล / LINE-SMS / push / job) มีลูปของตัวเอง → งานยาวของคิวหนึ่งไม่ทำให้คิวอื่นรอ
 * `concurrency` > 1 = หลาย slot เรียก `runOnce` พร้อมกัน — `runOnce` ต้องหยิบแบบ atomic เอง (ทุกคิวหยิบด้วย
 * FOR UPDATE SKIP LOCKED + เลขครั้งเป็น fencing อยู่แล้ว)
 * `stop(graceMs)`: หยุดหยิบงานใหม่ทันที → รอรายการที่กำลังทำไม่เกิน graceMs → คืน true ถ้าจบครบ
 */
export class WorkerLoop {
  private stopping = false;
  private slots: Promise<void>[] = [];
  private readonly wakers = new Set<() => void>();
  private running = 0;

  constructor(
    readonly name: string,
    private readonly runOnce: () => Promise<boolean>,
    private readonly opts: WorkerLoopOptions = {},
  ) {}

  start(): void {
    if (this.slots.length) return;
    const n = Math.max(1, Math.floor(this.opts.concurrency ?? 1));
    this.slots = Array.from({ length: n }, () => this.slot());
  }

  /** จำนวน slot ที่กำลังทำงานอยู่ (อยู่ใน `runOnce`) */
  get active(): number {
    return this.running;
  }

  private async slot(): Promise<void> {
    const idleMs = this.opts.idleMs ?? 1000;
    while (!this.stopping) {
      let worked = false;
      this.running++;
      try {
        worked = await this.runOnce();
      } catch (e) {
        // ล้ม (เช่น ฐานข้อมูลหลุด) = พักแล้วลองใหม่ ไม่วนถี่ และไม่ทำให้ลูปตาย
        try {
          this.opts.onError?.(e);
        } catch {
          /* ตัวรายงานล้มเอง — ลูปต้องอยู่ต่อ */
        }
      } finally {
        this.running--;
      }
      if (!worked && !this.stopping)
        await new Promise<void>((r) => {
          const wake = () => {
            clearTimeout(t);
            this.wakers.delete(wake);
            r();
          };
          const t = setTimeout(wake, idleMs);
          this.wakers.add(wake);
        });
    }
  }

  /** หยุดหยิบงานใหม่ รอที่กำลังทำไม่เกิน graceMs — true = ทุก slot จบแล้ว · false = ยังมีรายการค้าง (ผู้เรียกจัดการ lease เอง) */
  async stop(graceMs = 0): Promise<boolean> {
    this.stopping = true;
    for (const w of [...this.wakers]) w();
    let timer: NodeJS.Timeout | undefined;
    const drained = await Promise.race([
      Promise.all(this.slots).then(() => true),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), Math.max(0, graceMs)))),
    ]);
    clearTimeout(timer);
    return drained;
  }
}

export interface ProcessGuardLogger {
  error: (obj: unknown, msg?: string) => void;
  fatal: (obj: unknown, msg?: string) => void;
}

/**
 * ตัวรับระดับ process ของ worker (review 12 ธ.ค. M1) — Node ≥ 15: promise ที่ reject โดยไม่มีคนรับ = process ตาย
 * - `unhandledRejection`: ลง log แล้ว **ทำงานต่อ** (งานรายรอบตัวเดียวล้ม ไม่ควรทิ้งทุกอย่างที่กำลังทำ)
 * - `uncaughtException`: สถานะของ process เชื่อไม่ได้แล้ว → ลง log แล้วเรียก `onFatal` (ปิดแบบปกติ + ออกด้วยรหัส 1)
 * คืนฟังก์ชันถอดตัวรับ (test)
 */
export function installProcessGuards(
  log: ProcessGuardLogger,
  onFatal: (e: unknown) => void,
  target: NodeJS.Process = process,
): () => void {
  const onRejection = (reason: unknown) => {
    log.error(reason instanceof Error ? reason : { reason }, 'unhandled promise rejection');
  };
  let fatal = false;
  const onException = (err: unknown) => {
    log.fatal(err instanceof Error ? err : { err }, 'uncaught exception — shutting down');
    if (fatal) return;
    fatal = true;
    onFatal(err);
  };
  target.on('unhandledRejection', onRejection);
  target.on('uncaughtException', onException);
  return () => {
    target.off('unhandledRejection', onRejection);
    target.off('uncaughtException', onException);
  };
}

/**
 * จำนวน slot ของ job ที่ใช้จริง (review 12 ธ.ค. รอบ 2 ข้อ 4): ค่าที่ขอ (`JOB_CONCURRENCY`, ค่าเริ่ม 3) แต่ไม่เกินครึ่งของ
 * connection pool ของ client แอป — job 1 งานถือ connection 1 ตัวตลอด transaction; เครื่อง 2 vCPU (pool 5) รัน 3 งานยาวพร้อม outbox
 * 4 slot แล้ว pool หมด (คำขอรอจน timeout) · ขนาด pool = `connection_limit` ใน URL ถ้าตั้ง ไม่งั้นค่าเริ่มของ Prisma (CPU × 2 + 1)
 */
export function jobConcurrency(
  requested: string | undefined,
  databaseUrl: string | undefined,
  cpuCount: number = cpus().length,
): { slots: number; requested: number; pool: number; clamped: boolean } {
  const want = Math.max(1, Math.floor(Number(requested) || 3));
  let limit = NaN;
  try {
    limit = Number(new URL(databaseUrl ?? '').searchParams.get('connection_limit'));
  } catch {
    /* URL อ่านไม่ได้ — ใช้ค่าเริ่มของ Prisma */
  }
  const pool = Number.isInteger(limit) && limit > 0 ? limit : Math.max(1, cpuCount) * 2 + 1;
  const slots = Math.max(1, Math.min(want, Math.floor(pool / 2)));
  return { slots, requested: want, pool, clamped: slots < want };
}
