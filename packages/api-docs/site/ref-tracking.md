# tracking

2 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/tracking/vehicles`](#get-tracking-vehicles) | `trips:read` |
| [`GET /v1/trips/{id}/positions`](#get-trips-id-positions) | `trips:read` |

## กระดานติดตามรถ — เที่ยววันนี้พร้อมตำแหน่งล่าสุด ETA และสถานะ {#get-tracking-vehicles}

`GET /v1/tracking/vehicles`

scope: `trips:read` · operationId: `TrackingBoard_board`

เที่ยวของวันที่ `date` (ค่าเริ่ม วันนี้ เวลาไทย) ที่ปล่อยรถแล้ว (DISPATCHED → SETTLED ไม่รวมยกเลิก) + เที่ยวที่ยังวิ่ง (`IN_PROGRESS`) จากวันก่อนเมื่อดูวันนี้ · ต่อเที่ยว: รถ/คนขับ/ลูกค้า/จุดแวะ, ตำแหน่งล่าสุด (`position` — ไม่มี = ใช้ `lastEventType`/`lastEventAt` สถานะล่าสุดจาก event), `trackingState` + `flags` คำนวณตอนอ่าน (: ล่าช้า = ETA เกินปลายช่วงนัด + 15 นาที · จอดนาน = ความเร็ว < 5 กม./ชม. ≥ 30 นาทีนอก geofence · ออกนอกเส้นทาง = ห่างเส้นทางแผน > 2 กม. ≥ 10 นาที (เฉพาะเที่ยวที่มี `plannedRoute`) · สัญญาณขาด = ไม่มีตำแหน่งใหม่ ≥ 30 นาที) · `etaAt` **โดยประมาณ** (ระยะเส้นตรง × 1.3 ÷ 50 กม./ชม. — ยังไม่มี routing provider) · ไม่มีราคา/ต้นทุน · แพ็กเกจต้องมีโมดูลติดตามรถ (`track`)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `date` | query |   | `string` | วันที่ของเที่ยว (เวลาไทย) — ไม่ส่ง = วันนี้ · เที่ยวที่ยังวิ่งอยู่จากวันก่อนแสดงด้วยเสมอ |
| `ownership` | query |   | `string` ค่า: `OWN`, `SUBCONTRACT` | รถบริษัท / รถร่วม |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `TrackingBoardDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`trips:read`) · แพ็กเกจไม่มีโมดูลติดตามรถ (`track`) — [permission_denied](errors.md#permission_denied), [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `422` | วันที่ไม่ถูกต้อง — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/tracking/vehicles" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/tracking/vehicles');
```

## เส้นวิ่งจริงของเที่ยว (ตำแหน่งที่เก็บ เรียงตามเวลา) {#get-trips-id-positions}

`GET /v1/trips/{id}/positions`

scope: `trips:read` · operationId: `TripPositions_trail`

ตำแหน่งของเที่ยวเรียง `occurredAt` จากเก่าไปใหม่ — pagination มาตรฐาน (`limit` ค่าเริ่ม 1,000 สูงสุด 5,000 / `cursor` → `data`, `nextCursor`, `hasMore`; cursor = (occurredAt, ลำดับแถว)) + เส้นทางแผน (`plannedRoute` ถ้ามี) · ดึงส่วนเพิ่มด้วย `receivedAfter` (เวลาที่ server รับ — รวมจุดจากคิวออฟไลน์ที่มาช้า) · ใช้ย้อนดูเส้นทางในหน้าติดตามรถ · ไม่มีจุด = `items: []` (ปุ่มย้อนดูปิด) · แพ็กเกจต้องมีโมดูลติดตามรถ (`track`)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `receivedAfter` | query |   | `string (date-time)` | ดึงส่วนเพิ่ม: เฉพาะจุดที่ server **รับ** หลังเวลานี้ (`receivedAt` — รวมจุดจากคิวออฟไลน์ที่เกิดก่อนหน้า) · ผู้เรียกควรเผื่อย้อน ~1 นาทีแล้วตัดซ้ำด้วย (`occurredAt`, `source`) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `TripPositionsDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`trips:read`) · แพ็กเกจไม่มีโมดูลติดตามรถ (`track`) — [permission_denied](errors.md#permission_denied), [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | cursor ไม่ถูกต้อง / limit เกิน — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/trips/<id>/positions" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/trips/{id}/positions', {
  params: { path: { id: "…" } },
});
```

## Schema ของ response {#schemas}

### TrackingBoardDto {#schema-TrackingBoardDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `date` | ใช่ | `string` |   |   | `2026-12-05` |
| `generatedAt` | ใช่ | `string (date-time)` |   |   |   |
| `items` | ใช่ | `array<TrackedTripDto>` |   |   |   |
| `summary` | ใช่ | `TrackingSummaryDto` |   |   |   |
| `truncated` | ใช่ | `boolean` |   | มีเที่ยวเกิน 2,000 เที่ยว — ส่งเฉพาะ 2,000 เที่ยวแรก (เรียงวันที่ + เลขเที่ยว) · ตัวนับใน `summary` นับจากที่ส่งเท่านั้น |   |

### TripPositionsDto {#schema-TripPositionsDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `tripId` | ใช่ | `string` |   |   | `trp_0123456789abcdef0123456789abcdef` |
| `plannedRoute` | ใช่ | `PlannedRouteDto` | null ได้ |   |   |
| `data` | ใช่ | `array<TrackedPositionDto>` |   | เรียงตาม occurredAt จากเก่าไปใหม่ |   |
| `nextCursor` | ใช่ | `string` | null ได้ | ส่งเป็น `cursor` เพื่อดึงหน้าถัดไป |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |
