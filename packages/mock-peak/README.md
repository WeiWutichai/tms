# @tms/mock-peak — mock ของ PEAK Open API (P1-ST5-T07)

mock server ทำตาม**เอกสารสาธารณะ**ของ PEAK เท่านั้น (ยังไม่มีระบบทดสอบ UAT จริง — X-03) สำหรับ dev / test —
**ไม่เรียก PEAK จริง ไม่ต่อเครือข่ายภายนอก** และ core ของ TMS ไม่อ้างถึง (PEAK เป็นแค่ adapter หนึ่งหลัง `ErpAdapter`)

ที่มา: `https://developers.peakaccount.com/reference/*` (OpenAPI "PeakAPIs.Core" ของแต่ละหน้า) — รายละเอียดและรายการที่ยังไม่ยืนยันอยู่ใน
`research/thai-tax-docs-research.md` §4.2.1 และ `apps/api/src/erp-adapters/peak/peak-api.ts`

| ใช้ที่ไหน | วิธี |
|---|---|
| server แยก | `pnpm --filter @tms/mock-peak dev` → `http://127.0.0.1:4787/uat/api/v1` · env `MOCK_PEAK_PORT` / `MOCK_PEAK_HOST` / `MOCK_PEAK_CONNECT_ID` / `MOCK_PEAK_CONNECT_KEY` / `MOCK_PEAK_USER_TOKEN` — ตั้งพอร์ตในช่วงของ lane ตัวเอง |
| ใน test (in-process) | `const m = await startMockPeak({ uat: { contacts, products, services } })` → `m.baseUrl('uat')` · `m.credentials('uat')` … `await m.stop()` |

- สภาพแวดล้อม: `/uat/api/v1` และ `/production/api/v1` — credential และข้อมูลแยกกัน (ของจริงเป็นคนละ host)
- ทุกคำขอต้องมี `Time-Stamp` (UTC `yyyyMMddHHmmss`) + `Time-Signature` (HMAC-SHA1 ของ Time-Stamp ด้วย connectId) · นอกจาก
  `POST /ClientToken` ต้องมี `Client-Token` (อายุ 24 ชม.) + `User-Token` ด้วย
- endpoint: `POST /ClientToken` · `GET /User` · `GET /Contacts` (`taxId`, `branchCode`, `id`, `code`) · `GET /Contacts/list` (`searchText`) ·
  `POST /Contacts` · `POST /Contacts/edit` · `GET /Products/list` · `GET /Services/list` — `limit` สูงสุด 100, ไม่ส่ง = 10 ต่อหน้า,
  `total*` เป็นจำนวนทั้งหมด (ไม่ใช่จำนวนที่กรอง) ตามตัวอย่างในเอกสาร
- ผลผิดเป็น HTTP 200 + `resCode` ในซอง (`600` key/ลายเซ็นผิด · `400` ข้อมูลไม่ครบ · `311` ไม่พบผู้ติดต่อ) ตามตัวอย่างในเอกสาร
- control: `expireClientTokens()` · `failNext(503 | 'reset')` · `failWhen(method, route, 503 | 'reset' | 'resetAfter')` ·
  `setPlanSupportsApi(env, false)` · `setUserTokenEnabled(env, false)` · `setClock(fn)` · `requests` · `contacts(env)` · `addContact(env, …)` ·
  ตัวเลือก `pageSizeCap`, `rejectTaxIdQuery`, `rejectSearchText`, `authFailure`, `signatureEncoding`, `clientTokenRateLimitPerMinute`
- **[UNVERIFIED — รอ X-03]** รูปผลลัพธ์ HMAC (hex), ช่วงเวลาที่ยอมให้ Time-Stamp คลาด (300 วินาที), คำตอบเมื่อ Client-Token หมดอายุ /
  User-Token ผิด (resCode 600 หรือ HTTP 401), คำตอบ "แพ็กเกจไม่รองรับ API" (HTTP 403), `contactFinanceType` 0 = ทั้งสองฝั่ง —
  อย่าถือเป็นข้อเท็จจริงของ PEAK
