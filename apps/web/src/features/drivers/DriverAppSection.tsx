import { Icon, ReasonDialog, Toast } from '@tms/ui';
import { useState } from 'react';
import { ApiError } from '../../api';
import { formatDateTime, useI18n } from '../../i18n';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { isSmsMobile, useMessageChannels } from '../carriers/useLinkMessages';
import { problemText } from '../master/problems';
import { DriverQrDialog } from './DriverQrDialog';
import {
  useCreateDriverLoginCode,
  useDriverDevices,
  useDriverPrivacy,
  useRefreshDriverDevices,
  useRevokeDriverDevice,
  useSendInstallLink,
  type DriverDevice,
} from './useDriverApp';

/* สี soft() ของต้นแบบ TMS v4 (ชุดเดียวกับแท็บเอกสารรถร่วม) */
const SOFT = {
  ok: { c: '#17733F', bg: '#E6F4EC' },
  off: { c: '#3B424C', bg: '#ECEDEA' },
  warn: { c: '#8F5500', bg: '#FCF0DC' },
  err: { c: '#B3322A', bg: '#FBE9E7' },
} as const;
const TONE = { active: 'ok', expired: 'off', revoked: 'err' } as const;
/** เวลาเครื่องต่างจากเวลาที่ระบบได้รับเกิน 24 ชม. (ส่งช้า หรือนาฬิกาเครื่องผิด) → แสดงทั้งสองเวลา */
const farApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) > 24 * 3600_000;
const ACK_TONE = { acknowledged: 'ok', outdated: 'warn', none: 'off' } as const;

/**
 * P2D-ST2-T05 drawer คนขับ → ส่วน "แอปคนขับ" (docs/04 E2.3 A "เพิกถอนเครื่องได้จาก admin" · DR-20)
 * ต้นแบบ TMS v4 ไม่มีส่วนนี้ — ประกอบจากโครงสร้างต้นแบบตาม D-83: หัวข้อแบบ `tms-kv__title` ของ drawer + แถวรายการ/ป้าย/ปุ่ม
 * แบบแท็บเอกสารรถร่วม (`tms-vdoc__*`) + ReasonDialog (เหตุผล ≥ 10 ตัว) [DECISION — lead 1 ธ.ค. 2569, ย้อนได้]
 * ปุ่ม "สร้าง QR เข้าแอป" (D-85 — DriverQrDialog) แสดงเมื่อมี add-on + แก้ได้หรือเป็นฝ่ายจัดรถ + คนขับไม่ปิดใช้งาน
 * แถว "ประกาศความเป็นส่วนตัว" (spec/04 §21 M10) อ่านอย่างเดียว — บันทึก "รับทราบ" ไม่ใช่ความยินยอม
 * ปุ่ม "ส่งลิงก์ติดตั้งแอป" (SMS — คนขับยังไม่มี LINE userId) แสดงเมื่อบริษัทมี add-on Driver app + ช่อง SMS ส่งได้ + เบอร์มือถือ
 */
export function DriverAppSection({
  driverId,
  name: driverName,
  phone,
  inactive,
  canWrite,
}: {
  driverId: string;
  name: string;
  phone: string;
  inactive: boolean;
  canWrite: boolean;
}) {
  const { t, lang } = useI18n();
  const me = useMe();
  const ys = (me.data?.tenant.yearStyle as 'BE' | 'CE') ?? 'BE';
  const dt = (iso: string) => formatDateTime(iso, lang, ys);
  const devices = useDriverDevices(driverId);
  const revoke = useRevokeDriverDevice(driverId);
  const send = useSendInstallLink(driverId);
  const channels = useMessageChannels();
  const [revoking, setRevoking] = useState<DriverDevice | null>(null);
  const qr = useCreateDriverLoginCode(driverId);
  const refreshDevices = useRefreshDriverDevices(driverId);
  const [qrOpen, setQrOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const hasApp = !!me.data?.features?.includes('driver_app');
  const privacy = useDriverPrivacy(driverId, hasApp || !!devices.data?.length);
  // ฝ่ายจัดรถ (trips:dispatch) สร้าง QR ได้ แต่ไม่ได้สิทธิ์อื่นของส่วนนี้
  const canQr = (canWrite || can(me.data?.scopes ?? [], 'trips:dispatch')) && hasApp && !inactive;
  const canSend =
    canWrite && hasApp && !inactive && !!channels.data?.has('sms') && isSmsMobile(phone);

  const name = (d: DriverDevice) =>
    [d.model ?? t('dapp.dev.unknown'), d.platform === 'ios' ? 'iOS' : 'Android', d.osVersion]
      .filter(Boolean)
      .join(' · ');
  const sub = (d: DriverDevice) =>
    d.status === 'revoked'
      ? t('dapp.dev.revokedSub', { d: dt(d.revokedAt!), r: d.revokeReason ?? '—' })
      : [
          t('dapp.dev.ver', { v: d.appVersion }),
          t('dapp.dev.seen', { d: d.lastSeenAt ? dt(d.lastSeenAt) : '—' }),
          d.status === 'active' && d.loginMethod === 'qr' ? t('dapp.dev.qr') : null,
          d.status === 'active' ? t('dapp.dev.until', { d: dt(d.trustedUntil) }) : null,
        ]
          .filter(Boolean)
          .join(' · ');

  const ack = privacy.data?.latest;
  const ackSub = ack
    ? [
        ack.noticeVersion ? t('dapp.ack.ver', { v: ack.noticeVersion }) : t('dapp.ack.template'),
        ack.acknowledgedAt && farApart(ack.acknowledgedAt, ack.receivedAt)
          ? t('dapp.ack.both', { d: dt(ack.acknowledgedAt), r: dt(ack.receivedAt) })
          : ack.acknowledgedAt
            ? t('dapp.ack.at', { d: dt(ack.acknowledgedAt) })
            : t('dapp.ack.noTime', { d: dt(ack.receivedAt) }),
      ].join(' · ')
    : t('dapp.ack.noneSub');

  const onSend = () =>
    send.mutate(
      { channel: 'sms', idempotencyKey: crypto.randomUUID() },
      {
        onSuccess: () => setToast(t('dapp.send.queued')),
        onError: (e) => {
          const code =
            e instanceof ApiError
              ? (e.problem as { errors?: { code: string }[] }).errors?.[0]?.code
              : undefined;
          setToast(
            code === 'install_url_missing'
              ? t('dapp.send.noUrl')
              : e instanceof ApiError && e.problem.code === 'channel_unavailable'
                ? t('cdoc.send.unavailable', { ch: 'SMS' })
                : e instanceof ApiError && e.problem.code === 'rate_limited'
                  ? t('dapp.send.limit')
                  : problemText(e, t),
          );
        },
      },
    );

  return (
    <>
      <section className="tms-kv" style={{ borderBottom: 0, paddingBottom: 0 }}>
        <span className="tms-kv__title">{t('dapp.title')}</span>
      </section>
      <div
        className="tms-vdoc__list"
        data-testid="driver-app-devices"
        aria-busy={devices.isLoading || undefined}
      >
        {devices.isLoading && <div className="tms-vdoc__item tms-skel" style={{ height: 62 }} />}
        {devices.isError && (
          <div className="tms-vdoc__empty" role="alert">
            {t('dapp.loadError')}{' '}
            <button type="button" className="tms-textlink" onClick={() => void devices.refetch()}>
              {t('veh.retry')}
            </button>
          </div>
        )}
        {devices.data?.length === 0 && <div className="tms-vdoc__empty">{t('dapp.empty')}</div>}
        {(devices.data ?? []).map((d) => {
          const tone = SOFT[TONE[d.status]];
          return (
            <div key={d.id} className="tms-vdoc__item" data-status={d.status}>
              <Icon n="smartphone" s={18} style={{ color: '#59606B', flexShrink: 0 }} />
              <div className="tms-vdoc__text">
                <span className="tms-ellipsis" title={name(d)}>
                  {name(d)}
                </span>
                <span className="tms-vdoc__sub tms-ellipsis" title={sub(d)}>
                  {sub(d)}
                </span>
              </div>
              <span className="tms-vdoc__pill" style={{ background: tone.bg, color: tone.c }}>
                {t(`dapp.st.${d.status}`)}
              </span>
              {canWrite && d.status === 'active' && (
                <button
                  type="button"
                  className="tms-vdoc__dl"
                  title={t('dapp.revoke')}
                  aria-label={t('dapp.revokeOf', { d: name(d) })}
                  onClick={() => setRevoking(d)}
                >
                  <Icon n="ban" s={16} />
                </button>
              )}
            </div>
          );
        })}
        {privacy.isError && (
          <div className="tms-vdoc__empty" role="alert">
            {t('dapp.ack.loadError')}{' '}
            <button type="button" className="tms-textlink" onClick={() => void privacy.refetch()}>
              {t('veh.retry')}
            </button>
          </div>
        )}
        {privacy.data && (
          <div className="tms-vdoc__item" data-testid="driver-privacy-ack">
            <Icon n="shield-check" s={18} style={{ color: '#59606B', flexShrink: 0 }} />
            <div className="tms-vdoc__text">
              <span className="tms-ellipsis">{t('dapp.ack.title')}</span>
              <span className="tms-vdoc__sub tms-ellipsis" title={ackSub}>
                {ackSub}
              </span>
            </div>
            <span
              className="tms-vdoc__pill"
              style={{
                background: SOFT[ACK_TONE[privacy.data.status]].bg,
                color: SOFT[ACK_TONE[privacy.data.status]].c,
              }}
            >
              {t(`dapp.ack.${privacy.data.status}`)}
            </span>
          </div>
        )}
      </div>
      {canQr && (
        <div className="tms-vdoc__bar">
          <button
            type="button"
            className="tms-vdoc__add"
            onClick={() => {
              setQrOpen(true);
              qr.mutate();
            }}
          >
            <Icon n="qr-code" s={16} />
            {t('dapp.qr')}
          </button>
          {canSend && (
            <button
              type="button"
              className="tms-vdoc__add"
              disabled={send.isPending}
              onClick={onSend}
            >
              <Icon n="send" s={16} />
              {t('dapp.send')}
            </button>
          )}
        </div>
      )}
      {qrOpen && (
        <DriverQrDialog
          driverId={driverId}
          driverName={driverName}
          issued={qr.data ?? null}
          busy={qr.isPending}
          error={qr.error}
          onAgain={() => qr.mutate()}
          onUsed={refreshDevices}
          onClose={() => {
            setQrOpen(false);
            qr.reset(); // ทิ้งค่า QR/รหัสจากหน่วยความจำ
          }}
        />
      )}
      <ReasonDialog
        open={!!revoking}
        title={t('dapp.revokeT')}
        description={t('dapp.revokeD', { d: revoking ? name(revoking) : '' })}
        label={t('veh.dlg.reason')}
        placeholder={t('dapp.revokePh')}
        okLabel={t('dapp.revoke')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={revoke.isPending}
        error={problemText(revoke.error, t)}
        onClose={() => {
          setRevoking(null);
          revoke.reset();
        }}
        onOk={(reason) => {
          if (!revoking) return;
          revoke.mutate(
            { deviceId: revoking.id, reason },
            {
              onSuccess: () => {
                setRevoking(null);
                setToast(t('dapp.revokeDone'));
              },
            },
          );
        }}
      />
      <Toast message={toast} onClose={() => setToast(null)} closeLabel={t('drawer.close')} />
    </>
  );
}
