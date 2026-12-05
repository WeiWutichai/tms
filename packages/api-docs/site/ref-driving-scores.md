# driving-scores

2 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/driving-scores`](#get-driving-scores) | `driving-scores:read` |
| [`GET /v1/driving-scores/{id}`](#get-driving-scores-id) | `driving-scores:read` |

## คะแนนการขับรายเดือนของทุกคนขับ (เรียงอันดับ) + สรุป KPI + จำนวนต่อระดับ — คำนวณจากจุด GPS แอปคนขับ ทุกวัน 02:00 {#get-driving-scores}

`GET /v1/driving-scores`

scope: `driving-scores:read` · operationId: `DrivingScores_list`

สูตร: `max(0, 100 − น้ำหนักขับเร็ว × ครั้งต่อ 100 กม. − น้ำหนักขับต่อเนื่อง × ครั้ง)` · จัดอันดับเมื่อระยะ ≥ `minRankKm` · เกณฑ์/น้ำหนักตั้งได้ที่ค่าตั้ง `drivingScore.*` · เบรกแรง/เร่งแรง/จอดติดเครื่องต้องมี GPS connector — ตอนนี้เป็น `null`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `month` | query |   | `string` | เดือน `YYYY-MM` (เวลาไทย) — ไม่ส่ง = เดือนนี้ |
| `driver` | query |   | `string` | เฉพาะคนขับคนนี้ |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DrivingScoreListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ `driving-scores:read` หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (fleet เต็ม — ยาง อะไหล่ ถังน้ำมัน คะแนนการขับ) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `422` | เดือน/รหัสคนขับผิดรูปแบบ — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/driving-scores" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/driving-scores');
```

## คะแนนการขับของคนขับหนึ่งคนในหนึ่งเดือน (อันดับ + แนวโน้ม 3 เดือน + คะแนนที่หักต่อหมวด) {#get-driving-scores-id}

`GET /v1/driving-scores/{id}`

scope: `driving-scores:read` · operationId: `DrivingScores_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DrivingScoreDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ `driving-scores:read` หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (fleet เต็ม — ยาง อะไหล่ ถังน้ำมัน คะแนนการขับ) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบคะแนน (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/driving-scores/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/driving-scores/{id}', {
  params: { path: { id: "…" } },
});
```

## Schema ของ response {#schemas}

### DrivingScoreDto {#schema-DrivingScoreDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `dscr_…` |
| `driver` | ใช่ | `DrivingScoreDriverDto` |   |   |   |
| `month` | ใช่ | `string` |   |   | `2026-11` |
| `status` | ใช่ | `string` | ค่า: `PROVISIONAL`, `FINAL` | PROVISIONAL = เดือนยังไม่ปิด (คำนวณทุกวัน 02:00) · FINAL = ปิดแล้ววันที่ 3 ของเดือนถัดไป (FLT-243) |   |
| `source` | ใช่ | `string` | ค่า: `driver_app` | แหล่งจุด GPS — driver_app = มือถือคนขับ (ความแม่นต่ำกว่า GPS ติดรถ — FLT-M §8) |   |
| `km` | ใช่ | `string` |   | ระยะทาง (กม.) จากจุด GPS | `1234.56` |
| `trips` | ใช่ | `number` |   | เที่ยวที่มีจุด GPS ในเดือน | `18` |
| `drivingHours` | ใช่ | `number` |   | ชั่วโมงขับรวม (ความเร็ว ≥ 5 กม./ชม.) | `152.5` |
| `drivingDays` | ใช่ | `number` |   | วันที่มีการขับ | `20` |
| `avgHoursPerDay` | ใช่ | `number` | null ได้ | ชั่วโมงขับเฉลี่ยต่อวันที่ขับ | `7.6` |
| `dailyExceeded` | ใช่ | `number` |   | วันที่ชั่วโมงขับเกิน `dailyMaxHours` (แสดงอย่างเดียว ไม่หักคะแนน) | `1` |
| `speedingEvents` | ใช่ | `number` |   | ขับเร็วเกินกำหนด (ครั้ง) | `3` |
| `speedingPer100Km` | ใช่ | `number` | null ได้ | ขับเร็วเกิน ครั้งต่อ 100 กม. | `0.24` |
| `continuousEvents` | ใช่ | `number` |   | ขับต่อเนื่องเกินกำหนด (ครั้ง) | `1` |
| `harshBrakeEvents` | ใช่ | `number` | null ได้ | เบรกแรง — ไม่มีข้อมูล (ต้องมี GPS connector) = null |   |
| `harshAccelEvents` | ใช่ | `number` | null ได้ | เร่งแรง — ไม่มีข้อมูล (ต้องมี GPS connector) = null |   |
| `idlingMinutes` | ใช่ | `number` | null ได้ | จอดติดเครื่อง (นาที) — ไม่มีสถานะเครื่องยนต์ = null |   |
| `score` | ใช่ | `number` | null ได้ | 0–100 · ไม่มีระยะ = null | `86` |
| `tier` | ใช่ | `string` | ค่า: `good`, `normal`, `poor` · null ได้ | good = ดีมาก (≥ 85) · normal = ปกติ (70–84) · poor = ต้องปรับปรุง (< 70) |   |
| `rank` | ใช่ | `number` | null ได้ | อันดับในเดือน (คะแนนเท่ากันอันดับเดียวกัน) — ระยะ < `minRankKm` = null (FLT-242) |   |
| `prevScore` | ใช่ | `number` | null ได้ | คะแนนเดือนก่อน |   |
| `trend` | ใช่ | `array<DrivingScoreTrendDto>` |   | แนวโน้ม 3 เดือน (เก่า → ใหม่ รวมเดือนนี้) |   |
| `penalties` | ใช่ | `DrivingScorePenaltiesDto` |   |   |   |
| `params` | ใช่ | `DrivingScoreParamsDto` |   |   |   |
| `computedAt` | ใช่ | `string (date-time)` |   |   |   |
| `finalizedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |

### DrivingScoreListDto {#schema-DrivingScoreListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `month` | ใช่ | `string` |   |   | `2026-11` |
| `status` | ใช่ | `string` | ค่า: `PROVISIONAL`, `FINAL` · null ได้ | สถานะของเดือน — ยังไม่มีการคำนวณ = null |   |
| `computedAt` | ใช่ | `string (date-time)` | null ได้ | คำนวณล่าสุด |   |
| `minRankKm` | ใช่ | `number` |   | ระยะขั้นต่ำต่อเดือนเพื่อจัดอันดับ | `300` |
| `continuousMaxMinutes` | ใช่ | `number` |   | เกณฑ์ขับต่อเนื่อง (นาที) ที่ใช้ | `240` |
| `summary` | ใช่ | `DrivingScoreSummaryDto` |   |   |   |
| `unknownDriver` | ใช่ | `DrivingScoreUnknownDriverDto` | null ได้ | กลุ่ม "ไม่ทราบคนขับ" (FLT-241 — ไม่นับเข้าคะแนนใคร) · ไม่มีข้อมูลหรือกรอง `driver` = null |   |
| `counts` | ใช่ | `DrivingScoreCountsDto` |   |   |   |
| `data` | ใช่ | `array<DrivingScoreDto>` |   | ทุกคนขับที่มีข้อมูลในเดือน เรียงตามอันดับ (ไม่จัดอันดับต่อท้าย เรียงคะแนน) — ไม่แบ่งหน้า (1 แถว/คนขับ) |   |
