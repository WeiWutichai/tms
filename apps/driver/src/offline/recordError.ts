import type { useT } from '../i18n';
import { OfflineDisabledError } from './sync';

/** บันทึกลงคิวไม่ได้ → toast: บริษัทปิดการบันทึกออฟไลน์ (ข้อมูลในจอยังอยู่ ต่อเน็ตแล้วกดอีกครั้ง) / เครื่องบันทึกไม่ได้ */
export function sayRecordError(
  say: (m: string, sub?: string) => void,
  t: ReturnType<typeof useT>['t'],
  e: unknown,
): void {
  if (e instanceof OfflineDisabledError)
    say(t('sync.offlineDisabled'), t('sync.offlineDisabledSub'));
  else say(t('job.recordFailed'));
}
