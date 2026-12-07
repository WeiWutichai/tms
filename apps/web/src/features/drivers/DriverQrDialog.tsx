import { Icon, useEscapeLayer, useModalFocus } from '@tms/ui';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api';
import { useI18n } from '../../i18n';
import { problemText } from '../master/problems';
import { useDriverLoginCodeState, type DriverLoginCode } from './useDriverApp';

export interface IssuedQr extends DriverLoginCode {
  /** Date.now() ตอนได้คำตอบ — นับถอยหลังจาก `expiresInSeconds` (ไม่ขึ้นกับนาฬิกาเครื่องเทียบ server) */
  at: number;
}

const SIZE = 240;
const box = {
  width: SIZE,
  height: SIZE,
  alignSelf: 'center',
  flexShrink: 0,
  borderRadius: 12,
  border: '1px solid #D9DCD4',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  padding: 16,
  textAlign: 'center',
  boxSizing: 'border-box',
} as const;

/**
 * D-85 QR เข้าแอปคนขับ — ต้นแบบไม่มี dialog นี้: ประกอบจากกรอบ `tms-dialog` เดิม (D-83 · spec/12 §3)
 * QR + รหัสแสดงจนหมดเวลา/ถูกใช้/ถูกแทน แล้วซ่อนทันที · ถามสถานะทุก 3 วินาทีระหว่างเปิด
 */
export function DriverQrDialog({
  driverId,
  driverName,
  issued,
  busy,
  error,
  onAgain,
  onUsed,
  onClose,
}: {
  driverId: string;
  driverName: string;
  issued: IssuedQr | null;
  busy: boolean;
  error: unknown;
  onAgain: () => void;
  onUsed: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, onClose);
  useModalFocus(true, ref);
  const [now, setNow] = useState(() => Date.now());
  const [qr, setQr] = useState<{ id: string; src: string } | null>(null);
  const until = issued ? issued.at + issued.expiresInSeconds * 1000 : 0;
  const left = Math.max(0, Math.ceil((until - now) / 1000));

  const state = useDriverLoginCodeState(driverId, issued?.id ?? null, !busy && left > 0);
  const latest = state.data?.latest;
  const status =
    !issued || !latest ? 'pending' : latest.id === issued.id ? latest.status : 'cancelled';
  const phase = busy
    ? 'creating'
    : error || !issued
      ? 'error'
      : status === 'used' || status === 'cancelled'
        ? status
        : left <= 0 || status === 'expired'
          ? 'expired'
          : 'show';

  useEffect(() => {
    if (!issued) return;
    setNow(Date.now());
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [issued]);

  useEffect(() => {
    if (!issued) return setQr(null);
    let live = true;
    void QRCode.toDataURL(issued.qrPayload, {
      margin: 2,
      width: SIZE * 2,
      errorCorrectionLevel: 'M',
    }).then((src) => {
      if (live) setQr({ id: issued.id, src });
    });
    return () => {
      live = false;
    };
  }, [issued]);

  // หมดเวลา → ถามสถานะครั้งสุดท้าย (คนขับอาจสแกนทันในวินาทีท้าย ๆ หลังรอบถามล่าสุด)
  const ended = !!issued && !busy && left <= 0;
  const { refetch } = state;
  useEffect(() => {
    if (ended) void refetch();
  }, [ended, refetch]);

  const used = phase === 'used';
  const usedCb = useRef(onUsed);
  usedCb.current = onUsed;
  useEffect(() => {
    if (used) usedCb.current();
  }, [used]);

  const errText =
    error instanceof ApiError && error.problem.code === 'driver_carrier_use_link'
      ? t('dapp.qr.carrier')
      : problemText(error, t);
  const mmss = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;

  return (
    <div className="tms-dialog__scrim" onClick={onClose}>
      <div
        ref={ref}
        className="tms-dialog"
        style={{ width: 440 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="driver-qr-t"
        tabIndex={-1}
        data-modal-focus=""
        data-testid="driver-qr"
        data-phase={phase}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tms-dialog__head">
          <div style={{ flex: 1 }}>
            <h2 id="driver-qr-t" className="tms-dialog__title">
              {t('dapp.qr.t')}
            </h2>
            <p className="tms-dialog__desc">{t('dapp.qr.d', { n: driverName })}</p>
          </div>
          <button
            type="button"
            className="tms-drawer__iconbtn"
            aria-label={t('drawer.close')}
            title={t('drawer.close')}
            onClick={onClose}
          >
            <Icon n="x" s={18} />
          </button>
        </div>
        <div className="tms-dialog__body">
          {phase === 'show' && issued ? (
            <>
              {qr?.id === issued.id ? (
                <img
                  src={qr.src}
                  alt={t('dapp.qr.alt')}
                  width={SIZE}
                  height={SIZE}
                  style={{ ...box, padding: 0 }}
                />
              ) : (
                <div className="tms-skel" style={box} />
              )}
              <div style={{ textAlign: 'center' }}>
                <div style={{ color: '#3B424C' }}>{t('dapp.qr.code')}</div>
                <div
                  className="tms-num"
                  data-testid="driver-qr-code"
                  style={{
                    fontSize: 28,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    lineHeight: 1.5,
                  }}
                >
                  {issued.loginCode.slice(0, 4)} {issued.loginCode.slice(4)}
                </div>
                <div className="tms-num" role="timer" style={{ fontWeight: 500, color: '#8F5500' }}>
                  {t('dapp.qr.left', { t: mmss })}
                </div>
              </div>
              <div style={{ fontSize: 13, color: '#59606B', textAlign: 'center' }}>
                {t('dapp.qr.once')}
              </div>
            </>
          ) : (
            <div
              className={phase === 'creating' ? 'tms-skel' : undefined}
              style={box}
              role={phase === 'error' ? 'alert' : 'status'}
            >
              {phase === 'creating' ? (
                <span>{t('dapp.qr.creating')}</span>
              ) : (
                <>
                  <Icon
                    n={used ? 'circle-check' : phase === 'error' ? 'circle-alert' : 'clock'}
                    s={40}
                    style={{ color: used ? '#17733F' : phase === 'error' ? '#B3322A' : '#59606B' }}
                  />
                  <span style={{ fontWeight: 600 }}>
                    {phase === 'error' ? errText : phase !== 'show' && t(`dapp.qr.${phase}`)}
                  </span>
                  {used && latest?.deviceModel && (
                    <span style={{ color: '#3B424C' }}>
                      {t('dapp.qr.usedDev', { d: latest.deviceModel })}
                    </span>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <div className="tms-dialog__foot">
          <button type="button" className="tms-dialog__cancel" onClick={onClose}>
            {t('drawer.close')}
          </button>
          {!used && (
            <button
              type="button"
              className="tms-drawer__pri"
              style={{ height: 36, padding: '0 16px' }}
              disabled={busy}
              onClick={onAgain}
            >
              <Icon n="refresh-cw" s={16} />
              {t('dapp.qr.again')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
