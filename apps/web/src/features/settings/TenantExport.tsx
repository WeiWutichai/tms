import type { Schemas } from '@tms/contracts';
import { EmptyState, Icon } from '@tms/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, queryClient, unwrap } from '../../api';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { useMe } from '../../shell/AppShell';
import { fetchExport, openDownload } from '../exports/exportJob';
import { useDateText } from '../rate-cards/rateFormat';
import { StepUpCancelled, stepUpHeaders, withStepUp } from '../stepup/stepUp';

type ExportStatus = Schemas['ExportDto'];

/** วันที่ (Bangkok) ของเวลา ISO */
const bkkDay = (iso: string) =>
  new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 10);

/** ขนาดไฟล์อ่านง่าย (KB/MB) */
function size(bytes: number | null): string {
  if (bytes == null) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const TONE: Record<string, [string, string]> = {
  pending: ['#EEF0EC', '#59606B'],
  running: ['#E9F0FA', '#2257C4'],
  succeeded: ['#E7F3EC', '#17733F'],
  failed: ['#FBE9E7', '#B3322A'],
  expired: ['#EEF0EC', '#59606B'],
};

/**
 * P1-ST3-T07 ตั้งค่า → ส่งออกข้อมูลทั้งบริษัท (owner เท่านั้น — docs/02 §4 "export ให้ลูกค้าก่อน" · R-12)
 * ต้นแบบไม่มีหน้านี้ (มีแค่ข้อความใน dialog ยกเลิกแพ็กเกจ "ส่งออกข้อมูลทั้งหมดเป็น Excel / CSV ได้ตลอดช่วงนั้น")
 * → ประกอบจากการ์ดหัวข้อ + ตาราง + ปุ่มรองของหน้าตั้งค่า (แบบหน้าเหตุผล) [DECISION — lead 28 พ.ย. 2569, ย้อนได้]
 * ใช้ได้ทุกสถานะบัญชีรวมยกเลิกแล้ว (API `/v1/exports/*` ยกเว้นจาก guard สถานะ) · สร้างไฟล์ต้องยืนยัน 2FA (D-67)
 */
export function TenantExportSection() {
  const { t } = useI18n();
  const dateText = useDateText();
  const me = useMe();
  const [toast, setToast] = useState('');
  const [toastErr, setToastErr] = useState(false);
  const q = useQuery({
    queryKey: ['exports', 'tenant'],
    queryFn: () => unwrap(api.GET('/v1/exports/tenant')),
    refetchInterval: (s) =>
      s.state.data?.data.some((x) => x.status === 'pending' || x.status === 'running')
        ? 2000
        : false,
  });
  const create = useMutation({
    mutationFn: () =>
      withStepUp((su) => unwrap(api.POST('/v1/exports/tenant', { headers: stepUpHeaders(su) }))),
    onSuccess: () => {
      setToastErr(false);
      setToast(t('tex.queued'));
      void queryClient.invalidateQueries({ queryKey: ['exports', 'tenant'] });
    },
    onError: (e) => {
      if (e instanceof StepUpCancelled) return;
      setToastErr(true);
      setToast(t('tex.failed'));
    },
  });
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 3400);
    return () => clearTimeout(h);
  }, [toast]);

  const acct = me.data?.account;
  const cancelled = me.data?.tenant.status === 'cancelled' && !!acct?.dataPurgeAt;
  const rows: ExportStatus[] = q.data?.data ?? [];
  const busy =
    create.isPending || rows.some((x) => x.status === 'pending' || x.status === 'running');
  const label = (x: ExportStatus) => t(`tex.st.${x.status}` as MessageKey, { p: x.progress });

  return (
    <section className="set-card">
      <div className="set-card__hd">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <h2>{t('tex.title')}</h2>
          <span style={{ color: '#3B424C' }}>{t('tex.sub')}</span>
        </div>
        <button type="button" className="set-btn2" disabled={busy} onClick={() => create.mutate()}>
          <Icon n="archive" s={16} />
          {t('tex.create')}
        </button>
      </div>
      {cancelled && (
        <div className="set-alert" role="status" style={{ margin: '0 20px 14px' }}>
          {t('tex.cancelled', {
            date: dateText(bkkDay(acct!.dataPurgeAt!)),
            n: acct!.retentionDaysLeft ?? 0,
          })}
        </div>
      )}
      {q.isError ? (
        <EmptyState
          icon="triangle-alert"
          title={t('tex.loadError')}
          action={
            <button type="button" className="set-btn2" onClick={() => void q.refetch()}>
              {t('tex.retry')}
            </button>
          }
        />
      ) : q.isLoading ? (
        <div style={{ padding: 20, color: '#59606B' }}>{t('tex.loading')}</div>
      ) : !rows.length ? (
        <EmptyState icon="archive" title={t('tex.emptyTitle')} description={t('tex.emptyDesc')} />
      ) : (
        <div className="set-scroll">
          <table className="set-tbl">
            <thead>
              <tr>
                <th>{t('tex.col.at')}</th>
                <th>{t('tex.col.status')}</th>
                <th>{t('tex.col.size')}</th>
                <th>{t('tex.col.exp')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => {
                const [bg, c] = TONE[x.status] ?? TONE.pending!;
                return (
                  <tr key={x.id} data-status={x.status}>
                    <td className="num">{dateText(bkkDay(x.createdAt))}</td>
                    <td>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          height: 22,
                          padding: '0 8px',
                          borderRadius: 999,
                          background: bg,
                          color: c,
                          fontSize: 12.5,
                          fontWeight: 500,
                        }}
                      >
                        {label(x)}
                      </span>
                    </td>
                    <td className="num">
                      {size(x.bytes)}
                      {x.rows != null && (
                        <span style={{ color: '#59606B' }}>
                          {' · '}
                          {t('tex.rows', { n: x.rows.toLocaleString('en-US') })}
                        </span>
                      )}
                    </td>
                    <td className="num">{x.expiresAt ? dateText(bkkDay(x.expiresAt)) : '—'}</td>
                    <td style={{ textAlign: 'right' }}>
                      {x.status === 'succeeded' && (
                        <button
                          type="button"
                          className="set-btn2"
                          onClick={() =>
                            void fetchExport(x.id).then(
                              (s) => s.downloadUrl && openDownload(s.downloadUrl),
                            )
                          }
                        >
                          <Icon n="download" s={16} />
                          {t('tex.download')}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {toast && (
        <div role="status" className="set-toast">
          <span className="set-toast__ic" style={toastErr ? { background: '#B3322A' } : undefined}>
            <Icon n={toastErr ? 'x' : 'check'} s={14} />
          </span>
          <span>{toast}</span>
        </div>
      )}
    </section>
  );
}
