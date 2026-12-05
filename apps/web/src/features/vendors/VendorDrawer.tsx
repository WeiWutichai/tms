import { Badge, Drawer, EmptyState } from '@tms/ui';
import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../../api';
import { formatMoney, useI18n, type T } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { KvSection } from '../erp/ErpDrawer';
import { HistoryTab } from '../master/HistoryTab';
import { woCost } from '../work-orders/WorkOrderDrawer';
import { kindKey, mainKind, type Vendor } from './useVendors';

export function VendorBadge({ v, t }: { v: Vendor; t: T }) {
  return v.status === 'active' ? (
    <Badge label={t('vend.st.active')} tone="ok" icon="check" />
  ) : (
    <Badge label={t('vend.st.inactive')} tone="off" icon="ban" />
  );
}

export const creditText = (t: T, d: number) => (d ? t('vend.days', { n: d }) : t('vend.cash'));
export const repairDaysText = (t: T, d: number | null) =>
  d === null || d === 0 ? '—' : t('vend.days', { n: d.toFixed(1) });
export const scoreText = (t: T, s: number | null) =>
  s === null ? '—' : t('vend.score', { n: s.toFixed(1) });

/**
 * drawer ผู้ขาย (ต้นแบบ TMS v4 vPanelG kind `vend`): หัว "ผู้ขาย · ประเภท" + ชื่อ + ป้าย "ใช้งาน" · แท็บ สรุป / เอกสารแนบ / กิจกรรม ·
 * รหัส · เลขผู้เสียภาษี · ประเภท · เครดิตเทอม · ราคาประจำ · ระยะเวลาซ่อมเฉลี่ย · ยอดซื้อปีนี้ · คะแนน · ใบสั่งซ่อมของอู่นี้ (เลข: งาน · ยอด)
 * เมนู แก้ไข / ปิดใช้ ต้นแบบไม่มี — ประกอบตามหน้าข้อมูลหลักอื่น (ไม่มี hard delete) [DECISION spec/12 §3]
 */
export function VendorDrawer({
  v,
  tab,
  onTab,
  canWrite,
  onClose,
  onEdit,
  onToggle,
  onWo,
}: {
  v: Vendor;
  tab: string;
  onTab: (k: string) => void;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onWo: (id: string) => void;
}) {
  const { t } = useI18n();
  const wos = useQuery({
    queryKey: ['work-orders', 'vendor', v.id],
    queryFn: () =>
      unwrap(
        api.GET('/v1/work-orders', { params: { query: { vendorId: v.id, limit: 20 } as never } }),
      ),
  });
  const kv = [
    { k: t('vend.kv.code'), v: v.code },
    { k: t('vend.kv.tax'), v: v.taxId ?? '—' },
    { k: t('vend.kv.type'), v: v.kinds.map((k) => t(kindKey(k))).join(', ') },
    { k: t('vend.kv.credit'), v: creditText(t, v.creditTermDays) },
    { k: t('vend.kv.price'), v: v.priceNote ?? '—' },
    { k: t('vend.kv.days'), v: repairDaysText(t, v.stats.avgRepairDays) },
    { k: t('vend.kv.buy'), v: formatMoney(v.stats.purchaseYtd) },
    { k: t('vend.kv.score'), v: scoreText(t, v.stats.rating) },
  ];
  const woRows = wos.data?.data ?? [];
  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('vend.kind', { t: t(kindKey(mainKind(v))) })}
      title={v.name}
      badge={<VendorBadge v={v} t={t} />}
      labels={{ close: t('drawer.close'), more: t('drawer.more') }}
      {...(canWrite
        ? {
            menu: [
              { label: t('vend.menu.edit'), icon: 'pencil', onClick: onEdit },
              {
                label: t(v.status === 'active' ? 'vend.menu.off' : 'vend.menu.on'),
                icon: 'ban',
                onClick: onToggle,
              },
            ],
          }
        : {})}
      tabs={[
        { key: 'sum', label: t('acc.tab.sum') },
        { key: 'docs', label: t('acc.tab.docs') },
        { key: 'log', label: t('acc.tab.log') },
      ]}
      tab={tab}
      onTab={onTab}
    >
      {tab === 'sum' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <KvSection items={kv} />
          {woRows.length > 0 && (
            <section className="tms-kv">
              <div className="tms-kv__grid">
                {woRows.map((w) => {
                  const c = woCost(w);
                  return (
                    <div key={w.id} className="tms-kv__item">
                      <button
                        type="button"
                        className="tms-kv__k tms-num"
                        style={{
                          border: 0,
                          background: 'transparent',
                          padding: 0,
                          color: '#2257C4',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                        onClick={() => onWo(w.id)}
                      >
                        {w.woNo}
                      </button>
                      <span className="tms-kv__v" style={{ overflowWrap: 'anywhere' }}>
                        {`${w.symptom} · ${c ? formatMoney(c) : '—'}`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
      {tab === 'docs' && (
        <EmptyState icon="paperclip" title={t('vend.noDocs')} description={t('vend.noDocsDesc')} />
      )}
      {tab === 'log' && (
        <HistoryTab
          path="/v1/vendors/{id}/history"
          id={v.id}
          fieldLabel={(k) => {
            const key = FIELD_KEYS[k];
            return key ? t(key) : k;
          }}
          fieldValue={(k, val) => {
            if (val === null || val === undefined) return undefined;
            if (k === 'kinds' && Array.isArray(val))
              return val.map((x) => t(kindKey(x as Vendor['kinds'][number]))).join(', ');
            if (k === 'status') return t(val === 'active' ? 'vend.st.active' : 'vend.st.inactive');
            return undefined;
          }}
        />
      )}
    </Drawer>
  );
}

const FIELD_KEYS: Record<string, MessageKey> = {
  code: 'vend.kv.code',
  name: 'vend.f.n',
  taxId: 'vend.kv.tax',
  branchCode: 'vend.kv.branch',
  kinds: 'vend.kv.type',
  creditTermDays: 'vend.kv.credit',
  priceNote: 'vend.kv.price',
  status: 'vend.kv.status',
};
