# OAuth และระบบ (auth)

4 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`POST /v1/oauth/token`](#post-oauth-token) |   |
| [`GET /v1/.well-known/jwks.json`](#get--well-known-jwks-json) |   |
| [`POST /v1/oauth/revoke`](#post-oauth-revoke) |   |
| [`GET /v1/health`](#get-health) |   |

## POST /v1/oauth/token {#post-oauth-token}

`POST /v1/oauth/token`

scope: — · operationId: `Auth_token`

**Request body** `TokenRequestDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `phone` |   | `string` |   | grant otp — เบอร์มือถือไทย | `0812345678` |
| `otp` |   | `string` |   | grant otp — รหัส 6 หลักจาก SMS | `123456` |
| `qrToken` |   | `string` |   | grant driver_qr — token ใน QR หลัง `TMSDRV1:` (ส่ง qrToken หรือ loginCode อย่างใดอย่างหนึ่ง) |   |
| `qr_token` |   | `string` |   | เหมือน qrToken |   |
| `loginCode` |   | `string` |   | grant driver_qr — รหัส 8 หลักใต้ QR | `40718265` |
| `login_code` |   | `string` |   | เหมือน loginCode |   |
| `deviceId` |   | `string` |   | grant otp / refresh_token ของแอปคนขับ — id ที่แอปสร้างตอนติดตั้ง (ติดตั้งใหม่ = id ใหม่ = ต้อง OTP ใหม่) | `3f1c2a9e-5b7d-4e1a-9c2f-0a1b2c3d4e5f` |
| `device_id` |   | `string` |   | RFC 6749 snake_case — เหมือน deviceId |   |
| `platform` |   | `string` | ค่า: `android`, `ios` | grant otp |   |
| `appVersion` |   | `string` |   | grant otp / refresh_token — เวอร์ชันแอป | `1.0.0` |
| `app_version` |   | `string` |   | เหมือน appVersion |   |
| `osVersion` |   | `string` |   | grant otp — เวอร์ชัน OS | `14` |
| `model` |   | `string` |   | grant otp — รุ่นเครื่อง | `Samsung SM-A155F` |
| `pushToken` |   | `string` |   | grant otp — FCM / APNs token |   |
| `push_token` |   | `string` |   | เหมือน pushToken |   |
| `tenantId` |   | `string` |   | grant otp — บริษัทที่เลือก (หลังได้ 300 `{tenants}`) | `ten_0123456789abcdef0123456789abcdef` |
| `tenant_id` |   | `string` |   | เหมือน tenantId |   |
| `remember` |   | `boolean` |   | grant otp — "จำเครื่องนี้ 30 วัน" (ไม่ส่ง = true · false = จำถึงสิ้นกะ 12 ชั่วโมง) |   |
| `refreshToken` |   | `string` |   | refresh_token ของแอปคนขับ (คู่กับ deviceId) — เว็บใช้ cookie `tms_rt` แทน |   |
| `refresh_token` |   | `string` |   | RFC 6749 §6 — เหมือน refreshToken |   |
| `grantType` |   | `string` | ค่า: `authorization_code`, `refresh_token`, `client_credentials`, `otp`, `driver_qr` | client_credentials = client ภายนอกด้วย API key: clientId `key_…` + clientSecret `tk_live_…` (หรือ HTTP Basic) → JWT RS256 1 ชม. · otp = แอปคนขับ: phone + otp + deviceId + platform + appVersion → JWT scope `driver` 15 นาที + refreshToken ผูกเครื่อง (หลายบริษัท = 300 `{tenants}` ส่งซ้ำพร้อม tenantId) · driver_qr = แอปคนขับด้วย QR ที่บริษัทออกให้: qrToken หรือ loginCode + deviceId + platform + appVersion → token เหมือน otp (90 วันนับจากต่ออายุล่าสุด) · refresh_token + refreshToken + deviceId = ต่ออายุของแอปคนขับ (ไม่ใช้ cookie) · ต้องส่ง grantType หรือ grant_type |   |
| `grant_type` |   | `string` | ค่า: `authorization_code`, `refresh_token`, `client_credentials`, `otp`, `driver_qr` | RFC 6749 — เหมือน grantType |   |
| `code` |   | `string` |   | grantType=authorization_code |   |
| `codeVerifier` |   | `string` |   | grantType=authorization_code (PKCE) |   |
| `code_verifier` |   | `string` |   | RFC 6749/7636 — เหมือน codeVerifier |   |
| `clientId` |   | `string` |   | grantType=client_credentials — id ของ key (`key_…`) หรือ prefix ที่แสดงในหน้าจอ · หรือส่งใน Authorization: Basic | `tk_live_8f3a` |
| `client_id` |   | `string` |   | RFC 6749 — เหมือน clientId |   |
| `clientSecret` |   | `string (password)` |   | grantType=client_credentials — API key เต็ม (`tk_live_…`) |   |
| `client_secret` |   | `string (password)` |   | RFC 6749 — เหมือน clientSecret |   |
| `scope` |   | `string` |   | grantType=client_credentials — scope ที่ขอ (คั่นด้วยช่องว่าง ⊆ scope ของ key; ไม่ส่ง = ทั้งหมด) | `orders:read orders:write` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | authorization_code / refresh_token: ตั้ง refresh token ใน cookie httpOnly `tms_rt` — รับเฉพาะ JSON จากหน้าเว็บเดียวกัน (form / `Sec-Fetch-Site` ข้ามเว็บ → 403 `forbidden`) · client_credentials: รับ JSON หรือ form (RFC 6749) ไม่มี refresh token (error: 401 invalid_client / key_revoked / key_expired, 400 invalid_scope, 403 ip_not_allowed / api_disabled_by_platform) | `TokenDto` |
| `300` | grant otp: เบอร์นี้เป็นคนขับหลายบริษัท — ส่งซ้ำ (เบอร์ + รหัสเดิม + deviceId) พร้อม `tenantId` (รหัสใช้ได้จนหมดอายุ 5 นาที) | `DriverTenantChoicesDto` |
| `400` | invalid_grant — code/refresh ไม่ถูกต้อง · แอปคนขับ: refresh token เพิ่งถูกหมุนโดยคำขอที่มาพร้อมกัน (ลองใหม่ด้วยตัวล่าสุด) |   |
| `401` | แอปคนขับ: driver_reauth_required — เครื่องถูกเพิกถอน / ครบวันที่จำไว้ / deviceId ไม่ตรง / คนขับถูกปิด (ต้องเข้าสู่ระบบใหม่) |   |
| `403` | แอปคนขับ: driver_not_registered (หลังรหัสถูก) / driver_carrier_use_link / driver_app_not_enabled / driver_tenant_unavailable |   |
| `422` | grant otp: otp_invalid (มี `attemptsLeft`) / otp_expired / validation_failed (`tenantId` not_a_choice) · grant driver_qr: driver_login_code_invalid (ไม่รู้จัก/หมดอายุ/ใช้แล้ว ตอบเหมือนกัน) |   |
| `429` | rate_limited — เกิน 120 ครั้ง/นาที ต่อ IP หรือ 30 ครั้ง/นาที ต่อ client id (client_credentials) มี header Retry-After · grant otp: otp_locked (ผิด 5 ครั้ง ล็อก 15 นาที) · grant driver_qr ด้วย loginCode: ผิดเกินเพดานต่อ IP / ทั้งระบบ (สแกน QR ไม่กระทบ) | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/oauth/token" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"phone":"0812345678","otp":"123456","loginCode":"40718265","deviceId":"3f1c2a9e-5b7d-4e1a-9c2f-0a1b2c3d4e5f","appVersion":"1.0.0","osVersion":"14","model":"Samsung SM-A155F","tenantId":"ten_0123456789abcdef0123456789abcdef","clientId":"tk_live_8f3a","scope":"orders:read orders:write"}'
```

```ts
const { data, error } = await tms.POST('/v1/oauth/token', {
  body: {
    "phone": "0812345678",
    "otp": "123456",
    "loginCode": "40718265",
    "deviceId": "3f1c2a9e-5b7d-4e1a-9c2f-0a1b2c3d4e5f",
    "appVersion": "1.0.0",
    "osVersion": "14",
    "model": "Samsung SM-A155F",
    "tenantId": "ten_0123456789abcdef0123456789abcdef",
    "clientId": "tk_live_8f3a",
    "scope": "orders:read orders:write"
  },
});
```

## GET /v1/.well-known/jwks.json {#get--well-known-jwks-json}

`GET /v1/.well-known/jwks.json`

scope: — · operationId: `Auth_jwks`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `JwksDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/.well-known/jwks.json" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/.well-known/jwks.json');
```

## POST /v1/oauth/revoke {#post-oauth-revoke}

`POST /v1/oauth/revoke`

scope: — · operationId: `Auth_revoke`

**Request body** `RevokeRequestDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `token` |   | `string` |   | แอปคนขับ: refresh token ของเครื่องนี้ (RFC 7009) |   |
| `deviceId` |   | `string` |   | แอปคนขับ: installationId ของเครื่อง |   |
| `device_id` |   | `string` |   | เหมือน deviceId |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `204` | เว็บ: ออกจากระบบด้วย cookie · แอปคนขับ: ส่ง `token` (refresh token) + `deviceId` → เพิกถอนเครื่องนี้ (ตอบ 204 เสมอ) |   |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/oauth/revoke" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const { data, error } = await tms.POST('/v1/oauth/revoke', {
  body: {},
});
```

## GET /v1/health {#get-health}

`GET /v1/health`

scope: — · operationId: `Health_health`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `any` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/health" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/health');
```

## Schema ของ response {#schemas}

### DriverTenantChoicesDto {#schema-DriverTenantChoicesDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `tenants` | ใช่ | `array<DriverTenantChoiceDto>` |   | HTTP 300 — เบอร์นี้เป็นคนขับหลายบริษัท: ส่ง `POST /v1/oauth/token` `grant_type=otp` ซ้ำ (เบอร์ + รหัสเดิม + deviceId) พร้อม `tenantId` ที่เลือก |   |

### JwksDto {#schema-JwksDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `keys` | ใช่ | `array<object>` |   | RSA public keys (RFC 7517) ที่ใช้ตรวจ token ของ client credentials |   |

### TokenDto {#schema-TokenDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `accessToken` | ใช่ | `string` |   |   |   |
| `tokenType` | ใช่ | `string` |   |   | `Bearer` |
| `expiresIn` | ใช่ | `number` |   | วินาที | `900` |
| `scope` |   | `string` |   | client_credentials: scope ที่ได้จริง |   |
| `access_token` |   | `string` |   | RFC 6749 §5.1 — มีเฉพาะเมื่อขอแบบ application/x-www-form-urlencoded (ค่าเดียวกับ accessToken) |   |
| `token_type` |   | `string` |   | RFC 6749 §5.1 — เฉพาะคำขอแบบ form | `Bearer` |
| `expires_in` |   | `number` |   | RFC 6749 §5.1 — เฉพาะคำขอแบบ form | `3600` |
| `refreshToken` |   | `string` |   | แอปคนขับ: refresh token ของเครื่อง (แสดงครั้งเดียว · หมุนทุกครั้ง · server เก็บแค่ hash) — เว็บได้ทาง cookie แทน |   |
| `refreshExpiresAt` |   | `string (date-time)` |   | แอปคนขับ: จำเครื่องถึงเวลานี้ — หลังจากนั้นต้องเข้าสู่ระบบใหม่ (grant otp: ต่ออายุไม่ยืดวัน · driver_qr: 90 วันนับจากต่ออายุล่าสุด) |   |
| `device` |   | `DriverSessionDeviceDto` |   |   |   |
| `driver` |   | `DriverProfileDto` |   |   |   |
| `tenant` |   | `DriverTenantRefDto` |   |   |   |
| `refresh_token` |   | `string` |   | RFC 6749 §5.1 — เฉพาะคำขอแบบ form (แอปคนขับ) |   |
