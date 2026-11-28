import type { MessageKey } from '../i18n/th';

/**
 * ป้ายสถานะบริษัท — statuses + tone ของ design/prototype/plans.js (`T.badge`) · ใช้ทั้งหน้าเลือกบริษัทตอน login (ST1-T01)
 * และเมนูบริษัทหัว sidebar (P1-ST2-T07)
 */
export const TENANT_BADGE: Record<string, { k: MessageKey; c: string; bg: string; i: string }> = {
  pending_verification: {
    k: 'tenantStatus.pending_verification',
    c: '#59606B',
    bg: '#EEF0EC',
    i: 'hourglass',
  },
  trialing: { k: 'tenantStatus.trialing', c: '#2257C4', bg: '#E9F0FA', i: 'flask-conical' },
  active: { k: 'tenantStatus.active', c: '#17733F', bg: '#E7F3EC', i: 'circle-check' },
  past_due: { k: 'tenantStatus.past_due', c: '#8F5500', bg: '#FCF0DC', i: 'circle-alert' },
  read_only: { k: 'tenantStatus.read_only', c: '#8F5500', bg: '#FCF0DC', i: 'eye' },
  suspended: { k: 'tenantStatus.suspended', c: '#B3322A', bg: '#FBE9E7', i: 'ban' },
  cancelled: { k: 'tenantStatus.cancelled', c: '#59606B', bg: '#EEF0EC', i: 'circle-x' },
};
