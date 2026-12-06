/**
 * type ของ endpoint ฝั่งคนขับ (scope `driver` — docs/01 §5.5)
 *
 * [DECISION — lead 30 พ.ย. 2569, ย้อนได้] ตอนนี้ `/v1/oauth/otp`, `/v1/driver/*` ยังไม่อยู่ใน packages/contracts/openapi.json
 * ของ main (อยู่บน branch p2/st1-t01-driver-otp-login, p2/st2-t02-driver-today, p2/st2-t03-driver-sync)
 * จึงคัด type จาก OpenAPI ของ branch เหล่านั้นมาไว้ที่นี่ชั่วคราว — ชื่อเดียวกับ schema (ตัด `Dto`)
 * เมื่อ merge แล้วให้เปลี่ยนเป็น `components['schemas']['…Dto']` จาก @tms/contracts แล้วลบไฟล์นี้
 * (test `client.test.ts` ตรวจว่าทุก path เป็น /v1 ชุดเดียวกับเว็บ — ไม่มี endpoint ลับ)
 */

/** RFC 9457 problem+json ของทุก endpoint (ProblemDto) */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  requestId?: string;
  errors?: { field: string; code: string; message: string }[];
  retryAfter?: number;
  [extra: string]: unknown;
}

// ---------- OTP login (P2D-ST2-T01) ----------
export interface DriverOtpRequestResult {
  accepted: boolean;
  expiresAt: string;
  resendAvailableAt: string;
}

export type EmploymentType = 'EMPLOYEE_SALARIED' | 'EMPLOYEE_PER_TRIP' | 'CARRIER_DRIVER';

export interface DriverTenantChoice {
  id: string;
  name: string;
  tenantId: string;
  employmentType: EmploymentType;
  defaultVehiclePlate: string | null;
}

export interface DriverProfile {
  id: string;
  code: string;
  name: string;
  phone: string;
  employmentType: EmploymentType;
  status: 'active' | 'on_leave';
  licenceClass: 'PERSONAL' | 'T1' | 'T2' | 'T3' | 'T4' | null;
  licenceExpiresOn: string | null;
  defaultVehiclePlate: string | null;
}

/** TokenDto (เฉพาะ field ที่ grant otp / refresh_token ของคนขับตอบ) */
export interface DriverToken {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
  scope?: string;
  refreshToken?: string;
  refreshExpiresAt?: string;
  device?: { id: string; remembered: boolean; trustedUntil: string };
  driver?: DriverProfile;
  tenant?: { id: string; name: string };
}

// ---------- งานวันนี้ (P2D-ST2-T02) ----------
/** SiteAddressDto */
export interface SiteAddress {
  line1: string;
  line2?: string;
  subdistrict?: string;
  district?: string;
  province?: string;
  postcode?: string;
}

export interface DriverTodayVehicle {
  id: string;
  plate: string;
  vehicleType: string | null;
}

export type TripStatus =
  'ASSIGNED' | 'DISPATCHED' | 'IN_PROGRESS' | 'COMPLETED' | 'COSTED' | 'SETTLED' | 'CANCELLED';

export interface DriverTodayLine {
  id: string;
  lineNo: number;
  description: string;
  unit: string;
  qtyPlanned: string;
  qtyActual: string | null;
  weightKg: string | null;
}

export interface DriverTodayDeliveryOrder {
  id: string;
  doNo: string | null;
  customerName: string;
  customerRef: string | null;
  status: string;
  podStatus: 'NONE' | 'PARTIAL' | 'COMPLETE';
  weightKg: string | null;
  cbm: string | null;
  lines: DriverTodayLine[];
  podRequirements: { success: PodField[]; failure: PodField[] } | null;
}

/** ข้อใน checklist POD ของลูกค้า (PodFieldDto — เฉพาะข้อที่ไม่ปิด) */
export type PodFieldType =
  'PHOTO' | 'SIGNATURE' | 'NOTE' | 'BARCODE' | 'BOOLEAN' | 'SINGLE_CHOICE' | 'PIN' | 'RATING';
export interface PodField {
  key: string;
  type: PodFieldType;
  level: 'DISABLED' | 'ENABLED' | 'REQUIRED';
  label?: string;
  minCount?: number;
  options?: string[];
  length?: number;
  max?: number;
}

export interface DriverTodayStop {
  id: string;
  sequence: number;
  type: 'PICKUP' | 'DELIVERY';
  status: 'PENDING' | 'ARRIVED' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
  outcome: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  plannedArrival: string | null;
  plannedDeparture: string | null;
  arrivedAt: string | null;
  departedAt: string | null;
  site: {
    id: string;
    name: string;
    address: SiteAddress | null;
    lat: number | null;
    lng: number | null;
    geofenceRadiusM: number;
    contact: { name: string; phone: string | null } | null;
    notes: string | null;
    openTime: string | null;
    closeTime: string | null;
  };
  deliveryOrders: DriverTodayDeliveryOrder[];
}

export interface DriverTodayTrip {
  id: string;
  tripNo: string | null;
  tripDate: string;
  status: TripStatus;
  role: 'PRIMARY' | 'RELIEF';
  plannedStartAt: string | null;
  plannedEndAt: string | null;
  dispatchedAt: string | null;
  cancelledAt: string | null;
  vehicle: DriverTodayVehicle | null;
  trailer: { id: string; plate: string } | null;
  partnerName: string | null;
  vehicleChangeable: boolean;
  stops: DriverTodayStop[];
  /** P2D-ST4-T05 เลขไมล์เริ่ม/ปิดของเที่ยว (M16 — DR-16) · optional = server รุ่นก่อน */
  odometer?: { startKm: number | null; endKm: number | null } | null;
}

/** P2D-ST4-T03/T04 เหตุผลหน้างาน (reason master หมวดส่งไม่สำเร็จ / ปฏิเสธรับ — DriverTodayStopReasonDto) */
export interface DriverStopReason {
  id: string;
  category: 'DELIVERY_FAILED' | 'REJECTED_BY_RECEIVER';
  label: string;
  requiresNote: boolean;
  requiresPhoto: boolean;
  autoReschedule: boolean;
}

/**
 * ค่าตั้งแอปของบริษัท (P2D-ST2-T05 — branch p2/st2-t05-driver-backoffice, DriverAppSettingsDto) — optional จนกว่าจะ merge
 * แอปใช้: hideContactPhone (DRV-114), geofenceDefaultM, allowArriveOutsideGeofence
 */
export interface DriverAppSettings {
  offlineEnabled?: boolean;
  offlineMaxHours?: number;
  hideContactPhone?: boolean;
  requireAcceptance?: boolean;
  geofenceDefaultM?: number;
  allowArriveOutsideGeofence?: boolean;
  allowAdvanceRequest?: boolean;
  allowGalleryPhotos?: boolean;
  minAppVersion?: string | null;
}

export interface DriverToday {
  serverTime: string;
  appSettings?: DriverAppSettings;
  today: string;
  dates: string[];
  dispatcherPhone: string | null;
  defaultVehicle: DriverTodayVehicle | null;
  vehicleOptions: DriverTodayVehicle[];
  vehicleChangeReasons: { id: string; label: string; requiresNote: boolean }[];
  /** P2D-ST4-T03/T04 · optional = server รุ่นก่อน */
  stopReasons?: DriverStopReason[];
  trips: DriverTodayTrip[];
}

/** `PATCH /v1/driver/today/vehicle` (DriverChangeVehicleDto → DriverVehicleChangeResultDto) */
export interface DriverChangeVehicle {
  vehicleId: string;
  reasonCodeId: string;
  note?: string;
}

export interface DriverVehicleChangeResult {
  vehicle: DriverTodayVehicle;
  trips: { id: string; tripNo: string | null; result: 'CHANGED' | 'UNCHANGED' | 'LOCKED' }[];
}

// ---------- sync batch (P2D-ST2-T03) ----------
export type StopEventType = 'ARRIVE' | 'DEPART' | 'LOADED' | 'COMPLETE' | 'FAIL' | 'DELAY' | 'NOTE';
export type StopOutcome = 'DELIVERED' | 'PARTIAL' | 'FAILED' | 'UNDELIVERED_RETAIN';

export interface DriverPodLine {
  lineNo?: number;
  doLineId?: string;
  qtyActual: string;
  rejectQty?: string | null;
  rejectReasonCodeId?: string | null;
  note?: string | null;
}

export interface DriverPod {
  deliveryOrderId: string;
  receiverName?: string | null;
  receiverRelation?: 'SELF' | 'SECURITY' | 'STAFF' | 'OTHER' | null;
  signatureDocumentId?: string | null;
  photoDocumentIds?: string[];
  fileDocumentIds?: string[];
  weighedKg?: string | null;
  customerRef?: string | null;
  note?: string | null;
  checks?: Record<string, boolean>;
  choices?: Record<string, string>;
  barcodes?: string[];
  pin?: string | null;
  rating?: number | null;
  lines?: DriverPodLine[];
}

export interface DriverBatchEvent {
  clientEventId: string;
  tripStopId: string;
  type: StopEventType;
  occurredAt: string;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  outcome?: StopOutcome | null;
  reasonCodeId?: string | null;
  note?: string | null;
  attachmentsPending?: number;
  deviceClockOffsetMs?: number | null;
  payload?: {
    etaMinutes?: number | null;
    marker?: 'WORK_START' | 'WORK_FINISH' | null;
    /** LOADED: จำนวนที่ขึ้นรถจริง (P2D-ST4-T02) */
    lines?: { doLineId: string; qtyLoaded: string }[];
    /** LOADED / FAIL (จุดรับ): รูป — `doc_…` หรือ clientDocumentId */
    photoDocumentIds?: string[];
  } | null;
  pods?: DriverPod[];
}

export interface DriverOdometerReading {
  clientEventId: string;
  vehicleId: string;
  tripId: string;
  readingKm: number;
  occurredAt: string;
  photoDocumentId?: string | null;
}

export interface DriverSyncBatch {
  events?: DriverBatchEvent[];
  odometerReadings?: DriverOdometerReading[];
}

export type SyncItemStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface DriverSyncResult {
  kind: 'event' | 'odometerReading';
  clientEventId: string | null;
  status: SyncItemStatus;
  serverId: string | null;
  flags?: string[];
  geofenceDistanceM?: number | null;
  /** เกินรัศมี geofence ของสถานที่ (เตือนไม่บล็อก — docs/01 §3.9 `geofence_warning`) */
  geofenceWarning?: boolean;
  podsState?: 'PENDING' | 'APPLIED' | 'FAILED';
  pods?: unknown[];
  error?: {
    code: string;
    status: number;
    title: string;
    errors?: { field: string; code: string; message: string }[];
    missing?: unknown[];
  };
}

export interface DriverSyncBatchResult {
  results: DriverSyncResult[];
  serverTime: string;
}

// ---------- ไฟล์ (P2D-ST2-T04 · P2D-ST4-T01) ----------
/** `POST /v1/documents` ด้วย token คนขับ (CreateDocumentDto) */
export interface DriverCreateDocument {
  /** ชนิดที่ token คนขับจองได้ (DRIVER_DOCUMENT_MAX_BYTES ของ server) */
  kind: 'POD_PHOTO' | 'POD_SIGNATURE' | 'ODOMETER_PHOTO' | 'ISSUE_PHOTO' | 'DVIR_PHOTO' | 'RECEIPT';
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: number;
  filename?: string;
  clientDocumentId: string;
  clientEventId?: string;
  exif?: { takenAt?: string | null; lat?: number | null; lng?: number | null };
}

/** DocumentDto (เฉพาะที่แอปใช้) — pending = PUT เนื้อไฟล์ไปที่ `uploadUrl` */
export interface DriverDocument {
  id: string;
  status: 'pending' | 'ready' | 'purged';
  uploadUrl?: string;
}

/** P2D-ST6-T04 `POST /v1/driver/positions` — จุดตำแหน่งหนึ่งจุด (DriverPositionDto: รถมาจากเที่ยว ไม่ส่งใน body) */
export interface DriverPosition {
  tripId: string;
  /** เวลาที่เครื่องจับตำแหน่ง (ISO มี offset) */
  occurredAt: string;
  lat: number;
  lng: number;
  /** กม./ชม. ทศนิยม 1 ตำแหน่ง (0–200) */
  speedKmh: number | null;
  /** องศาจากทิศเหนือ จำนวนเต็ม 0–359 */
  heading: number | null;
  /** เมตร จำนวนเต็ม */
  accuracyM: number | null;
}

export interface DriverPositionBatch {
  positions: DriverPosition[];
}

/** ผลต่อจุด (207) ตามลำดับใน `positions[]` */
export interface DriverPositionResult {
  index: number;
  status: 'applied' | 'duplicate' | 'rejected';
  error: { code: string; status: number; title: string } | null;
}

export interface DriverPositionBatchResult {
  results: DriverPositionResult[];
  applied: number;
  duplicate: number;
  rejected: number;
}

/** DRV-243 `PUT /v1/driver/location-state` — สถานะสิทธิ์/ระบบตำแหน่งของเครื่อง (ผู้จ่ายงานเห็นป้าย "คนขับปิดตำแหน่ง") */
export type DriverLocationState = 'ON' | 'PERMISSION_DENIED' | 'SERVICE_OFF';

export interface DriverLocationStateResult {
  state: DriverLocationState;
  occurredAt: string;
  /** false = รายงานนี้เก่ากว่าค่าที่ server เก็บแล้ว */
  applied: boolean;
}
