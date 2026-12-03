import { Badge, Drawer, DrawerFooterButtons, EmptyState, Icon, statusOf } from '@tms/ui';
import { formatDate, formatMoney, type T, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useNavigate } from 'react-router-dom';
import { useMe } from '../../shell/AppShell';
import { KvSection, Step } from '../erp/ErpDrawer';
import { HistoryTab } from '../master/HistoryTab';
import { openDocFile } from '../vehicles/useVehicleDocs';
import { vehPlate } from '../vehicles/useVehicles';
import { statusKey, typeKey, type WoAction, type WorkOrder } from './useWorkOrders';

/** วันที่ (ต้นแบบ dt()) จากเวลา ISO */
export function useWoDate() {
  const { lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  return (iso: string | null) => (iso ? formatDate(new Date(iso), lang, ys) : '—');
}

/** อู่: ภายใน / ชื่ออู่ภายนอก / ยังไม่ระบุ (ต้นแบบคอลัมน์ "อู่") */
export function shopText(t: T, w: WorkOrder): string | null {
  if (w.workshopType === 'INTERNAL') return t('wo.shop.inside');
  if (w.workshopType === 'EXTERNAL') return w.workshopName;
  return null;
}

/** ค่าใช้จ่ายที่แสดง: ยอดจริง (ปิดงาน) หรือยอดประเมิน */
export const woCost = (w: WorkOrder) => w.totalAmount ?? w.estimatedAmount;

export function WoBadge({ w }: { w: WorkOrder }) {
  const { t } = useI18n();
  const l = t(statusKey(w.status));
  const b = w.status === 'REJECTED' ? { tone: 'err' as const, icon: 'x' } : statusOf(l);
  return <Badge label={l} tone={b.tone} icon={b.icon} />;
}

/** ขั้นของใบ (ต้นแบบ: แจ้งซ่อม · อนุมัติวงเงิน · กำลังซ่อม · ซ่อมเสร็จ · ปิดงาน — ไม่มีวงเงินในเฟสนี้ → "อนุมัติ") */
const STEP_AT: Record<WorkOrder['status'], number> = {
  REPORTED: 1,
  APPROVED: 2,
  IN_PROGRESS: 2,
  DONE: 3,
  CLOSED: 5,
  REJECTED: 1,
  CANCELLED: -1,
};

export interface WoCan {
  write: boolean;
  approve: boolean;
  /** ผู้ใช้ปัจจุบันเป็นผู้แจ้งใบนี้ — อนุมัติเองไม่ได้ (docs/01 §4.6) แต่ไม่อนุมัติได้ตามสิทธิ์ */
  self?: boolean;
}

/**
 * drawer ใบสั่งซ่อม (ต้นแบบ TMS v4 vPanelF kind `wo`): หัว "ใบสั่งซ่อม · {ประเภท}" + เลข + ป้ายสถานะ ·
 * แท็บ รายละเอียด (ข้อมูล · รูปจากคนขับ · ใบเสร็จอู่ (อู่ภายนอก) · สถานะใบสั่งซ่อม) / รูปและใบเสร็จ / บันทึกระบบ ·
 * footer ยอด + ปุ่มตามสถานะ (docs/01 §4.6) · ไม่มีแท็บ "รายการงาน" (ยังไม่มีรายการงาน/อะไหล่ — plan/14 DR-23 "เฉพาะช่องที่มีข้อมูล")
 */
export function WorkOrderDrawer({
  w,
  tab,
  onTab,
  can,
  busy,
  onClose,
  onAct,
  onVehicle,
}: {
  w: WorkOrder;
  tab: string;
  onTab: (k: string) => void;
  can: WoCan;
  busy: boolean;
  onClose: () => void;
  /** ปุ่มที่ต้องถามต่อ (อนุมัติ/ไม่อนุมัติ/ยกเลิก/ส่งกลับ/ปิดงาน) เปิด dialog · เริ่มซ่อม/ซ่อมเสร็จทำทันที */
  onAct: (a: WoAction) => void;
  onVehicle: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const dt = useWoDate();
  const plate = vehPlate(t, w.vehicle);
  const shop = shopText(t, w);
  const cost = woCost(w);
  const open = w.status === 'REPORTED' || w.status === 'APPROVED';
  const external = w.workshopType === 'EXTERNAL';
  const by = w.reportedByDriver?.name ?? w.reportedBy?.name ?? null;
  const has = (a: WoAction) => w.actions.includes(a);

  const kv: { k: string; v: string }[] = [
    { k: t('wo.kv.plate'), v: plate },
    { k: t('wo.kv.type'), v: t(typeKey(w.workType)) },
    { k: t('wo.kv.job'), v: w.symptom },
    { k: t('wo.kv.shop'), v: shop ?? t('wo.noShop') },
    { k: t('wo.kv.in'), v: dt(w.actualInAt) },
    { k: t('wo.kv.out'), v: dt(w.actualOutAt) },
    {
      k: t('wo.kv.odo'),
      v: w.odometerKm === null ? '—' : t('wo.kv.km', { n: w.odometerKm.toLocaleString('th-TH') }),
    },
    { k: t('wo.kv.appr'), v: w.approvedBy?.name ?? '—' },
    ...(w.approvalNote ? [{ k: t('wo.kv.apprNote'), v: w.approvalNote }] : []),
    // ผู้แจ้ง/ช่องทาง (ต้นแบบไม่มีช่องนี้ — ใบจากแอปคนขับต้องรู้ว่าใครแจ้ง) [DECISION spec/12 §3]
    {
      k: t('wo.kv.by'),
      v:
        [by, w.reportedVia ? t(`wo.via.${w.reportedVia}` as MessageKey) : null]
          .filter(Boolean)
          .join(' · ') || '—',
    },
    { k: t('wo.kv.reported'), v: dt(w.reportedAt) },
    // เคสอุบัติเหตุที่ผูก (docs/01 §3.8 `incident_id` — P2D-ST5-T02)
    ...(w.incidentNo ? [{ k: t('wo.kv.acc'), v: w.incidentNo }] : []),
    ...(w.vendorInvoiceNo ? [{ k: t('wo.kv.invNo'), v: w.vendorInvoiceNo }] : []),
    ...(w.rejectReason
      ? [
          {
            k: t('wo.kv.rejNote'),
            v: [w.rejectReason.label, w.rejectReason.note].filter(Boolean).join(' — '),
          },
        ]
      : []),
    ...(w.cancelledReason ? [{ k: t('wo.kv.canNote'), v: w.cancelledReason }] : []),
  ];

  const at = STEP_AT[w.status];
  const ok = t('bill.step.done');
  const wait = t('bill.step.pending');
  const skip = t('bill.step.skip');
  const steps: { title: string; state: string; at?: string | null }[] = [
    { title: t('wo.step.report'), state: ok, at: dt(w.reportedAt) },
    {
      title: t('wo.step.approve'),
      state: w.status === 'REJECTED' ? t('wo.st.REJECTED') : at > 1 ? ok : at === 1 ? wait : skip,
      at: w.approvedAt ? dt(w.approvedAt) : null,
    },
    {
      title: t('wo.step.repair'),
      state: at > 2 ? ok : at === 2 ? wait : skip,
      at: w.actualInAt ? dt(w.actualInAt) : null,
    },
    {
      title: t('wo.step.done'),
      state: at > 3 ? ok : at === 3 ? wait : skip,
      at: w.actualOutAt ? dt(w.actualOutAt) : null,
    },
    {
      title: t('wo.step.close'),
      state: at > 4 ? ok : skip,
      at: w.closedAt ? dt(w.closedAt) : null,
    },
  ];
  if (w.status === 'CANCELLED') {
    // ยกเลิกจาก REPORTED/APPROVED — ขั้นที่ค้างอยู่เป็น "ยกเลิก"
    steps[w.approvedAt ? 2 : 1]!.state = t('wo.st.CANCELLED');
    if (w.approvedAt) steps[1]!.state = ok;
  }

  const secondary: { label: string; onClick: () => void }[] = [];
  let primary: { label: string; icon: string; onClick: () => void; disabled?: boolean } | null =
    null;
  if (w.status === 'REPORTED') {
    if (can.write && has('cancel'))
      secondary.push({ label: t('wo.act.cancel'), onClick: () => onAct('cancel') });
    if (can.approve) {
      secondary.push({ label: t('wo.act.reject'), onClick: () => onAct('reject') });
      if (!can.self)
        primary = {
          label: t('wo.act.approve'),
          icon: 'circle-check',
          onClick: () => onAct('approve'),
        };
    }
  } else if (w.status === 'APPROVED' && can.write) {
    secondary.push({ label: t('wo.act.cancel'), onClick: () => onAct('cancel') });
    primary = { label: t('wo.act.start'), icon: 'wrench', onClick: () => onAct('start') };
  } else if (w.status === 'IN_PROGRESS' && can.write) {
    primary = { label: t('wo.act.complete'), icon: 'check', onClick: () => onAct('complete') };
  } else if (w.status === 'DONE' && can.write) {
    if (external && !w.vendorInvoice)
      secondary.push({ label: t('wo.act.attach'), onClick: () => onAct('close') });
    secondary.push({ label: t('wo.act.rework'), onClick: () => onAct('rework') });
    primary = { label: t('wo.act.close'), icon: 'lock', onClick: () => onAct('close') };
  } else if (!open && !['IN_PROGRESS', 'DONE'].includes(w.status)) {
    secondary.push({ label: t('wo.act.vehicle'), onClick: onVehicle });
  }

  const files = [
    ...w.photos.map((p, i) => ({
      f: p,
      n: p.filename ?? t('wo.photoN', { n: i + 1 }),
      i: 'image',
    })),
    ...(w.vendorInvoice
      ? [
          {
            f: w.vendorInvoice,
            n: w.vendorInvoice.filename ?? w.vendorInvoiceNo ?? '—',
            i: 'receipt',
          },
        ]
      : []),
  ];
  const size = (b: number) =>
    b >= 1024 * 1024
      ? `${(b / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1024))} KB`;
  const ext = (m: string) => (m === 'application/pdf' ? 'PDF' : m.split('/')[1]!.toUpperCase());

  return (
    <Drawer
      open
      onClose={onClose}
      kind={t('wo.kind', { type: t(typeKey(w.workType)) })}
      title={w.woNo}
      badge={<WoBadge w={w} />}
      subtitle={shop ?? t('wo.noShop')}
      menu={[
        { label: t('wo.act.vehicle'), icon: 'truck', onClick: onVehicle },
        // P2D-ST7-T01 ใบที่เปิดจากผลตรวจรถก่อนออก → ลิงก์กลับใบตรวจ
        ...(w.dvirReportId
          ? [
              {
                label: t('wo.act.dvir'),
                icon: 'clipboard-check',
                onClick: () => navigate(`/fleet/dvir?dvr=${w.dvirReportId}`),
              },
            ]
          : []),
      ]}
      tabs={[
        { key: 'sum', label: t('wo.tab.sum') },
        { key: 'docs', label: t('wo.tab.docs') },
        { key: 'log', label: t('wo.tab.log') },
      ]}
      tab={tab}
      onTab={onTab}
      labels={{ close: t('drawer.close'), more: t('drawer.more') }}
      footer={
        <>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 12.5, fontWeight: 500, color: '#59606B' }}>
              {t(open ? 'wo.ft.est' : 'wo.ft.total')}
            </span>
            <span
              className="tms-num"
              style={{ fontSize: 20, fontWeight: 600, whiteSpace: 'nowrap' }}
            >
              {t('wo.baht', { n: formatMoney(cost ?? '0') })}
            </span>
          </div>
          <span style={{ flex: 1 }} />
          <DrawerFooterButtons
            secondary={secondary}
            {...(primary ? { primary: { ...primary, disabled: busy } } : {})}
          />
        </>
      }
    >
      {tab === 'sum' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          <KvSection items={kv} />
          {/* ต้นแบบ kvM "ยอดเงิน" — ไม่มีรายการงาน: ยอดประเมิน + ค่าใช้จ่ายรวม (ตอนปิดงาน) */}
          <section
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingBottom: 20,
              borderBottom: '1px solid #E4E6E0',
            }}
          >
            <span style={{ fontSize: 12.5, fontWeight: 600, color: '#3B424C' }}>
              {t('wo.money')}
            </span>
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {[
                [t('wo.kv.est'), w.estimatedAmount],
                [t('wo.kv.cost'), w.totalAmount],
              ].map(([k, v], i) => (
                <div
                  key={k}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '6px 0',
                    borderTop: i ? '1px solid #E4E6E0' : 'none',
                  }}
                >
                  <span style={{ color: '#3B424C', fontWeight: i ? 600 : 400 }}>{k}</span>
                  <span
                    className="tms-num"
                    style={{ fontWeight: i ? 600 : 400, whiteSpace: 'nowrap' }}
                  >
                    {v ? formatMoney(v) : '—'}
                  </span>
                </div>
              ))}
            </div>
          </section>
          {w.priority === 'URGENT' && w.status !== 'CLOSED' && (
            <div
              style={{
                background: '#FCF0DC',
                borderRadius: 8,
                padding: '10px 14px',
                display: 'flex',
                gap: 8,
              }}
            >
              <Icon n="triangle-alert" s={16} style={{ color: '#8F5500', marginTop: 3 }} />
              <span>{t('wo.urgent')}</span>
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#13213F' }}>
              {t('wo.photos')}
            </h3>
            {w.photos.length ? (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3,minmax(0,1fr))',
                  gap: 8,
                }}
              >
                {w.photos.map((p, i) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => void openDocFile(p.id)}
                    style={{
                      aspectRatio: '4/3',
                      border: '1px solid #E4E6E0',
                      borderRadius: 10,
                      background: '#F4F5F2',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      color: '#3B424C',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon n="image" s={20} />
                    <span style={{ fontSize: 12 }}>{t('wo.photoFrom', { n: i + 1 })}</span>
                  </button>
                ))}
              </div>
            ) : (
              <span style={{ color: '#3B424C' }}>{t('wo.noPhoto')}</span>
            )}
          </div>
          {external && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: '#13213F' }}>
                {t('wo.receipt')}
              </h3>
              {w.vendorInvoice ? (
                <button
                  type="button"
                  onClick={() => void openDocFile(w.vendorInvoice!.id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    border: '1px solid #E4E6E0',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <Icon n="receipt" s={18} style={{ color: '#2257C4' }} />
                  <span className="tms-num" style={{ flex: 1, fontSize: 13 }}>
                    {w.vendorInvoice.filename ?? w.vendorInvoiceNo}
                  </span>
                  <Icon n="check" s={16} style={{ color: '#17733F' }} />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!(w.status === 'DONE' && can.write)}
                  onClick={() => onAct('close')}
                  style={{
                    height: 56,
                    border: '1.5px dashed #C9CDC3',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    color: '#2257C4',
                    fontWeight: 500,
                    cursor: w.status === 'DONE' && can.write ? 'pointer' : 'default',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                >
                  <Icon n="upload" s={16} />
                  {t('wo.addReceipt')}
                </button>
              )}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: 15, fontWeight: 600 }}>{t('wo.steps')}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {steps.map((s) => (
                <Step key={s.title} title={s.title} state={s.state} at={s.at ?? null} />
              ))}
            </div>
          </div>
        </div>
      )}
      {tab === 'docs' &&
        (files.length ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {files.map((d) => (
              <div
                key={d.f.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 12,
                  border: '1px solid #D9DCD4',
                  borderRadius: 8,
                }}
              >
                <Icon n={d.i} s={18} style={{ color: '#59606B' }} />
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                  <span className="tms-ellipsis">{d.n}</span>
                  <span style={{ fontSize: 12, color: '#3B424C' }}>
                    {ext(d.f.mime)} · {size(d.f.bytes)}
                  </span>
                </div>
                <button
                  type="button"
                  className="tms-drawer__iconbtn"
                  title={t('wo.download')}
                  aria-label={t('wo.download')}
                  onClick={() => void openDocFile(d.f.id)}
                >
                  <Icon n="download" s={18} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState icon="paperclip" title={t('wo.noFiles')} description="" />
        ))}
      {tab === 'log' && (
        <HistoryTab
          path="/v1/work-orders/{id}/history"
          id={w.id}
          fieldLabel={(k) => k}
          describe={(r) => {
            const act = r.action.split('.').pop() ?? '';
            const key = `wo.hist.${act}` as MessageKey;
            const tone =
              act === 'rejected' || act === 'cancelled'
                ? ('off' as const)
                : act === 'reworked'
                  ? ('warn' as const)
                  : ('ok' as const);
            return r.entityType === 'work_order'
              ? {
                  title: t(key),
                  tone,
                  icon: tone === 'ok' ? 'check' : tone === 'warn' ? 'undo-2' : 'ban',
                }
              : undefined;
          }}
        />
      )}
    </Drawer>
  );
}
