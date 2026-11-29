import type { Schemas } from '@tms/contracts';
import { Badge, EmptyState, Icon, ReasonDialog, Toast, type Tone } from '@tms/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { LineOaCard } from './LineOaCard';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, unwrap } from '../../api';
import { formatDate, formatDateTime, useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/th';
import { SecretDialog } from '../api-keys/SecretDialog';
import { PayloadDialog } from '../webhooks/WebhookDeliveries';
import '../webhooks/webhooks.css';
import { HistoryTab } from '../master/HistoryTab';
import { problemText } from '../master/problems';
import { stepUpHeaders, withStepUp } from '../stepup/stepUp';
import { can } from '../../nav';
import { useMe } from '../../shell/AppShell';
import { MappingTable } from './Connectors';
import { Radio } from './OrgSections';
import { limitProblem, QuotaLimitDialog } from '../quota/QuotaLimitDialog';
import { Toggle } from './Settings';

type Connector = Schemas['ConnectorDto'];
type Adapter = Schemas['ErpAdapterDto'];
type Command = Schemas['ConnectorCommandDto'];
type SyncLog = Schemas['ErpSyncLogDto'];
type T = ReturnType<typeof useI18n>['t'];
type Tab = 'map' | 'log' | 'hist';

/** ไอคอนการ์ดตามระบบ (ต้นแบบ this.CONN) — ระบบที่ไม่รู้จัก = database */
const ICON: Record<string, string> = {
  demo: 'database',
  krs: 'database',
  peak: 'cloud',
  flowaccount: 'calculator',
};

/** คำอธิบายการ์ด (ต้นแบบ this.CONN คอลัมน์ 2) — มีข้อความเฉพาะระบบใน i18n (`cnx.def.{key}.d`) ใช้อันนั้น ไม่มี = ข้อความกลาง */
function adapterDesc(t: T, a: Adapter): string {
  if (a.demo) return t('cnx.demo.d');
  const k = `cnx.def.${a.key}.d` as MessageKey;
  return t(k) === k ? t('cnx.adapter.d') : t(k);
}

/** ป้ายสถานะ connector (ต้นแบบ badge 'เชื่อมต่อ' / 'ยังไม่เชื่อม' + สถานะที่ต้นแบบไม่มี — [DECISION spec/12 §3]) */
const STATUS_BADGE: Record<string, { k: MessageKey; tone: Tone; i: string }> = {
  ACTIVE: { k: 'cnx.b.on', tone: 'ok', i: 'plug' },
  PAUSED: { k: 'cnx.b.paused', tone: 'off', i: 'pause' },
  ERROR: { k: 'cnx.b.error', tone: 'err', i: 'circle-x' },
};
const OFF_BADGE = { k: 'cnx.b.off' as MessageKey, tone: 'off' as Tone, i: 'unplug' };

/** ผลของคำสั่ง (ต้นแบบ badge ของบันทึกการซิงก์: สำเร็จ / ล้มเหลว + สถานะคิวอื่น) */
export const COMMAND_BADGE: Record<string, { k: MessageKey; tone: Tone; i: string }> = {
  DONE: { k: 'cnx.cmd.DONE', tone: 'ok', i: 'check' },
  FAILED_FINAL: { k: 'cnx.cmd.FAILED_FINAL', tone: 'err', i: 'x' },
  FAILED_RETRYABLE: { k: 'cnx.cmd.FAILED_RETRYABLE', tone: 'warn', i: 'refresh-cw' },
  PENDING: { k: 'cnx.cmd.PENDING', tone: 'info', i: 'clock' },
  IN_FLIGHT: { k: 'cnx.cmd.IN_FLIGHT', tone: 'info', i: 'loader' },
  SKIPPED: { k: 'cnx.cmd.SKIPPED', tone: 'off', i: 'skip-forward' },
};

/** เอกสารในบันทึกการซิงก์: ชนิดเอกสาร + ท้าย id 6 ตัว (ยังไม่มีเลขเอกสาร — invoice = ST5) แทน uuid ทั้งยาว */
export function docLabel(t: T, r: { entityType: string; localId: string }): string {
  const k = `cnx.ent.${r.entityType}` as MessageKey;
  return `${t(k) === k ? r.entityType : t(k)} …${r.localId.slice(-6)}`;
}

/** ST8-T16 รหัสผลของคำสั่งที่ต้องให้คนทำต่อ เป็นข้อความไทย (ไม่รู้จัก = รหัสเดิม) */
export function commandErrorText(t: T, code: string): string {
  const k = `cnx.ec.${code}` as MessageKey;
  return t(k) === k ? code : t(k);
}

export function operationLabel(t: T, op: string): string {
  const k = `cnx.op.${op}` as MessageKey;
  return t(k) === k ? op : t(k);
}

/** ชื่อ connector ที่แสดง — Demo ใช้ป้ายไทย "จำลอง" (ST7-T14 ส่งต่อ: displayName อังกฤษ ป้ายไทยทำใน i18n ของ T20) */
export function adapterName(t: T, key: string, displayName?: string | null, demo?: boolean) {
  if (demo || key === 'demo') return t('cnx.demo.n');
  return displayName ?? key;
}

/** credential ไม่แสดงค่า — มีแค่ชื่อช่อง + จุดปิด (INT-003; เกณฑ์ตรวจรับ "credential ไม่แสดงเต็ม") */
export const MASK = '••••••••';
/** ST7-T21 capability ที่ API ให้เปิดได้เมื่อมีเหตุผลเท่านั้น (ตรงกับ `OPT_IN_CAPABILITIES` ฝั่ง API) */
const OPT_IN_CAPABILITIES: readonly string[] = ['fetchPaymentStatus'];

/**
 * ตั้งค่า → การเชื่อมต่อ → ระบบบัญชี (ERP) — ต้นแบบ TMS v4 `st.is.conn` (ST7-T20; docs/04 G3 "หน้าจัดการ connector", spec/07 §1)
 * - การ์ด "ไม่เชื่อม" + การ์ดระบบจาก catalog (`GET /connectors/adapters` ไม่ hard-code — INT-010) + "API ทั่วไป" (ไปหน้า Open API)
 * - การ์ด: เชื่อมต่อ (ยังไม่มี = กรอก credential แล้วทดสอบ+เปิดใช้ · มีแล้ว PAUSED/ERROR = เปิดใช้หลังทดสอบผ่าน) / ตัดการเชื่อมต่อ (เหตุผล ≥ 10) · ทดสอบ · ดู log
 * - กล่อง "ตั้งค่า {ระบบ}": วันที่เริ่มซิงก์ + ส่วนที่ต้นแบบไม่มี (credential แบบปิดค่า + เปลี่ยน key, ฟีเจอร์ที่เปิด, URL รับ webhook ขาเข้า) [DECISION spec/12 §3]
 *   แท็บ "บันทึกการซิงก์" = คำสั่งล่าสุดในคิว (ไม่มี payload — ST7-T19) · ตาราง mapping = ST7-T18
 *   "ใครออกเลขเอกสาร" = `taxDocumentOwner` ของ system-of-record (ST7-T17; D-27 TMS ออกเลขของตัวเองเสมอ) — เปลี่ยนต้องมีเหตุผล
 * - แพ็กเกจไม่มีการเชื่อมต่อ (403) = การ์ด "ไม่เชื่อม" อย่างเดียว + ข้อความแพ็กเกจ
 */
export function ConnectorSettingsSection({ canWrite: canWriteScope }: { canWrite: boolean }) {
  const { t } = useI18n();
  // P1-ST5-T06 (QA) เข้าใช้งานแทน = อ่านอย่างเดียว (API ตอบ impersonation_read_only) — ไม่แสดงปุ่มเปลี่ยนแปลง/ทดสอบ
  const canWrite = canWriteScope && !useMe().data?.impersonation;
  const go = useNavigate();
  const qc = useQueryClient();
  const [toastMsg, setToastMsg] = useState<{ m: string; err: boolean } | null>(null);
  /** `err` = ผลล้มเหลว (toast สีแดง) */
  const setToast = (m: string | null | undefined, err = false) =>
    setToastMsg(m ? { m, err } : null);
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('map');
  const [params] = useSearchParams();
  // ลิงก์จากคำสั่งที่ถูกกัน (ST7-T18) / แจ้งเตือน: `?connector=con_…` เปิดกล่องตั้งค่าของ connector นั้น
  const want = params.get('connector');
  const [connectFor, setConnectFor] = useState<Adapter | null>(null);
  const [disc, setDisc] = useState<Connector[] | null>(null);

  const list = useQuery({
    queryKey: ['connectors'],
    queryFn: () => unwrap(api.GET('/v1/connectors')),
    retry: false,
  });
  const notInPlan = list.error instanceof ApiError && list.error.problem.status === 403;
  const catalog = useQuery({
    queryKey: ['connector-adapters'],
    queryFn: () => unwrap(api.GET('/v1/connectors/adapters')),
    enabled: !notInPlan && !list.isLoading,
    retry: false,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['connectors'] });

  const conns = list.data?.data ?? [];
  // P1-ST5-T06 การ์ดขึ้นเมื่อ tenant มีสิทธิ์ (ทีมงานเปิด add-on/แพ็กเกจ) — `entitled: false` = ไม่แสดง (มี connector อยู่แล้วยังแสดง)
  const adapters = [
    ...(catalog.data?.data ?? []).filter(
      (a) => a.entitled !== false || conns.some((c) => c.adapterKey === a.key),
    ),
  ].sort((a, b) =>
    adapterName(t, a.key, a.displayName, a.demo).localeCompare(
      adapterName(t, b.key, b.displayName, b.demo),
      'th',
    ),
  );
  /** connector ของระบบนั้น — ตัว "ทุกนิติบุคคล" ก่อน (หน้าแสดง 1 ตัวต่อระบบ) */
  const connOf = (key: string) =>
    conns
      .filter((c) => c.adapterKey === key)
      .sort((a, b) => Number(!!a.companyId) - Number(!!b.companyId))[0];
  const anyConn = conns.length > 0;
  const wanted = want ? conns.find((c) => c.id === want) : undefined;
  const selKey = sel ?? wanted?.adapterKey ?? conns[0]?.adapterKey ?? null;
  const selAdapter = adapters.find((a) => a.key === selKey) ?? null;
  const selConn = !sel && wanted ? wanted : selKey ? connOf(selKey) : undefined;

  const resume = useMutation({
    mutationFn: ({ c, reason }: { c: Connector; reason?: string }) =>
      unwrap(
        api.POST('/v1/connectors/{id}/resume', {
          params: { path: { id: c.id }, header: { 'If-Match': `"${c.version}"` } as never },
          body: reason ? { reason } : {},
        }),
      ),
    onSuccess: (c) => {
      setResumeFor(null);
      refresh();
      setToast(t('cnx.toast.connected', { n: adapterName(t, c.adapterKey, c.displayName) }));
    },
    onError: (e) => {
      setResumeFor(null);
      refresh();
      setToast(healthFail(t, e), true);
    },
  });
  // Q-RES (PO 24 พ.ย. 2569 ประกอบจากโครงสร้างต้นแบบ): เปิดใช้จาก ERROR ต้องมีเหตุผล ≥ 10 ตัว (ReasonDialog แบบตัดการเชื่อมต่อ) →
  // `POST /resume` { reason } ลง audit `connector.resumed` · PAUSED เปิดได้เลยตามเดิม (ทดสอบก่อนเปิดทุกครั้ง — INT-015)
  const [resumeFor, setResumeFor] = useState<Connector | null>(null);
  const startResume = (c: Connector) => {
    if (c.status === 'ERROR') {
      resume.reset();
      setResumeFor(c);
    } else resume.mutate({ c });
  };
  const health = useMutation({
    mutationFn: async (c: Connector) => {
      const t0 = performance.now();
      const r = await unwrap(
        api.POST('/v1/connectors/{id}/health', { params: { path: { id: c.id } } }),
      );
      return { r, ms: Math.max(1, Math.round(performance.now() - t0)) };
    },
    onSuccess: ({ r, ms }) => {
      refresh();
      const n = adapterName(t, r.connector.adapterKey, r.connector.displayName);
      setToast(
        r.ok
          ? t('cnx.toast.testOk', { n, ms })
          : t('cnx.toast.testFail', { n, code: healthText(t, r.code) }),
        !r.ok,
      );
    },
    onError: (e) => setToast(problemText(e, t), true),
  });
  const disconnect = useMutation({
    mutationFn: async ({ list: cs, reason }: { list: Connector[]; reason: string }) => {
      for (const c of cs)
        await unwrap(
          api.POST('/v1/connectors/{id}/disconnect', {
            params: { path: { id: c.id }, header: { 'If-Match': `"${c.version}"` } as never },
            body: { reason },
          }),
        );
      return cs;
    },
    onSuccess: (cs) => {
      setDisc(null);
      refresh();
      setSel(null);
      setToast(
        t('cnx.toast.disconnected', {
          n: cs.map((c) => adapterName(t, c.adapterKey, c.displayName)).join(', '),
        }),
      );
    },
    onError: () => refresh(),
  });

  if (list.isLoading)
    return (
      <Shell>
        <div className="cnx-msg">{t('cnx.loading')}</div>
      </Shell>
    );
  if (list.isError && !notInPlan)
    return (
      <Shell>
        <EmptyState
          icon="triangle-alert"
          title={t('cnx.loadError')}
          action={
            <button type="button" className="set-btn2" onClick={() => void list.refetch()}>
              {t('cnx.retry')}
            </button>
          }
        />
      </Shell>
    );

  // catalog โหลด/ล้ม = ห้ามตกไปเป็น "ไม่เชื่อม" ที่กดได้ (QA ST7-T20)
  if (!notInPlan && catalog.isLoading)
    return (
      <Shell>
        <div className="cnx-msg">{t('cnx.loading')}</div>
      </Shell>
    );
  if (!notInPlan && catalog.isError)
    return (
      <Shell>
        <EmptyState
          icon="triangle-alert"
          title={t('cnx.loadError')}
          action={
            <button type="button" className="set-btn2" onClick={() => void catalog.refetch()}>
              {t('cnx.retry')}
            </button>
          }
        />
      </Shell>
    );
  if (want && !wanted && !notInPlan)
    return (
      <Shell>
        <EmptyState icon="unplug" title={t('conn.gone.title')} description={t('conn.gone.desc')} />
      </Shell>
    );

  const noneOn = !anyConn;
  // ต้นแบบ/spec/07 §1: การ์ดเรียงตามตัวอักษร รวม "API ทั่วไป" (เห็นเฉพาะผู้ที่เข้าหน้า Open API ได้)
  const apiName = t('cnx.apiCard.n');
  const items: (Adapter | 'api')[] = [...adapters];
  if (canWrite) {
    const at = items.findIndex(
      (a) =>
        a !== 'api' &&
        adapterName(t, a.key, a.displayName, a.demo).localeCompare(apiName, 'th') > 0,
    );
    items.splice(at < 0 ? items.length : at, 0, 'api');
  }
  return (
    <section className="cnx" aria-label={t('cnx.title')}>
      <div className="cnx-hd">
        <h2>{t('cnx.title')}</h2>
        <span>{t('cnx.sub')}</span>
      </div>
      <div className="cnx-grid">
        <Card
          on={noneOn}
          icon="file-check"
          name={t('cnx.none.n')}
          desc={t('cnx.none.d')}
          meta={t(noneOn ? 'cnx.none.metaOn' : 'cnx.none.metaOff')}
          badge={
            noneOn ? (
              <Badge label={t('cnx.none.on')} tone="ok" icon="check" />
            ) : (
              <Badge label={t(OFF_BADGE.k)} tone={OFF_BADGE.tone} icon={OFF_BADGE.i} />
            )
          }
        >
          <button
            type="button"
            className="cnx-tog"
            disabled={noneOn || !canWrite}
            onClick={(e) => {
              e.stopPropagation();
              if (!noneOn) setDisc(conns);
            }}
          >
            <Icon n={noneOn ? 'check' : 'undo-2'} s={16} />
            {t(noneOn ? 'cnx.none.on' : 'cnx.none.use')}
          </button>
        </Card>
        {!notInPlan &&
          items.map((a) => {
            if (a === 'api') return <ApiCard key="api" onGo={() => go('/settings/api')} />;
            const c = connOf(a.key);
            const n = adapterName(t, a.key, a.displayName, a.demo);
            const b = c ? (STATUS_BADGE[c.status] ?? OFF_BADGE) : OFF_BADGE;
            const on = c?.status === 'ACTIVE';
            // เชื่อมได้ครั้งละ 1 ระบบ (ขอบเขต "ทุกนิติบุคคล") — มีระบบอื่นอยู่ = ต้องตัดก่อน
            const other = !c && conns.some((x) => !x.companyId);
            // P1-ST5-T01b ประกาศใน catalog แต่ยังไม่มี adapter — การ์ดตามต้นแบบ ปุ่มเชื่อมต่อปิด [DECISION spec/12 §3]
            const soon = a.availability === 'COMING_SOON' && !c;
            return (
              <Card
                key={a.key}
                on={!!c}
                icon={ICON[a.key] ?? 'database'}
                name={n}
                desc={adapterDesc(t, a)}
                meta={soon ? t('cnx.meta.soon') : <CardMeta c={c} />}
                badge={<Badge label={t(b.k)} tone={b.tone} icon={b.i} />}
                onPick={() => setSel(a.key)}
              >
                {canWrite && (
                  <button
                    type="button"
                    className="cnx-tog"
                    disabled={soon || other || resume.isPending}
                    title={soon ? t('cnx.soon') : other ? t('cnx.oneAtATime') : undefined}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSel(a.key);
                      if (on && c) setDisc([c]);
                      else if (c) startResume(c);
                      else setConnectFor(a);
                    }}
                  >
                    <Icon n={on ? 'unplug' : 'plug'} s={16} />
                    {t(on ? 'cnx.disconnect' : 'cnx.connect')}
                  </button>
                )}
                {canWrite && (
                  <button
                    type="button"
                    className="cnx-ghost"
                    disabled={health.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (c) health.mutate(c);
                      else setToast(t('cnx.toast.connectFirst', { n }));
                    }}
                  >
                    {t('cnx.test')}
                  </button>
                )}
                <button
                  type="button"
                  className="cnx-ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSel(a.key);
                    setTab('log');
                  }}
                >
                  {t('cnx.viewLog')}
                </button>
              </Card>
            );
          })}
      </div>
      {notInPlan && <div className="cnx-note">{t('cnx.notInPlan')}</div>}
      {selConn && selAdapter && (
        <Detail
          key={selConn.id}
          c={selConn}
          adapter={selAdapter}
          tab={tab}
          setTab={setTab}
          canWrite={canWrite}
          onToast={setToast}
          onConnect={() => startResume(selConn)}
        />
      )}
      {/* ช่องทางส่งข้อความ (ต้นแบบ st.others: การ์ด LINE Official Account) — ST3-T21 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 12 }}>
        <LineOaCard canWrite={canWrite} onToast={(m, err) => setToast(m, err)} />
      </div>
      {canWrite && (
        <div className="cnx-api">
          <span className="cnx-ico">
            <Icon n="code-xml" s={18} />
          </span>
          <div className="cnx-api__t">
            <span style={{ fontWeight: 600 }}>{t('cnx.api.t')}</span>
            <span style={{ color: '#3B424C' }}>{t('cnx.api.d')}</span>
          </div>
          <button type="button" className="cnx-tog" onClick={() => go('/settings/api')}>
            {t('cnx.api.go')}
            <Icon n="arrow-right" s={16} />
          </button>
        </div>
      )}
      {connectFor && (
        <ConnectDialog
          adapter={connectFor}
          onClose={() => setConnectFor(null)}
          onDone={(msg, err) => {
            setConnectFor(null);
            refresh();
            setToast(msg, err);
          }}
        />
      )}
      <ReasonDialog
        open={!!disc}
        title={t('cnx.dlg.discT', {
          n: (disc ?? []).map((c) => adapterName(t, c.adapterKey, c.displayName)).join(', '),
        })}
        description={t('cnx.dlg.discD')}
        label={t('cnx.reason')}
        placeholder={t('cnx.reasonPh')}
        okLabel={t('cnx.disconnect')}
        okIcon="unplug"
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={disconnect.isPending}
        error={problemText(disconnect.error, t)}
        onClose={() => {
          setDisc(null);
          disconnect.reset();
        }}
        onOk={(reason) => disc && disconnect.mutate({ list: disc, reason })}
      />
      <ReasonDialog
        open={!!resumeFor}
        title={t('cnx.dlg.resumeT', {
          n: resumeFor ? adapterName(t, resumeFor.adapterKey, resumeFor.displayName) : '',
        })}
        description={t('cnx.dlg.resumeD')}
        label={t('cnx.reason')}
        placeholder={t('cnx.dlg.resumePh')}
        okLabel={t('cnx.connect')}
        okIcon="plug"
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={resume.isPending}
        error={null}
        onClose={() => setResumeFor(null)}
        onOk={(reason) => resumeFor && resume.mutate({ c: resumeFor, reason })}
      />
      <Toast
        message={toastMsg?.m ?? null}
        tone={toastMsg?.err ? 'err' : 'ok'}
        onClose={() => setToast(null)}
        closeLabel={t('drawer.close')}
      />
    </section>
  );
}

function healthFail(t: T, e: unknown): string {
  if (e instanceof ApiError && e.problem.code === 'connector_health_failed') {
    const code = (e.problem as { healthCode?: string }).healthCode ?? '';
    return t('cnx.toast.healthFailed', { code: healthText(t, code) });
  }
  return problemText(e, t) ?? '';
}

/** ST8-T03 รหัสผลทดสอบการเชื่อมต่อ → ข้อความไทย (ไม่รู้จัก = รหัสเดิม) */
const HEALTH_CODES: Record<string, MessageKey> = {
  unreachable: 'cnx.hc.unreachable',
  timeout: 'cnx.hc.timeout',
  service_unavailable: 'cnx.hc.service_unavailable',
  unauthorized: 'cnx.hc.unauthorized',
  plan_unsupported: 'cnx.hc.plan_unsupported',
  credentials_missing: 'cnx.hc.credentials_missing',
  config_missing: 'cnx.hc.config_missing',
  url_not_allowed: 'cnx.hc.url_not_allowed',
  // ST8-T04 รอบดึง SO หยุด connector เพราะแหล่งข้อมูลผิดโครงสร้าง
  source_not_found: 'cnx.hc.source_not_found',
  source_columns_missing: 'cnx.hc.source_columns_missing',
};
export function healthText(t: T, code: string | null | undefined): string {
  const k = code ? HEALTH_CODES[code] : undefined;
  return k ? t(k) : (code ?? '');
}

/** ERROR เพราะปลายทางไม่ตอบ (TRANSIENT — ระบบกู้คืนเอง) หรือ key (AUTH — คนต้องแก้) */
function errorOf(c: Connector): { code: string; down: boolean } {
  const e = (c.lastHealthError ?? null) as { code?: string; errorClass?: string } | null;
  return { code: String(e?.code ?? c.statusReason ?? ''), down: e?.errorClass === 'TRANSIENT' };
}

/** ST8-T03 ชื่อช่องค่าตั้งของ adapter เป็นภาษาไทย (ไม่รู้จัก = ชื่อช่อง) */
const FIELD_LABELS: Record<string, MessageKey> = {
  apiKey: 'cnx.fl.apiKey',
  environment: 'cnx.fl.environment',
  baseUrl: 'cnx.fl.baseUrl',
  healthTransactionNo: 'cnx.fl.healthTransactionNo',
  salePerson: 'cnx.fl.salePerson',
  sqlServer: 'cnx.fl.sqlServer',
  sqlDatabase: 'cnx.fl.sqlDatabase',
  sqlUser: 'cnx.fl.sqlUser',
  sqlPassword: 'cnx.fl.sqlPassword',
  inboundSecret: 'cnx.fl.inboundSecret',
  webhookSecret: 'cnx.fl.webhookSecret',
  contactMatch: 'cnx.fl.contactMatch',
};
export function fieldLabel(t: T, key: string): string {
  const k = FIELD_LABELS[key];
  return k ? t(k) : key;
}

/** ST8-T16 ป้ายของตัวเลือกในช่องค่าตั้ง (`cnx.opt.<ช่อง>.<ค่า>` — ไม่รู้จัก = ค่าเดิม) */
export function optionLabel(t: T, key: string, value: string): string {
  const k = `cnx.opt.${key}.${value}` as MessageKey;
  return t(k) === k ? value : t(k);
}

function Shell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <section className="set-card">
      <div className="set-card__hd">
        <h2>{t('set.menu.conn')}</h2>
      </div>
      {children}
    </section>
  );
}

/** การ์ดระบบ (ต้นแบบ st.conns — 14px radius, เส้นน้ำเงิน + เงา 1px เมื่อเชื่อมอยู่) */
function Card({
  on,
  icon,
  name,
  desc,
  meta,
  badge,
  onPick,
  children,
}: {
  on: boolean;
  icon: string;
  name: string;
  desc: string;
  meta: ReactNode;
  badge: ReactNode;
  onPick?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="cnx-card"
      data-on={on || undefined}
      data-testid="connector-card"
      onClick={onPick}
      role={onPick ? 'group' : undefined}
      aria-label={name}
    >
      <div className="cnx-card__hd">
        <span className="cnx-ico">
          <Icon n={icon} s={18} />
        </span>
        <span className="cnx-card__n">{name}</span>
        {badge}
      </div>
      <span style={{ color: '#3B424C' }}>{desc}</span>
      <span className="cnx-card__meta">{meta}</span>
      <div className="cnx-card__acts">{children}</div>
    </div>
  );
}

function CardMeta({ c }: { c?: Connector }) {
  const { t, lang } = useI18n();
  const last = useQuery({
    queryKey: ['connector-commands', c?.id, 'DONE1'],
    queryFn: () =>
      unwrap(
        api.GET('/v1/connectors/{id}/commands', {
          params: { path: { id: c!.id }, query: { status: 'DONE', limit: 1 } },
        }),
      ),
    enabled: c?.status === 'ACTIVE',
    retry: false,
  });
  if (!c) return <>{t('cnx.meta.off')}</>;
  if (c.status === 'ERROR')
    return (
      <>
        {errorOf(c).down
          ? t('cnx.meta.errorDown', { code: healthText(t, errorOf(c).code) })
          : t('cnx.meta.error', { code: healthText(t, errorOf(c).code) })}
      </>
    );
  if (c.status === 'PAUSED') return <>{t('cnx.meta.paused')}</>;
  const done = last.data?.data[0];
  return (
    <>
      {done
        ? t('cnx.meta.synced', { d: formatDateTime(done.doneAt ?? done.updatedAt, lang) })
        : t('cnx.meta.noSync')}
    </>
  );
}

/** การ์ด "API ทั่วไป" (ต้นแบบ: ป้าย Open API + จำนวน key/webhook + "ไปหน้า Open API") */
function ApiCard({ onGo }: { onGo: () => void }) {
  const { t } = useI18n();
  const keys = useQuery({
    queryKey: ['cnx-api-keys'],
    queryFn: () => unwrap(api.GET('/v1/api-keys')),
    retry: false,
  });
  const hooks = useQuery({
    queryKey: ['cnx-webhooks'],
    queryFn: () => unwrap(api.GET('/v1/webhooks')),
    retry: false,
  });
  // ต้นแบบ: key สถานะ "ใช้งาน" · webhook ที่ไม่ "ปิด"
  const nk = (keys.data?.data ?? []).filter((k) =>
    ['active', 'expiring', 'rotating'].includes(k.status),
  ).length;
  const nh = (hooks.data?.data ?? []).filter((h) => h.status !== 'disabled').length;
  return (
    <Card
      on={false}
      icon="webhook"
      name={t('cnx.apiCard.n')}
      desc={t('cnx.apiCard.d')}
      meta={t('cnx.apiCard.meta', { k: nk, h: nh })}
      badge={<Badge label="Open API" tone="info" icon="code-xml" />}
    >
      <button
        type="button"
        className="cnx-tog"
        onClick={(e) => {
          e.stopPropagation();
          onGo();
        }}
      >
        <Icon n="arrow-right" s={16} />
        {t('cnx.api.go')}
      </button>
    </Card>
  );
}

/** กล่อง "ตั้งค่า {ระบบ}" (ต้นแบบ st.cd) — แท็บ การจับคู่และเลขเอกสาร / บันทึกการซิงก์ */
function Detail({
  c,
  adapter,
  tab,
  setTab,
  canWrite,
  onToast,
  onConnect,
}: {
  c: Connector;
  adapter: Adapter;
  tab: Tab;
  setTab: (t: Tab) => void;
  canWrite: boolean;
  onToast: (m: string, err?: boolean) => void;
  onConnect: () => void;
}) {
  const { t } = useI18n();
  const n = adapterName(t, c.adapterKey, c.displayName, adapter.demo);
  return (
    <div className="cnx-cd" data-testid="connector-detail">
      <div className="set-tabs-hd">
        <div className="cnx-cd__t">
          <h3>{t('cnx.cd.title', { n })}</h3>
          {c.status !== 'ACTIVE' && (
            <span>
              {c.status === 'ERROR'
                ? errorOf(c).down
                  ? t('cnx.cd.errorDown', { code: healthText(t, errorOf(c).code) })
                  : t('cnx.cd.error', { code: healthText(t, errorOf(c).code) })
                : c.activatedAt
                  ? t('cnx.cd.paused')
                  : t('cnx.cd.off')}
            </span>
          )}
        </div>
        <div className="set-tabs" role="tablist">
          {(
            [
              ['map', 'cnx.tab.map'],
              ['log', 'cnx.tab.log'],
              ['hist', 'cnx.tab.hist'],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(l)}
            </button>
          ))}
        </div>
      </div>
      {adapter.setupFlow && <SetupChecklist c={c} />}
      {tab === 'map' && (
        <MapTab c={c} n={n} adapter={adapter} canWrite={canWrite} onToast={onToast} />
      )}
      {tab === 'log' && <LogTab c={c} n={n} canWrite={canWrite} onConnect={onConnect} />}
      {tab === 'hist' && (
        <div className="cnx-map">
          <HistoryTab
            path="/v1/connectors/{id}/history"
            id={c.id}
            fieldLabel={(k) => {
              const key = `cnx.hf.${k}` as MessageKey;
              return t(key) === key ? k : t(key);
            }}
            describe={(r) => {
              const key = `cnx.ha.${r.action}` as MessageKey;
              if (t(key) === key) return undefined;
              const bad = /error|disconnected|revoked|abandoned|skipped/.test(r.action);
              return {
                title: t(key),
                tone: bad ? 'warn' : 'ok',
                icon: bad ? 'triangle-alert' : 'check',
              };
            }}
          />
        </div>
      )}
    </div>
  );
}

const SETUP_ICON: Record<string, { i: string; c: string }> = {
  done: { i: 'circle-check', c: '#17733F' },
  todo: { i: 'circle', c: '#6B7280' },
  warn: { i: 'triangle-alert', c: '#8F5500' },
  not_needed: { i: 'minus', c: '#6B7280' },
};

/**
 * P1-ST5-T06 ขั้นตั้งค่า connector บัญชี (credential → ทดสอบ sandbox → ทดสอบ → ผังรหัส → วันที่เริ่มซิงก์ → เปิดใช้) —
 * ต้นแบบไม่มีส่วนนี้: ประกอบจากรายการ/ป้ายของกล่อง "ตั้งค่า {ระบบ}" [DECISION — lead 30 พ.ย. 2569, ย้อนได้ — spec/12 §3]
 * ผังรหัสไม่ครบ = เตือน (ไม่ขวางการเปิดใช้/ออกเอกสาร — docs/04 G3)
 */
function SetupChecklist({ c }: { c: Connector }) {
  const { t, lang } = useI18n();
  const q = useQuery({
    queryKey: ['connectors', c.id, 'setup', c.version],
    queryFn: () => unwrap(api.GET('/v1/connectors/{id}/setup', { params: { path: { id: c.id } } })),
    retry: false,
  });
  if (!q.data) return null;
  const steps = q.data.steps.filter((x) => x.state !== 'not_needed');
  return (
    <div className="cnx-setup" data-testid="connector-setup">
      <span className="cnx-f__l">{t('cnx.setup.title')}</span>
      <ol className="cnx-setup__list">
        {steps.map((x) => {
          const ic = SETUP_ICON[x.state] ?? SETUP_ICON.todo!;
          return (
            <li key={x.key} data-state={x.state}>
              <Icon n={ic.i} s={16} style={{ color: ic.c }} />
              <span>{t(`cnx.setup.s.${x.key}` as MessageKey)}</span>
              {x.state === 'warn' ? (
                <span className="cnx-setup__h">{t('cnx.setup.mappingWarn')}</span>
              ) : x.at && x.state === 'done' ? (
                <span className="cnx-setup__h">
                  {x.key === 'sync_from_date'
                    ? thDate(x.at.slice(0, 10), lang)
                    : formatDateTime(x.at, lang)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {q.data.blockers.length > 0 && (
        <span className="cnx-f__h">
          {q.data.blockers.map((b) => t(`cnx.setup.b.${b}` as MessageKey)).join(' · ')}
        </span>
      )}
    </div>
  );
}

/** วันที่แบบต้นแบบ "1 พ.ย. 2569" จาก YYYY-MM-DD */
export const thDate = (d: string, lang: Parameters<typeof formatDate>[1]) =>
  formatDate(new Date(`${d}T00:00:00`), lang);

const todayTh = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

function MapTab({
  c,
  n,
  adapter,
  canWrite,
  onToast,
}: {
  c: Connector;
  n: string;
  adapter: Adapter;
  canWrite: boolean;
  onToast: (m: string, err?: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const qc = useQueryClient();
  const id = useId();
  const [from, setFrom] = useState(c.syncFromDate ?? '');
  const [rotOpen, setRotOpen] = useState(false);
  const [inb, setInb] = useState<'rotate' | 'revoke' | null>(null);
  const [secret, setSecret] = useState<{ url: string; copied: boolean } | null>(null);
  const [numTo, setNumTo] = useState<'TMS' | 'ERP' | null>(null);
  /** ST7-T21 capability แบบ opt-in ที่กำลังจะเปิด (รอเหตุผล) */
  const [capOn, setCapOn] = useState<string | null>(null);
  useEffect(() => setFrom(c.syncFromDate ?? ''), [c.syncFromDate]);
  // #89 (PO 24 พ.ย. 2569) หน่วงเวลาตรวจเทียบหลังส่ง 0–1440 นาที — ช่องแบบ "วันที่เริ่มซิงก์" บันทึกเมื่อออกจากช่อง
  const [delay, setDelay] = useState(String(c.afterPushReconcileDelayMinutes ?? 0));
  useEffect(
    () => setDelay(String(c.afterPushReconcileDelayMinutes ?? 0)),
    [c.afterPushReconcileDelayMinutes],
  );
  const ifMatch = { 'If-Match': `"${c.version}"` } as never;
  const done = () => void qc.invalidateQueries({ queryKey: ['connectors'] });
  const patch = useMutation({
    // D-67 (review H1): แก้ค่าตั้ง (เช่น baseUrl) ต้องยืนยัน 2FA — API ตอบ step_up_required → กล่องยืนยัน
    mutationFn: (body: Schemas['UpdateConnectorDto']) =>
      withStepUp((su) =>
        unwrap(
          api.PATCH('/v1/connectors/{id}', {
            params: { path: { id: c.id }, header: ifMatch },
            headers: stepUpHeaders(su),
            body,
          }),
        ),
      ),
    onSuccess: () => {
      setCapOn(null);
      done();
      onToast(t('cnx.toast.saved'));
    },
    onError: (e) => {
      done();
      onToast(problemText(e, t) ?? '', true);
    },
  });
  // ST7-T17 ผู้ออกเลขเอกสาร = เจ้าของเอกสารภาษี (PUT system-of-record — เหตุผลบังคับ)
  const sor = useMutation({
    mutationFn: (body: Schemas['UpdateSystemOfRecordDto']) =>
      unwrap(
        api.PUT('/v1/connectors/{id}/system-of-record', {
          params: { path: { id: c.id }, header: ifMatch },
          body,
        }),
      ),
    onSuccess: () => {
      setNumTo(null);
      done();
      onToast(t('cnx.toast.saved'));
    },
    onError: () => done(),
  });
  const owner = c.systemOfRecord.taxDocumentOwner;
  const inbound = useMutation({
    mutationFn: async ({ kind, reason }: { kind: 'rotate' | 'revoke'; reason: string }) => {
      if (kind === 'rotate') {
        // D-67: คำตอบมี token ของ URL ขาเข้า — ต้องยืนยัน 2FA
        const r = await withStepUp((su) =>
          unwrap(
            api.POST('/v1/connectors/{id}/inbound-token/rotate', {
              params: { path: { id: c.id }, header: ifMatch },
              headers: stepUpHeaders(su),
              body: { reason },
            }),
          ),
        );
        return r.url;
      }
      await unwrap(
        api.POST('/v1/connectors/{id}/inbound-token/revoke', {
          params: { path: { id: c.id }, header: ifMatch },
          body: { reason },
        }),
      );
      return null;
    },
    onSuccess: (url) => {
      setInb(null);
      done();
      if (url) setSecret({ url, copied: false });
      else onToast(t('cnx.toast.inboundRevoked'));
    },
    onError: () => done(),
  });

  const secrets = adapter.configFields.filter((f) => f.secret);
  const caps = c.capabilitiesSupported;
  const badDate = !!from && from > todayTh();
  const delayN = Number(delay);
  const badDelay = !/^\d{1,4}$/.test(delay.trim()) || delayN > 1440;
  return (
    <div className="cnx-map">
      <label className="cnx-f" htmlFor={`${id}-from`} style={{ maxWidth: 280 }}>
        <span className="cnx-f__l">{t('cnx.f.syncFrom')}</span>
        <input
          id={`${id}-from`}
          type="date"
          className="cnx-in"
          value={from}
          max={todayTh()}
          disabled={!canWrite || patch.isPending}
          onChange={(e) => setFrom(e.target.value)}
          onBlur={() => {
            if (badDate || from === (c.syncFromDate ?? '')) return;
            patch.mutate({ syncFromDate: from || null });
          }}
        />
        <span className="cnx-f__h" style={badDate ? { color: '#B3322A' } : undefined}>
          {badDate
            ? t('cnx.f.syncFromFuture')
            : from
              ? t('cnx.f.syncFromOn', { d: thDate(from, lang) })
              : t('cnx.f.syncFromHint')}
        </span>
      </label>

      {caps.includes('fetchDocument') && (
        <label className="cnx-f" htmlFor={`${id}-delay`} style={{ maxWidth: 280 }}>
          <span className="cnx-f__l">{t('cnx.f.rcDelay')}</span>
          <input
            id={`${id}-delay`}
            type="number"
            inputMode="numeric"
            min={0}
            max={1440}
            step={1}
            className="cnx-in"
            value={delay}
            disabled={!canWrite || patch.isPending}
            onChange={(e) => setDelay(e.target.value)}
            onBlur={() => {
              if (badDelay || delayN === (c.afterPushReconcileDelayMinutes ?? 0)) return;
              // review L7: บันทึกไม่สำเร็จ (รวมยกเลิกยืนยัน 2FA) → กลับเป็นค่าที่บันทึกไว้ + แจ้ง
              patch.mutate(
                { afterPushReconcileDelayMinutes: delayN },
                {
                  onError: (e) => {
                    setDelay(String(c.afterPushReconcileDelayMinutes ?? 0));
                    onToast(problemText(e, t) ?? t('cnx.f.rcDelayFail'), true);
                  },
                },
              );
            }}
          />
          <span className="cnx-f__h" style={badDelay ? { color: '#B3322A' } : undefined}>
            {badDelay
              ? t('cnx.f.rcDelayBad')
              : delayN === 0
                ? t('cnx.f.rcDelayNow', { n })
                : t('cnx.f.rcDelayHint', { m: delayN, n })}
          </span>
        </label>
      )}

      <div className="cnx-f" data-testid="numbering-owner">
        <Radio
          label={t('cnx.f.numOwner')}
          options={[
            { v: 'TMS', l: t('cnx.num.tms', { n }) },
            { v: 'ERP', l: t('cnx.num.erp', { n }) },
          ]}
          value={owner}
          disabled={!canWrite || sor.isPending || !!adapter.fixedTaxDocumentOwner}
          onChange={(v) => v !== owner && setNumTo(v as 'TMS' | 'ERP')}
        />
        <span className="cnx-f__h">
          {adapter.fixedTaxDocumentOwner && <>{t('cnx.num.fixed', { n })} · </>}
          {t(
            owner === 'ERP'
              ? 'cnx.num.erpHint'
              : owner === 'TMS'
                ? 'cnx.num.tmsHint'
                : 'cnx.num.noneHint',
            { n },
          )}
        </span>
      </div>

      <MappingTable c={c} name={n} canWrite={canWrite} />

      <div className="cnx-f">
        <span className="cnx-f__l">{t('cnx.f.cred')}</span>
        <div className="cnx-box">
          {secrets.map((f) => {
            const set = c.credentialKeys.includes(f.key);
            return (
              <div key={f.key} className="cnx-row" data-testid="credential-row">
                <span className="cnx-row__k">{f.key}</span>
                <span className="cnx-row__v">
                  {set ? MASK : t('cnx.cred.unset')}
                  {set && c.credentialsUpdatedAt && (
                    <span className="cnx-row__s">
                      {t('cnx.cred.updated', { d: formatDateTime(c.credentialsUpdatedAt, lang) })}
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
        {canWrite && (
          <div>
            <button type="button" className="set-btn2" onClick={() => setRotOpen(true)}>
              <Icon n="key-round" s={16} />
              {t('cnx.cred.rotate')}
            </button>
          </div>
        )}
      </div>

      <div className="cnx-f">
        <span className="cnx-f__l">{t('cnx.f.caps')}</span>
        <div className="cnx-box">
          {caps.map((k) => {
            const on = c.capabilitiesEnabled.includes(k);
            return (
              <div key={k} className="cnx-row">
                <span style={{ flex: 1 }}>{t(`cnx.cap.${k}` as MessageKey)}</span>
                <Toggle
                  on={on}
                  label={t(`cnx.cap.${k}` as MessageKey)}
                  disabled={!canWrite || patch.isPending}
                  onChange={() => {
                    // ST7-T21 เปิด capability แบบ opt-in ต้องมีเหตุผล (API 422 ถ้าไม่มี) — ถามด้วย dialog เหตุผลแบบเดิมของหน้านี้
                    if (!on && OPT_IN_CAPABILITIES.includes(k)) {
                      patch.reset();
                      setCapOn(k);
                      return;
                    }
                    patch.mutate({
                      capabilitiesEnabled: on
                        ? c.capabilitiesEnabled.filter((x) => x !== k)
                        : [...c.capabilitiesEnabled, k],
                    });
                  }}
                />
              </div>
            );
          })}
          {/* ST8-T03 ที่ระบบนี้ประกาศแต่ยังไม่ได้ทำ — เปิดไม่ได้ */}
          {(c.capabilitiesPending ?? []).map((k) => (
            <div key={k} className="cnx-row" data-testid="capability-pending">
              <span style={{ flex: 1 }}>{t(`cnx.cap.${k}` as MessageKey)}</span>
              <Badge label={t('cnx.cap.pending')} tone={OFF_BADGE.tone} icon="clock" />
            </div>
          ))}
        </div>
      </div>

      {c.inbound.supported && (
        <div className="cnx-f">
          <span className="cnx-f__l">{t('cnx.f.inbound')}</span>
          <div className="cnx-box">
            <div className="cnx-row">
              <span className="cnx-row__v" style={{ flex: 1 }}>
                {c.inbound.tokenPrefix
                  ? `/v1/inbound/${c.adapterKey}/${c.inbound.tokenPrefix}${MASK}`
                  : t('cnx.inbound.none')}
                {c.inbound.tokenRotatedAt && c.inbound.tokenPrefix && (
                  <span className="cnx-row__s">
                    {t('cnx.inbound.rotated', {
                      d: formatDateTime(c.inbound.tokenRotatedAt, lang),
                    })}
                  </span>
                )}
              </span>
              {canWrite && (
                <span style={{ display: 'flex', gap: 4 }}>
                  <button type="button" className="set-btn2" onClick={() => setInb('rotate')}>
                    <Icon n="refresh-cw" s={16} />
                    {t(c.inbound.tokenPrefix ? 'cnx.inbound.rotate' : 'cnx.inbound.issue')}
                  </button>
                  {c.inbound.tokenPrefix && (
                    <button type="button" className="cnx-ghost" onClick={() => setInb('revoke')}>
                      {t('cnx.inbound.revoke')}
                    </button>
                  )}
                </span>
              )}
            </div>
          </div>
          <span className="cnx-f__h">{t('cnx.inbound.hint')}</span>
        </div>
      )}

      {rotOpen && (
        <ConnectDialog
          adapter={adapter}
          rotate={c}
          onClose={() => setRotOpen(false)}
          onDone={(msg) => {
            setRotOpen(false);
            done();
            onToast(msg);
          }}
        />
      )}
      <ReasonDialog
        open={!!numTo}
        title={t('cnx.dlg.numT')}
        description={`${numTo ? t(numTo === 'ERP' ? 'cnx.num.erp' : 'cnx.num.tms', { n }) : ''} · ${t('cnx.dlg.numD', { n })}`}
        label={t('cnx.reason')}
        placeholder={t('cnx.reasonPh')}
        okLabel={t('common.save')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={sor.isPending}
        error={problemText(sor.error, t)}
        onClose={() => {
          setNumTo(null);
          sor.reset();
        }}
        onOk={(reason) => numTo && sor.mutate({ taxDocumentOwner: numTo, reason })}
      />
      <ReasonDialog
        open={!!capOn}
        title={t('cnx.dlg.capOnT', { cap: capOn ? t(`cnx.cap.${capOn}` as MessageKey) : '' })}
        description={t('cnx.dlg.capOnD', { n })}
        label={t('cnx.reason')}
        placeholder={t('cnx.reasonPh')}
        okLabel={t('cnx.dlg.capOnOk')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={patch.isPending}
        error={capOn ? problemText(patch.error, t) : undefined}
        onClose={() => {
          setCapOn(null);
          patch.reset();
        }}
        onOk={(reason) =>
          capOn &&
          patch.mutate({
            capabilitiesEnabled: [...c.capabilitiesEnabled, capOn] as typeof c.capabilitiesEnabled,
            reason,
          })
        }
      />
      <ReasonDialog
        open={!!inb}
        title={t(inb === 'revoke' ? 'cnx.dlg.inRevokeT' : 'cnx.dlg.inRotateT')}
        description={t(inb === 'revoke' ? 'cnx.dlg.inRevokeD' : 'cnx.dlg.inRotateD')}
        label={t('cnx.reason')}
        placeholder={t('cnx.reasonPh')}
        okLabel={t(inb === 'revoke' ? 'cnx.inbound.revoke' : 'cnx.inbound.rotate')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('drawer.close')}
        busy={inbound.isPending}
        error={problemText(inbound.error, t)}
        onClose={() => {
          setInb(null);
          inbound.reset();
        }}
        onOk={(reason) => inb && inbound.mutate({ kind: inb, reason })}
      />
      {secret && (
        <SecretDialog
          title={t('cnx.secret.title')}
          sub={t('cnx.secret.sub')}
          warn={t('cnx.secret.warn')}
          label={t('cnx.secret.label')}
          value={secret.url}
          copied={secret.copied}
          onCopy={() => {
            void navigator.clipboard?.writeText(secret.url).catch(() => undefined);
            setSecret({ ...secret, copied: true });
          }}
          onClose={() => setSecret(null)}
        />
      )}
    </div>
  );
}

function LogTab({
  c,
  n,
  canWrite,
  onConnect,
}: {
  c: Connector;
  n: string;
  canWrite: boolean;
  onConnect: () => void;
}) {
  const { t, lang } = useI18n();
  const q = useQuery({
    queryKey: ['connector-commands', c.id],
    queryFn: () =>
      unwrap(api.GET('/v1/connectors/{id}/commands', { params: { path: { id: c.id } } })),
  });
  const [view, setView] = useState<{ title: string; sub: string; json: string } | null>(null);
  const [toast, setToast] = useState<{ m: string; err: boolean } | null>(null);
  const rows: Command[] = q.data?.data ?? [];
  // ST7-T19 "ดู payload" (ต้นแบบ l.view → PL): request/response ของคำสั่งจาก sync log (ตัด secret แล้ว — ST7-T16)
  const scopes = useMe().data?.scopes ?? [];
  // review H1: body มียอดเงิน — ไม่มีสิทธิ์ดูราคาของเอกสารชนิดนั้น = API ไม่ส่ง body → ไม่แสดงปุ่ม
  const canView = (r: Command) => bodyScopes(r.entityType).every((x) => can(scopes, x));
  const open = async (r: Command) => {
    let sub = `${operationLabel(t, r.operation)} · ${docLabel(t, r)} · ${formatDateTime(r.createdAt, lang)}`;
    const title = t('cnx.pl.title', { n });
    try {
      // review L4: ไล่ cursor ของ sync log (สูงสุด 4 หน้า × 50 ครั้ง) — เกินแล้วบอกว่ามีต่อ
      const all: SyncLog[] = [];
      let cursor: string | undefined;
      let more = false;
      for (let i = 0; i < 4; i++) {
        const page = await unwrap(
          api.GET('/v1/connectors/{id}/sync-log', {
            params: {
              path: { id: c.id },
              query: { commandId: r.id, limit: 50, ...(cursor ? { cursor } : {}) },
            },
          }),
        );
        all.push(...page.data);
        more = page.hasMore && !!page.nextCursor;
        if (!more) break;
        cursor = page.nextCursor ?? undefined;
      }
      if (more) sub += ` · ${t('cnx.pl.more', { n: all.length })}`;
      setView({ title, sub, json: payloadJson(all) ?? t('cnx.pl.none') });
    } catch (e) {
      const m = problemText(e, t);
      if (m) setToast({ m, err: true });
    }
  };
  if (q.isLoading) return <div className="cnx-msg">{t('cnx.loading')}</div>;
  if (q.isError) return <div className="cnx-msg">{t('cnx.loadError')}</div>;
  if (!rows.length)
    return (
      <div className="cnx-empty">
        <Icon n="unplug" s={40} style={{ color: '#C9CDC3' }} />
        <div className="cnx-empty__t">{t('cnx.log.empty')}</div>
        <div style={{ color: '#3B424C' }}>{t('cnx.log.emptyD', { n })}</div>
        {canWrite && c.status !== 'ACTIVE' && (
          <button type="button" className="cnx-tog cnx-tog--lg" onClick={onConnect}>
            <Icon n="plug" s={16} />
            {t('cnx.connect')}
          </button>
        )}
      </div>
    );
  return (
    <div className="set-scroll">
      <table className="cnx-tbl">
        <thead>
          <tr>
            <th>{t('cnx.log.time')}</th>
            <th>{t('cnx.log.doc')}</th>
            <th>{t('cnx.log.action')}</th>
            <th>{t('cnx.log.result')}</th>
            <th style={{ textAlign: 'right' }}>{t('cnx.log.payload')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const b = COMMAND_BADGE[r.status] ?? COMMAND_BADGE.PENDING!;
            return (
              <tr key={r.id}>
                <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(r.createdAt, lang)}</td>
                <td className="cnx-tbl__doc">{docLabel(t, r)}</td>
                <td>{operationLabel(t, r.operation)}</td>
                <td>
                  <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                    <Badge label={t(b.k)} tone={b.tone} icon={b.i} />
                    {r.errorCode && (
                      <span className="cnx-row__s">{commandErrorText(t, r.errorCode)}</span>
                    )}
                  </span>
                </td>
                <td style={{ textAlign: 'right' }}>
                  {canView(r) && (
                    <button type="button" className="cnx-pl" onClick={() => void open(r)}>
                      <Icon n="braces" s={16} />
                      {t('cnx.log.viewPayload')}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {view && (
        <PayloadDialog
          {...view}
          onClose={() => setView(null)}
          onCopy={() => {
            void navigator.clipboard?.writeText(view.json).catch(() => undefined);
            setToast({ m: t('whk.toast.payloadCopied'), err: false });
          }}
        />
      )}
      <Toast
        message={toast?.m ?? null}
        tone={toast?.err ? 'err' : 'ok'}
        onClose={() => setToast(null)}
        closeLabel={t('drawer.close')}
      />
    </div>
  );
}

/**
 * ST7-T19 การเรียกระบบบัญชีของคำสั่ง → JSON แบบต้นแบบ `{ request, response }` (หลายครั้ง = รายการเรียงตามเวลา) · ไม่มีการเรียก = null
 * body ที่เป็น JSON แสดงเป็น object (ไม่เป็นสตริงซ้อน) · ไม่มี header (ไม่เก็บ — ST7-T16)
 */
/** scope ราคาที่ต้องมีเพื่อดู body ของคำสั่งชนิดนี้ (ตรงกับ `bodyPriceScopes` ฝั่ง API) */
export function bodyScopes(entityType: string): string[] {
  if (entityType === 'invoice' || entityType === 'payment') return ['prices.sell:read'];
  if (entityType === 'settlement') return ['prices.buy:read'];
  return ['prices.sell:read', 'prices.buy:read'];
}

export function payloadJson(calls: readonly SyncLog[]): string | null {
  if (!calls.length) return null;
  const body = (v: string | null) => {
    if (v == null) return null;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return v;
    }
  };
  const one = (l: SyncLog) => ({
    request: { method: l.method, url: l.url, at: l.occurredAt, body: body(l.requestBody) },
    response: {
      status: l.statusCode,
      ...(l.errorCode ? { code: l.errorCode } : {}),
      durationMs: l.durationMs,
      body: body(l.responseBody),
    },
  });
  const list = [...calls].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).map(one);
  return JSON.stringify(list.length === 1 ? list[0] : list, null, 2);
}

/**
 * กรอก credential + ค่าตั้งของระบบ (ต้นแบบไม่มีหน้าจอนี้ — [DECISION spec/12 §3] ใช้ dialog + ช่องแบบหน้าตั้งค่า)
 * - เชื่อมต่อใหม่: สร้าง connector แล้วทดสอบ+เปิดใช้ทันที (ไม่ผ่าน = คงหยุดชั่วคราว แจ้งรหัสผล)
 * - `rotate`: เปลี่ยน key (แทนทั้งชุด) ต้องมีเหตุผล ≥ 10 ตัว — ค่าเดิมไม่แสดง
 */
function ConnectDialog({
  adapter,
  rotate,
  onClose,
  onDone,
}: {
  adapter: Adapter;
  rotate?: Connector;
  onClose: () => void;
  onDone: (msg: string, err?: boolean) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const qc = useQueryClient();
  const n = adapterName(t, adapter.key, adapter.displayName, adapter.demo);
  // เชื่อมต่อใหม่ = ทุกช่อง (ช่องลับ + ค่าตั้ง เช่น base URL ของ KRS — ST8-T03) · เปลี่ยน key = ช่องลับเท่านั้น
  // P1-ST5-T06 ระบบที่มี sandbox/production: เปลี่ยน key เลือก "ระบบที่เชื่อม" ได้ด้วย (sandbox → production ใช้ credential คนละชุด)
  const envSwitch = !!rotate && adapter.sandboxFirst;
  const fields = adapter.configFields.filter(
    (f) => f.secret || !rotate || (envSwitch && f.key === 'environment'),
  );
  const curEnv = ((rotate?.settings ?? {}) as Record<string, string | undefined>).environment;
  // P1-ST5-T06 ระบบที่มี sandbox/production เริ่มที่ sandbox (ต้องทดสอบ sandbox ผ่านก่อนเปิด production)
  const [v, setV] = useState<Record<string, string>>(
    adapter.sandboxFirst ? { environment: rotate ? (curEnv ?? 'sandbox') : 'sandbox' } : {},
  );
  // P1-ST5-T06 connector บัญชีต้องมีวันที่เริ่มซิงก์ก่อนเปิดใช้
  const needFrom = adapter.setupFlow && !rotate;
  const [from, setFrom] = useState('');
  const badFrom = !!from && from > todayTh();
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [limit, setLimit] = useState<ReturnType<typeof limitProblem>>(null);
  const [busy, setBusy] = useState(false);
  const missing =
    fields.some((f) => f.required && !v[f.key]?.trim()) || (needFrom && (!from || badFrom));
  const ok = !missing && !busy && (!rotate || reason.trim().length >= 10);

  async function submit() {
    if (!ok) return;
    setBusy(true);
    setErr(null);
    const pick = (secret: boolean) =>
      Object.fromEntries(
        adapter.configFields
          .filter((f) => f.secret === secret && (secret ? v[f.key] : v[f.key]?.trim()))
          .map((f) => [f.key, secret ? v[f.key]! : v[f.key]!.trim()]),
      );
    try {
      if (rotate) {
        // P1-ST5-T06 เปลี่ยนระบบที่เชื่อม (sandbox ↔ production) ไปพร้อม credential ในคำขอเดียว —
        // connector ที่เปิดอยู่จะหยุดรอเปิดใช้ใหม่ (ทดสอบกับปลายทางใหม่)
        const env =
          envSwitch && v.environment && v.environment !== curEnv
            ? (v.environment as 'sandbox' | 'production')
            : undefined;
        // D-67: ตั้ง/หมุน credential ต้องยืนยัน 2FA
        await withStepUp((su) =>
          unwrap(
            api.PUT('/v1/connectors/{id}/credentials', {
              params: {
                path: { id: rotate.id },
                header: { 'If-Match': `"${rotate.version}"` } as never,
              },
              headers: stepUpHeaders(su),
              body: {
                credentials: pick(true),
                reason: reason.trim(),
                ...(env ? { environment: env } : {}),
              },
            }),
          ),
        );
        onDone(t('cnx.toast.rotated', { n }));
        return;
      }
      // D-67: สร้างพร้อม credential ต้องยืนยัน 2FA
      const c = await withStepUp((su) =>
        unwrap(
          api.POST('/v1/connectors', {
            headers: stepUpHeaders(su),
            body: {
              adapterKey: adapter.key,
              credentials: pick(true),
              settings: pick(false),
              ...(needFrom ? { syncFromDate: from } : {}),
            },
          }),
        ),
      );
      void qc.invalidateQueries({ queryKey: ['connectors'] });
      // P1-ST5-T06 production ครั้งแรก = ยังไม่เคยผ่าน sandbox → บันทึกไว้ก่อน ไม่พยายามเปิดใช้ (API 409 sandbox_test_required)
      if (adapter.sandboxFirst && v.environment === 'production') {
        onDone(t('cnx.toast.savedNeedSandbox', { n }));
        return;
      }
      try {
        await unwrap(
          api.POST('/v1/connectors/{id}/resume', {
            params: { path: { id: c.id }, header: { 'If-Match': `"${c.version}"` } as never },
            body: {},
          }),
        );
        onDone(t('cnx.toast.connected', { n }));
      } catch (e) {
        onDone(healthFail(t, e), true);
      }
    } catch (e) {
      // P1-ST1-T08 ครบจำนวนการเชื่อมต่อตามแพ็กเกจ → dialog เสนออัปเกรด
      const lp = limitProblem(e);
      if (lp) setLimit(lp);
      else setErr(problemText(e, t));
      setBusy(false);
    }
  }

  return (
    <div className="tms-dialog__scrim" onClick={onClose}>
      <div
        className="tms-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        onClick={(e) => e.stopPropagation()}
      >
        {limit && <QuotaLimitDialog problem={limit} onClose={() => setLimit(null)} />}
        <div className="tms-dialog__head">
          <div style={{ flex: 1 }}>
            <h2 id={`${id}-t`} className="tms-dialog__title">
              {t(rotate ? 'cnx.dlg.rotT' : 'cnx.dlg.conT', { n })}
            </h2>
            <p className="tms-dialog__desc">
              {t(
                rotate
                  ? 'cnx.dlg.rotD'
                  : adapter.sandboxFirst
                    ? v.environment === 'production'
                      ? 'cnx.dlg.conDProd'
                      : 'cnx.dlg.conDSandbox'
                    : 'cnx.dlg.conD',
              )}
            </p>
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
          {fields.map((f) => (
            <label key={f.key} className="tms-field" htmlFor={`${id}-${f.key}`}>
              <span className="tms-label">
                {fieldLabel(t, f.key)} {f.required && <span style={{ color: '#B3322A' }}>*</span>}
              </span>
              {f.options?.length ? (
                <select
                  id={`${id}-${f.key}`}
                  className="tms-input"
                  value={v[f.key] ?? ''}
                  onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
                >
                  <option value="">{t('cnx.f.default')}</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>
                      {optionLabel(t, f.key, o)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${id}-${f.key}`}
                  className="tms-input"
                  type={f.secret ? 'password' : f.kind === 'url' ? 'url' : 'text'}
                  autoComplete={f.secret ? 'new-password' : 'off'}
                  value={v[f.key] ?? ''}
                  maxLength={f.maxLength ?? undefined}
                  onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
                />
              )}
            </label>
          ))}
          {needFrom && (
            <label className="tms-field" htmlFor={`${id}-from`}>
              <span className="tms-label">
                {t('cnx.f.syncFrom')} <span style={{ color: '#B3322A' }}>*</span>
              </span>
              <input
                id={`${id}-from`}
                className="tms-input"
                type="date"
                max={todayTh()}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
              <span className={badFrom ? 'tms-field-error' : 'tms-field-hint'}>
                {t(badFrom ? 'cnx.f.syncFromFuture' : 'cnx.f.syncFromHint')}
              </span>
            </label>
          )}
          {adapter.sandboxFirst && !rotate && (
            <span className="tms-field-hint">{t('cnx.setup.sandboxHint')}</span>
          )}
          {rotate && (
            <label className="tms-field" htmlFor={`${id}-reason`}>
              <span className="tms-label">
                {t('cnx.reason')} <span style={{ color: '#B3322A' }}>*</span>
              </span>
              <textarea
                id={`${id}-reason`}
                className="tms-textarea"
                rows={3}
                value={reason}
                placeholder={t('cnx.reasonPh')}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          <span className="tms-field-hint">{t('cnx.dlg.secretHint')}</span>
          {err && <span className="tms-field-error">{err}</span>}
        </div>
        <div className="tms-dialog__foot">
          <button type="button" className="tms-dialog__cancel" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="tms-drawer__pri"
            style={{ height: 36, padding: '0 16px' }}
            disabled={!ok}
            aria-busy={busy}
            onClick={() => void submit()}
          >
            <Icon n={rotate ? 'key-round' : 'plug'} s={16} />
            {t(rotate ? 'cnx.cred.rotate' : 'cnx.connect')}
          </button>
        </div>
      </div>
    </div>
  );
}
