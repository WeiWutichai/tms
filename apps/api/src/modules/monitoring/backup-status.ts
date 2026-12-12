import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { connect } from 'node:tls';
import { isLocalEnv } from '../../auth/tokens';

/**
 * H3 (review 12 ธ.ค. 2569) สถานะ backup ที่ระบบเฝ้าเองได้ — อ่าน marker ที่ container `backup` เขียน (scripts/backup/lib.sh `mark`)
 * ลง volume `backup-status` ซึ่ง api/worker mount แบบอ่านอย่างเดียวที่ `BACKUP_STATUS_DIR` (แอปไม่เห็นไฟล์ backup ของฐาน — เห็นแค่เวลา)
 * marker = epoch วินาทีบรรทัดเดียว: `base_backup_ok`, `files_sync_ok`, `offsite_ok` (WAL + ไฟล์ ทุก tick), `offsite_base_ok` · `offsite_state` = enabled | disabled
 */
export interface BackupStatus {
  /** วินาทีนับจาก base backup สำเร็จล่าสุด · null = ยังไม่เคยสำเร็จ/อ่านไม่ได้ */
  baseAgeSec: number | null;
  filesSyncAgeSec: number | null;
  /** unknown = container backup ยังไม่เคยรันรอบแรก */
  offsite: 'enabled' | 'disabled' | 'unknown';
  offsiteAgeSec: number | null;
  /** base ชุดล่าสุดส่งออกนอกเครื่องจบเมื่อกี่วินาทีก่อน (ส่งแยกจาก WAL/ไฟล์) · null = ยังไม่เคยจบ */
  offsiteBaseAgeSec?: number | null;
}

async function readMarker(dir: string, name: string): Promise<string | null> {
  try {
    return (await readFile(join(dir, name), 'utf8')).trim();
  } catch {
    return null;
  }
}

/** null = ไม่ได้ตั้ง `BACKUP_STATUS_DIR` (dev / ไม่ได้ใช้ compose ของเรา) → ไม่ประเมินกฎ backup */
export async function readBackupStatus(
  now: Date,
  dir = process.env.BACKUP_STATUS_DIR?.trim(),
): Promise<BackupStatus | null> {
  if (!dir) return null;
  const age = async (name: string) => {
    const v = await readMarker(dir, name);
    if (!v || !/^\d{9,11}$/.test(v)) return null;
    return Math.max(0, Math.round(now.getTime() / 1000 - Number(v)));
  };
  const state = await readMarker(dir, 'offsite_state');
  return {
    baseAgeSec: await age('base_backup_ok'),
    filesSyncAgeSec: await age('files_sync_ok'),
    offsite: state === 'enabled' || state === 'disabled' ? state : 'unknown',
    offsiteAgeSec: await age('offsite_ok'),
    offsiteBaseAgeSec: await age('offsite_base_ok'),
  };
}

export interface TlsTarget {
  host: string;
  port: number;
}

/**
 * ปลายทางที่ตรวจวันหมดอายุใบรับรอง: `MONITOR_TLS_TARGET` (`host[:port]` · `off` = ปิด) — ไม่ตั้ง = host ของ `PUBLIC_API_BASE_URL`
 * เมื่อเป็น https และไม่ใช่เครื่อง dev/test
 */
export function tlsTarget(
  env: NodeJS.ProcessEnv = process.env,
  local = isLocalEnv(),
): TlsTarget | null {
  const raw = env.MONITOR_TLS_TARGET?.trim();
  if (raw) {
    if (raw.toLowerCase() === 'off') return null;
    const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(raw);
    if (!m) throw new Error("MONITOR_TLS_TARGET must be 'host[:port]' or 'off'");
    return { host: m[1]!, port: m[2] ? Number(m[2]) : 443 };
  }
  if (local) return null;
  try {
    const u = new URL(env.PUBLIC_API_BASE_URL ?? '');
    return u.protocol === 'https:' ? { host: u.hostname, port: Number(u.port) || 443 } : null;
  } catch {
    return null;
  }
}

/** วันหมดอายุของใบรับรองที่ปลายทางเสนอ (ไม่ตรวจ chain — ต้องการแค่วันที่) · ต่อไม่ได้/หมดเวลา = null */
export function probeTlsExpiry(t: TlsTarget, timeoutMs = 5000): Promise<Date | null> {
  return new Promise((done) => {
    let settled = false;
    const finish = (v: Date | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      done(v);
    };
    const socket = connect(
      { host: t.host, port: t.port, servername: t.host, rejectUnauthorized: false },
      () => {
        const to = socket.getPeerCertificate()?.valid_to;
        const d = to ? new Date(to) : null;
        finish(d && !Number.isNaN(d.getTime()) ? d : null);
      },
    );
    socket.setTimeout(timeoutMs, () => finish(null));
    socket.on('error', () => finish(null));
  });
}
