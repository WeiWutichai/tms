import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MockPeak, startMockPeak } from './mock-peak';

const ts = (d = new Date()) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
const sig = (t: string, k: string) => createHmac('sha1', k).update(t).digest('hex');

let m: MockPeak;
beforeAll(async () => {
  m = await startMockPeak({
    uat: {
      connectId: 'cid',
      connectKey: 'ckey',
      userToken: 'ut',
      contacts: [
        { name: 'บริษัท ก จำกัด', type: 2, taxNumber: '0105555000017', branchCode: '00000' },
      ],
      services: [{ name: 'ค่าขนส่ง', code: 'S00001' }],
    },
  });
});
afterAll(() => m.stop());

async function post(path: string, body: unknown, headers: Record<string, string>) {
  const r = await fetch(`${m.baseUrl('uat')}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
}

async function token() {
  const t = ts();
  const r = await post(
    '/ClientToken',
    { PeakClientToken: { connectId: 'cid', connectKey: 'ckey' } },
    { 'Time-Stamp': t, 'Time-Signature': sig(t, 'cid') },
  );
  return r.json.PeakClientToken.token as string;
}

describe('mock PEAK ตามเอกสารสาธารณะ', () => {
  it('ClientToken: ถูก = resCode 200 + token · key ผิด = HTTP 200 + resCode 600 · ลายเซ็นผิด = 600 TimeSignature', async () => {
    expect(await token()).toMatch(/^[0-9a-f-]{36}$/);
    const t = ts();
    const bad = await post(
      '/ClientToken',
      { PeakClientToken: { connectId: 'cid', connectKey: 'x' } },
      { 'Time-Stamp': t, 'Time-Signature': sig(t, 'cid') },
    );
    expect(bad).toMatchObject({ status: 200, json: { PeakClientToken: { resCode: '600' } } });
    const badSig = await post(
      '/ClientToken',
      { PeakClientToken: { connectId: 'cid', connectKey: 'ckey' } },
      { 'Time-Stamp': t, 'Time-Signature': sig(t, 'other') },
    );
    expect(badSig.json.PeakClientToken).toEqual({
      resCode: '600',
      resDesc: 'TimeSignature Unauthorized',
    });
    const noTs = await post('/ClientToken', { PeakClientToken: {} }, {});
    expect(noTs.json.PeakClientToken.resCode).toBe('400');
  });

  it('GET /Contacts?taxId ต้องมี header ครบ · totalContact = จำนวนทั้งหมด', async () => {
    const ct = await token();
    const t = ts();
    const r = await fetch(`${m.baseUrl('uat')}/Contacts?taxId=0105555000017`, {
      headers: {
        'Time-Stamp': t,
        'Time-Signature': sig(t, 'cid'),
        'Client-Token': ct,
        'User-Token': 'ut',
      },
    });
    const j = (await r.json()) as any;
    expect(j.PeakContacts.contacts).toHaveLength(1);
    const none = await fetch(`${m.baseUrl('uat')}/Contacts?taxId=0000000000000`, {
      headers: {
        'Time-Stamp': t,
        'Time-Signature': sig(t, 'cid'),
        'Client-Token': ct,
        'User-Token': 'ut',
      },
    });
    expect(((await none.json()) as any).PeakContacts).toMatchObject({
      contacts: [],
      totalContact: 1,
    });
    const noUser = await fetch(`${m.baseUrl('uat')}/Services/list`, {
      headers: {
        'Time-Stamp': t,
        'Time-Signature': sig(t, 'cid'),
        'Client-Token': ct,
        'User-Token': 'x',
      },
    });
    expect(((await noUser.json()) as any).PeakServices.resCode).toBe('600');
  });

  it('POST /Contacts ไม่มี type = รายการ resCode 400 (ซอง 200)', async () => {
    const ct = await token();
    const t = ts();
    const r = await post(
      '/Contacts',
      { PeakContacts: { contacts: [{ name: 'x' }] } },
      { 'Time-Stamp': t, 'Time-Signature': sig(t, 'cid'), 'Client-Token': ct, 'User-Token': 'ut' },
    );
    expect(r.json.PeakContacts.resCode).toBe('200');
    expect(r.json.PeakContacts.contacts[0].resCode).toBe('400');
  });
});
