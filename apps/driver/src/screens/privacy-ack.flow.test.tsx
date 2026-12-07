import { act, waitFor } from '@testing-library/react-native';
import { json, problem, type Seen } from '../api/testing';
import { driverServer, today } from '../jobs/testing';
import { PERM_KEY, PRIVACY_NOTICE_VERSION, ackKey, type PermRecord } from '../session/prefs';
import { T0, session, testApp, token } from '../session/testing';
import { ACK_RETRY_MS } from '../session/controller';

/** ส่งการรับทราบประกาศ (M10) ให้ server — controller จริง + server ปลอม */
const notice = (version = '1.0123456789ab') => ({
  version,
  controllerName: 'Srithai',
  dpoName: null,
  dpoContact: null,
  retention: null,
});
const own = (driverId = 'd1', tenantId = 't1') => ackKey({ tenantId, driverId });
type Device = { kv: ReturnType<typeof testApp>['kv']; dbs: ReturnType<typeof testApp>['dbs'] };

function setup(
  o: { device?: Device; stored?: Partial<PermRecord>; ack?: () => Response | null } = {},
) {
  const srv = driverServer(today({ trips: [], privacyNotice: notice() }));
  const login = { tenant: 't1', driver: 'd1' };
  const t = testApp(
    (r: Seen) => {
      if (r.path === '/v1/oauth/token' && !srv.state.offline) return json(200, token(9, login));
      if (r.path === '/v1/driver/privacy-acknowledgements' && !srv.state.offline) {
        const x = o.ack?.();
        if (x) return x;
      }
      return srv.handler(r);
    },
    { ...(o.device ? { device: o.device } : { session: session() }), withEngine: true },
  );
  if (o.stored)
    t.kv.data.set(
      own(),
      JSON.stringify({
        templateVersion: PRIVACY_NOTICE_VERSION,
        noticeVersion: notice().version,
        ackAt: '2026-11-30T01:00:00.000Z',
        answers: {},
        ...o.stored,
      }),
    );
  const offline = (off: boolean) => {
    srv.state.offline = off;
    t.network.set(!off);
  };
  return { t, srv, login, offline };
}
const rec = (t: ReturnType<typeof testApp>, k = own()) =>
  JSON.parse(t.kv.data.get(k)!) as PermRecord;
const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 20)));

describe('ส่งการรับทราบประกาศให้ server', () => {
  it('กด "เริ่มใช้งาน" → ส่งเวอร์ชัน + ข้อความที่แสดง + เวลาเครื่อง + ภาษา ครั้งเดียว', async () => {
    const { t, srv } = setup();
    await t.app.boot();
    await waitFor(() => expect(t.app.get().notice).not.toBeNull());
    await t.app.completePerm({}, t.app.get().notice, 'th');
    await waitFor(() => expect(srv.state.acks).toHaveLength(1));
    const { version, ...content } = notice();
    expect(srv.state.acks[0]!.body).toEqual({
      clientAckId: expect.any(String),
      noticeVersion: version,
      templateVersion: PRIVACY_NOTICE_VERSION,
      acknowledgedAt: new Date(T0).toISOString(),
      notice: content,
      source: 'live',
      locale: 'th',
    });
    await waitFor(() => expect(rec(t).pending).toEqual([]));
    t.app.noteNotice(notice());
    await settle();
    expect(srv.state.acks).toHaveLength(1);
  });

  it('ออฟไลน์ → เข้าแอปได้ · เปิดแอปใหม่ตอนมีเน็ตแล้วส่งด้วยเวลาเดิม ไม่ถามซ้ำ', async () => {
    const a = setup();
    a.offline(true);
    await a.t.app.boot();
    await a.t.app.completePerm({}, notice(), 'th');
    expect(a.t.app.get().phase).toBe('ready');
    await settle();
    const [p] = rec(a.t).pending!;
    const b = setup({ device: { kv: a.t.kv, dbs: a.t.dbs } });
    b.t.clock.advance(3600_000);
    await b.t.app.boot();
    expect(b.t.app.get().phase).toBe('ready');
    await waitFor(() => expect(b.srv.state.acks).toHaveLength(1));
    expect(b.srv.state.acks[0]!.body).toMatchObject({
      clientAckId: p!.clientAckId,
      acknowledgedAt: new Date(T0).toISOString(),
    });
  });

  it('server ล่มชั่วคราว → ลองใหม่หลัง 1 นาทีเมื่อมีจังหวะ · id เดิม · ปฏิเสธถาวร = เก็บไว้ ไม่ส่งรัว', async () => {
    let status = 503;
    let n = 0;
    const { t, srv } = setup({
      ack: () => {
        n += 1;
        return status ? problem(status, 'x') : null;
      },
    });
    await t.app.boot();
    await t.app.completePerm({}, notice());
    await waitFor(() => expect(n).toBe(1));
    await settle();
    t.app.noteNotice(notice());
    await settle();
    expect(n).toBe(1);
    t.clock.advance(ACK_RETRY_MS);
    status = 422;
    t.app.noteNotice(notice());
    await waitFor(() => expect(n).toBe(2));
    await settle();
    t.clock.advance(ACK_RETRY_MS * 10);
    t.app.noteNotice(notice());
    await settle();
    expect(n).toBe(2);
    expect(rec(t).pending).toHaveLength(1);
    expect(srv.state.acks).toHaveLength(0);
  });

  it('แอป 0.0.3–0.0.4: ค่าที่เก็บในเครื่องส่งย้อนหลังครั้งเดียว (stored) ด้วยเวลาที่เก็บไว้ · ไม่รู้เวลา = null', async () => {
    for (const [ackAt, want] of [
      ['2026-11-30T01:00:00.000Z', '2026-11-30T01:00:00.000Z'],
      ['x', null],
    ] as const) {
      const a = setup({ stored: { ackAt } });
      await a.t.app.boot();
      expect(a.t.app.get().phase).toBe('ready');
      await waitFor(() => expect(a.srv.state.acks).toHaveLength(1));
      expect(a.srv.state.acks[0]!.body).toMatchObject({
        source: 'stored',
        acknowledgedAt: want,
        noticeVersion: notice().version,
      });
      await waitFor(() => expect(rec(a.t).pending).toEqual([]));
      const b = setup({ device: { kv: a.t.kv, dbs: a.t.dbs } });
      await b.t.app.boot();
      await settle();
      expect(b.srv.state.acks).toHaveLength(0);
    }
  });

  it('ค่าที่ไม่มีเวอร์ชันของบริษัท / ย้ายจาก 0.0.2 (ไม่รู้ว่าใครกด) → ไม่ส่งย้อนหลัง', async () => {
    const a = setup({ stored: { noticeVersion: null } });
    await a.t.app.boot();
    const b = setup();
    b.t.kv.data.set(
      PERM_KEY,
      JSON.stringify({ noticeVersion: PRIVACY_NOTICE_VERSION, ackAt: 'x', answers: {} }),
    );
    await b.t.app.boot();
    await settle();
    expect(b.t.app.get().phase).toBe('ready');
    expect([...a.srv.state.acks, ...b.srv.state.acks]).toHaveLength(0);
  });

  it('เปลี่ยนคนขับบนเครื่องเดิมขณะยังไม่ได้ส่ง → ไม่ส่งในนามคนใหม่ · คนเดิมกลับมาจึงส่ง', async () => {
    let down = true;
    const { t, srv, login } = setup({ ack: () => (down ? problem(503, 'x') : null) });
    await t.app.boot();
    await t.app.completePerm({}, notice());
    await settle();
    expect(await t.app.signOut()).toEqual({ ok: true });
    down = false;
    login.driver = 'd2';
    await t.app.loginQr({ loginCode: '12345678' });
    expect(t.app.get().phase).toBe('perm');
    await settle();
    expect(srv.state.acks).toHaveLength(0);
    expect(rec(t).pending).toHaveLength(1);
    await t.app.signOut();
    login.driver = 'd1';
    await t.app.loginQr({ loginCode: '12345678' });
    await waitFor(() => expect(srv.state.acks).toHaveLength(1));
  });

  it('token ในเครื่องเป็นของคนอื่นแล้วตอนจะส่ง → ไม่ส่ง', async () => {
    const { t, srv } = setup();
    await t.app.boot();
    const body = {
      clientAckId: 'a',
      noticeVersion: null,
      templateVersion: 'x',
      acknowledgedAt: null,
      source: 'live' as const,
    };
    await expect(t.api.privacyAck(body, { tenantId: 't1', driverId: 'd2' })).rejects.toMatchObject({
      name: 'SessionOwnerError',
    });
    await expect(t.api.privacyAck(body, { tenantId: 't2', driverId: 'd1' })).rejects.toMatchObject({
      name: 'SessionOwnerError',
    });
    expect(srv.state.acks).toHaveLength(0);
  });
});
