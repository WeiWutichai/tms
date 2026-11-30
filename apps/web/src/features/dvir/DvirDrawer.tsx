import { Badge, Drawer, DrawerFooterButtons, EmptyState, Icon, statusOf } from '@tms/ui';
import { formatDate, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useMe } from '../../shell/AppShell';
import { KvSection } from '../erp/ErpDrawer';
import { HistoryTab } from '../master/HistoryTab';
import { openDocFile } from '../vehicles/useVehicleDocs';
import { vehPlate } from '../vehicles/useVehicles';
import { resKey, type DvirReport, type DvrRes } from './useDvir';

/** เวลา HH:mm (ต้นแบบ "06:12 น.") */
export const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function DvrBadge({ res }: { res: DvrRes }) {
  const { t } = useI18n();
  const l = t(resKey(res));
  const b = statusOf(l);
  return <Badge label={l} tone={b.tone} icon={b.icon} />;
}

/**
 * drawer ผลตรวจ (ต้นแบบ TMS v4 vPanelG kind `dvr`): หัว "ผลตรวจรถก่อนออก" + ทะเบียน + ป้ายผล · แถบเตือนข้อวิกฤต ·
 * คนขับ · เวลาตรวจ · เลขไมล์เริ่ม · รูปแนบ · ข้อบกพร่องรายข้อ (· วิกฤต) · ใบสั่งซ่อม · แท็บ เอกสารแนบ (รูป) / กิจกรรม
 * footer: เปิดใบสั่งซ่อม (มีข้อบกพร่อง ยังไม่มีใบ) / ดู WO-…
 * - ข้อความเตือน "ระบบห้ามจ่ายงาน…" ของต้นแบบ → ข้อความไม่บล็อก + ปุ่ม "อนุญาตออกรถ" (docs/04 E2 M7 · plan/14 DR-04)
 *   [DECISION — lead 1 ธ.ค. 2569, ย้อนได้ spec/12 §3]
 */
export function DvirDrawer({
  r,
  tab,
  onTab,
  canWrite,
  busy,
  onClose,
  onOpenWo,
  onOverride,
  onWo,
  onVehicle,
}: {
  r: DvirReport;
  tab: string;
  onTab: (k: string) => void;
  canWrite: boolean;
  busy: boolean;
  onClose: () => void;
  onOpenWo: () => void;
  onOverride: () => void;
  onWo: (id: string) => void;
  onVehicle: () => void;
}) {
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const res: DvrRes = r.result === 'FAIL' ? 'FAIL' : 'PASS';
  const has = (a: DvirReport['actions'][number]) => canWrite && r.actions.includes(a);
  const fails = r.items.filter((i) => i.status === 'FAIL');
  const drv =
    r.recordedVia === 'WEB'
      ? t('dvr.byProxy', { d: r.driver.name ?? '—', u: r.recordedBy?.name ?? '—' })
      : (r.driver.name ?? '—');

  const kv: { k: string; v: string }[] = [
    { k: t('dvr.kv.drv'), v: drv },
    {
      k: t('dvr.kv.at'),
      v: `${formatDate(new Date(r.inspectedAt), lang, ys)} ${t('dvr.time', { t: hm(r.inspectedAt) })}`,
    },
    {
      k: t('dvr.kv.odo'),
      v:
        t('dvr.km', { n: r.odometerKm.toLocaleString('th-TH') }) +
        (r.odometerFlag ? ` · ${t(`dvr.odoFlag.${r.odometerFlag}` as MessageKey)}` : ''),
    },
    {
      k: t('dvr.kv.ph'),
      v:
        t('dvr.nPhoto', { n: r.photoCount }) +
        (r.attachmentsPending ? ` · ${t('dvr.pendingPh', { n: r.attachmentsPending })}` : ''),
    },
    ...fails.map((x, n) => ({
      k: t(x.isCritical ? 'dvr.kv.defCrit' : 'dvr.kv.def', { n: n + 1 }),
      v: `${x.label} · ${x.note ?? ''}`,
    })),
    { k: t('dvr.kv.wo'), v: r.workOrder?.woNo ?? t('dvr.noWo') },
    ...(r.overrideReason
      ? [
          {
            k: t('dvr.kv.override'),
            v: t('dvr.overrideBy', {
              r: r.overrideReason,
              u: r.overriddenBy?.name ?? r.driver.name ?? '—',
            }),
          },
        ]
      : []),
  ];

  const warn =
    r.result === 'FAIL' && r.defectsOpen
      ? t(r.overrideReason ? 'dvr.warnOverridden' : 'dvr.warn')
      : '';

  const secondary = [
    ...(r.workOrder
      ? [
          {
            label: t('dvr.act.viewWo', { no: r.workOrder.woNo }),
            onClick: () => onWo(r.workOrder!.id),
          },
        ]
      : []),
    ...(has('override') ? [{ label: t('dvr.act.override'), onClick: onOverride }] : []),
  ];
  const primary = has('open_work_order')
    ? { label: t('dvr.act.openWo'), icon: 'wrench', onClick: onOpenWo, disabled: busy }
    : null;

  const photos = r.items.flatMap((i) => i.photos.map((p) => ({ p, label: i.label })));
  const size = (b: number) =>
    b >= 1024 * 1024
      ? `${(b / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1024))} KB`;

  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('dvr.kind')}
      title={vehPlate(t, r.vehicle)}
      badge={<DvrBadge res={res} />}
      subtitle={[r.driver.name, r.workOrder?.woNo].filter(Boolean).join(' · ') || undefined}
      menu={[{ label: t('wo.act.vehicle'), icon: 'truck', onClick: onVehicle }]}
      tabs={[
        { key: 'sum', label: t('acc.tab.sum') },
        { key: 'docs', label: t('acc.tab.docs') },
        { key: 'log', label: t('acc.tab.log') },
      ]}
      tab={tab}
      onTab={onTab}
      labels={{ close: t('drawer.close'), more: t('drawer.more') }}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <DrawerFooterButtons secondary={secondary} {...(primary ? { primary } : {})} />
        </>
      }
    >
      {tab === 'sum' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          <KvSection items={kv} />
          {warn && (
            <div
              role="alert"
              style={{
                background: '#FCF0DC',
                borderRadius: 8,
                padding: '10px 14px',
                display: 'flex',
                gap: 8,
              }}
            >
              <Icon n="triangle-alert" s={16} style={{ color: '#8F5500', marginTop: 3 }} />
              <span>{warn}</span>
            </div>
          )}
        </div>
      )}
      {tab === 'docs' &&
        (photos.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {photos.map(({ p, label }, n) => (
              <div
                key={p.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 12,
                  border: '1px solid #D9DCD4',
                  borderRadius: 8,
                }}
              >
                <Icon n="image" s={18} style={{ color: '#59606B' }} />
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                  <span className="tms-ellipsis">
                    {p.filename ?? t('dvr.photoN', { n: n + 1 })}
                  </span>
                  <span style={{ fontSize: 12, color: '#3B424C' }}>
                    {t(r.recordedVia === 'APP' ? 'dvr.photoApp' : 'dvr.photoWeb')} · {label} ·{' '}
                    {size(p.bytes)}
                  </span>
                </div>
                <button
                  type="button"
                  className="tms-drawer__iconbtn"
                  title={t('acc.download')}
                  aria-label={t('acc.download')}
                  onClick={() => void openDocFile(p.id)}
                >
                  <Icon n="download" s={18} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState icon="paperclip" title={t('acc.noFiles')} description="" />
        ))}
      {tab === 'log' && (
        <HistoryTab
          path="/v1/dvir-reports/{id}/history"
          id={r.id}
          fieldLabel={(k) => k}
          describe={(h) => {
            const act = h.action.split('.').pop() ?? '';
            return h.entityType === 'dvir_report'
              ? { title: t(`dvr.hist.${act}` as MessageKey), tone: 'ok' as const, icon: 'check' }
              : undefined;
          }}
        />
      )}
    </Drawer>
  );
}
