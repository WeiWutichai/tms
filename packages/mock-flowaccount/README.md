# @tms/mock-flowaccount — mock ของ FlowAccount Open API (P1-ST5-T02)

mock server ทำตาม**เอกสารสาธารณะ**ของ FlowAccount เท่านั้น (ยังไม่มี sandbox จริง — X-02) สำหรับ dev / test —
**ไม่เรียก FlowAccount จริง ไม่ต่อเครือข่ายภายนอก** และ core ของ TMS ไม่อ้างถึง (FlowAccount เป็นแค่ adapter หนึ่งหลัง `ErpAdapter`)

ที่มา: `https://developers.flowaccount.com/swagger.yml` (สำเนา `flowaccount/open-api` `libs/api-mcp/spec/openapi.yaml`) และ
client ทางการ `libs/api-mcp/src/server.py` — รายละเอียดและรายการที่ยังไม่ยืนยันอยู่ใน `research/thai-tax-docs-research.md` §4.1.1

| ใช้ที่ไหน | วิธี |
|---|---|
| server แยก | `pnpm --filter @tms/mock-flowaccount dev` → `http://127.0.0.1:4786/test` (sandbox) · env `MOCK_FLOWACCOUNT_PORT` / `MOCK_FLOWACCOUNT_HOST` / `MOCK_FLOWACCOUNT_CLIENT_ID` / `MOCK_FLOWACCOUNT_CLIENT_SECRET` — ตั้งพอร์ตในช่วงของ lane ตัวเอง |
| ใน test (in-process) | `const m = await startMockFlowAccount({ sandbox: { contacts, products } })` → `m.baseUrl('sandbox')` · `m.credentials('sandbox')` … `await m.stop()` |

- stage: `/test` = sandbox · `/v1` = production — credential และข้อมูลแยกกัน
- endpoint: `POST /token` (form-urlencoded, `client_credentials`, scope `flowaccount-api` — client ผิด = HTTP 200 `{"error":"invalid_client"}`) ·
  `GET/POST /contacts` · `GET/PUT /contacts/{id}` · `GET /product-masters` · `GET /company/info` — ทุกตัวต้องมี `Authorization: Bearer`
- `searchString` ของ `/contacts` ค้นเฉพาะชื่อ/รหัส (ตามเอกสาร) — ไม่ค้นเลขผู้เสียภาษี
- control: `expireTokens()` · `failNext(503 | 'reset')` · `setPlanSupportsApi(env, false)` · `setClock(fn)` · `requests` · `contacts(env)` · `addContact(env, …)`
- **[UNVERIFIED — รอ sandbox X-02]** รูปคำตอบ "แพ็กเกจไม่รองรับ API" (mock ตอบ 403 + `{status:false,message}`), คำตอบของ POST/PUT ผู้ติดต่อ (`data.list[0]`),
  รหัสผู้ติดต่อที่ออกเอง — อย่าถือเป็นข้อเท็จจริงของ FlowAccount
