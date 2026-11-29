import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MockFlowAccount, startMockFlowAccount } from './mock-flowaccount';

let m: MockFlowAccount;
beforeAll(async () => {
  m = await startMockFlowAccount({
    sandbox: { clientId: 'sb', clientSecret: 'sb-secret', products: [{ name: 'ค่าขนส่ง' }] },
    production: { clientId: 'prod', clientSecret: 'prod-secret' },
  });
});
afterAll(async () => {
  await m.stop();
});

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
async function token(env: 'sandbox' | 'production', id: string, secret: string) {
  const r = await fetch(`${m.baseUrl(env)}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({
      grant_type: 'client_credentials',
      scope: 'flowaccount-api',
      client_id: id,
      client_secret: secret,
    }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

describe('mock FlowAccount (ตามเอกสารสาธารณะ)', () => {
  it('token: client_credentials ได้ access_token · client ผิด = HTTP 200 + error invalid_client · sandbox/production แยก credential', async () => {
    const ok = await token('sandbox', 'sb', 'sb-secret');
    expect(ok.status).toBe(200);
    expect(typeof ok.body.access_token).toBe('string');
    expect(ok.body.expires_in).toBe(3600);
    const bad = await token('production', 'sb', 'sb-secret');
    expect(bad).toEqual({ status: 200, body: { error: 'invalid_client' } });
  });

  it('ไม่มี Bearer / token หมดอายุ = 401 · token ของ sandbox ใช้กับ production ไม่ได้', async () => {
    const t = String((await token('sandbox', 'sb', 'sb-secret')).body.access_token);
    const h = { Authorization: `Bearer ${t}` };
    expect((await fetch(`${m.baseUrl('sandbox')}/company/info`)).status).toBe(401);
    expect((await fetch(`${m.baseUrl('sandbox')}/company/info`, { headers: h })).status).toBe(200);
    expect((await fetch(`${m.baseUrl('production')}/company/info`, { headers: h })).status).toBe(
      401,
    );
    m.expireTokens();
    expect((await fetch(`${m.baseUrl('sandbox')}/company/info`, { headers: h })).status).toBe(401);
  });

  it('contacts: POST สร้าง · searchString ค้นชื่อ (ไม่ค้นเลขภาษี) · PUT แก้', async () => {
    const t = String((await token('sandbox', 'sb', 'sb-secret')).body.access_token);
    const h = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' };
    const c = await fetch(`${m.baseUrl('sandbox')}/contacts`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        contactGroup: 3,
        contactType: 3,
        contactName: 'บริษัท เอ จำกัด',
        contactTaxId: '0105555000001',
      }),
    });
    const created = ((await c.json()) as { data: { list: { id: number }[] } }).data.list[0]!;
    const byName = (await (
      await fetch(`${m.baseUrl('sandbox')}/contacts?searchString=${encodeURIComponent('เอ')}`, {
        headers: h,
      })
    ).json()) as { data: { total: number } };
    expect(byName.data.total).toBe(1);
    const byTax = (await (
      await fetch(`${m.baseUrl('sandbox')}/contacts?searchString=0105555000001`, { headers: h })
    ).json()) as { data: { total: number } };
    expect(byTax.data.total).toBe(0);
    const u = await fetch(`${m.baseUrl('sandbox')}/contacts/${created.id}`, {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ contactType: 7 }),
    });
    expect(u.status).toBe(200);
    expect(m.contacts('sandbox')[0]!.contactType).toBe(7);
  });

  it('product-masters แบ่งหน้า · แพ็กเกจไม่รองรับ API (UNVERIFIED) = 403', async () => {
    const t = String((await token('sandbox', 'sb', 'sb-secret')).body.access_token);
    const h = { Authorization: `Bearer ${t}` };
    const p = (await (
      await fetch(`${m.baseUrl('sandbox')}/product-masters?currentPage=1&pageSize=20`, {
        headers: h,
      })
    ).json()) as { data: { total: number; list: { productLists: unknown[] }[] } };
    expect(p.data.total).toBe(1);
    expect(p.data.list[0]!.productLists.length).toBe(1);
    m.setPlanSupportsApi('sandbox', false);
    expect((await fetch(`${m.baseUrl('sandbox')}/company/info`, { headers: h })).status).toBe(403);
    m.setPlanSupportsApi('sandbox', true);
  });
});
