import { Badge, EmptyState, Icon } from '@tms/ui';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { PageHeader } from '../../shell/Header';
import { ConnectorSettingsSection } from './ConnectorSettings';
import { EntitiesSection } from './Entities';
import { TenantExportSection } from './TenantExport';
import { NotificationsSection } from './Notifications';
import { NumbersSection } from './Numbers';
import {
  DispatchSection,
  DocAlertSection,
  DriverAppSection,
  DrivingScoreSection,
  OrgSection,
  SecuritySection,
  TaxSection,
} from './OrgSections';
import { ReasonsSection } from './Reasons';
import { PodSection } from '../pod/PodSection';
import { settingsMenu } from './sections';
import { UsersSection } from './Users';
import './settings.css';

export { SECTIONS } from './sections';

export function SettingsPage() {
  const { t } = useI18n();
  const me = useMe();
  const scopes = me.data?.scopes ?? [];
  const [params, setParams] = useSearchParams();
  const go = useNavigate();
  // P1-ST3-T07 (review B1): `user.roles` เป็นชื่อไทย — ใช้ธงจาก API · บัญชียกเลิก = เหลือเฉพาะหัวข้อส่งออก
  const isOwner = me.data?.account.canExportTenant ?? false;
  const cancelled = me.data?.tenant.status === 'cancelled';
  const menu = settingsMenu(scopes, { isOwner, cancelled });
  const sec = menu.find((s) => s.k === params.get('sec') && !s.go) ?? menu.find((s) => !s.go);
  const canWrite = can(scopes, 'settings:write');

  return (
    <>
      <PageHeader title={t('page.settings.title')} sub={t('page.settings.sub')} />
      <div className="set-grid">
        <nav className="set-menu" aria-label={t('page.settings.title')}>
          {menu.map((s) => (
            <button
              key={s.k}
              type="button"
              aria-current={s.k === sec?.k ? 'page' : undefined}
              onClick={() => (s.go ? go(s.go) : setParams({ sec: s.k }, { replace: true }))}
            >
              <Icon n={s.icon} s={16} />
              {t(`set.menu.${s.k}` as MessageKey)}
            </button>
          ))}
        </nav>
        <div className="set-body">
          {sec?.k === 'org' && <OrgSection canWrite={canWrite} />}
          {sec?.k === 'tax' && <TaxSection canWrite={canWrite} />}
          {sec?.k === 'sec' && <SecuritySection canWrite={canWrite} />}
          {sec?.k === 'ent' && <EntitiesSection canWrite={canWrite} />}
          {sec?.k === 'num' && <NumbersSection canWrite={canWrite} />}
          {sec?.k === 'users' && <UsersSection canWrite={can(scopes, 'users:write')} />}
          {sec?.k === 'reason' && <ReasonsSection canWrite={can(scopes, 'master:write')} />}
          {sec?.k === 'pod' && <PodSection canWrite={canWrite} />}
          {sec?.k === 'ops' && <DispatchSection canWrite={canWrite} />}
          {sec?.k === 'drvapp' && <DriverAppSection canWrite={canWrite} />}
          {sec?.k === 'dscore' && <DrivingScoreSection canWrite={canWrite} />}
          {sec?.k === 'docalert' && <DocAlertSection canWrite={canWrite} />}
          {sec?.k === 'noti' && <NotificationsSection />}
          {sec?.k === 'conn' && <ConnectorSettingsSection canWrite={canWrite} />}
          {sec?.k === 'export' && <TenantExportSection />}
          {sec?.stage && (
            <section className="set-card">
              <div className="set-card__hd">
                <h2>{t(`set.menu.${sec.k}` as MessageKey)}</h2>
              </div>
              <EmptyState
                icon="construction"
                title={t('empty.notReady.title')}
                description={t('set.notReady', { stage: sec.stage })}
              />
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/** สวิตช์แบบต้นแบบ (38×22) */
export function Toggle({
  on,
  onChange,
  disabled,
  label,
}: {
  on: boolean;
  onChange: () => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="set-toggle"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
    >
      <span />
    </button>
  );
}

/** ป้าย 2FA ของต้นแบบ ("เปิด 2FA" / "ยังไม่เปิด 2FA") */
export function TwoFaBadge({ on }: { on: boolean }) {
  const { t } = useI18n();
  return <Badge label={on ? t('users.2faOn') : t('users.2faOff')} />;
}
