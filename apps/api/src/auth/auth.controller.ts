import { ipKey, RateLimitService, slidingWindow } from '../http/rate-limit/rate-limit.service';
import { isLocalEnv } from './tokens';
import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiResponse,
  ApiUnprocessableEntityResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import type { CookieOptions, Request, Response } from 'express';
import { Public } from '../common/decorators';
import { decodeIdOr404 } from '../common/ids';
import { ProblemException } from '../common/problem';
import { ApiKeyAuthService } from '../modules/api-keys/api-key-auth.service';
import { ApiServiceBusyResponse } from './auth-tx';
import { AuthService, type ClientInfo, type TokenPair } from './auth.service';
import { jwks } from './signing-keys';
import { DriverAuthService, type DriverTokens } from '../modules/driver-app/driver-auth.service';
import {
  DriverProfileDto,
  DriverSessionDeviceDto,
  DriverTenantChoicesDto,
  DriverTenantRefDto,
} from '../modules/driver-app/driver-auth.dto';

/** P2-ST2-T01 installationId ของแอปคนขับ / semver ของแอป */
const DEVICE_ID = /^[A-Za-z0-9._:-]{8,100}$/;
const SEMVER = /^\d{1,4}\.\d{1,4}\.\d{1,6}([-+][0-9A-Za-z.-]{1,30})?$/;
const QR_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const OPAQUE = /^[A-Za-z0-9_-]{20,200}$/;

/** code_verifier/challenge ตาม RFC 7636 (43–128 ตัว unreserved) */
const PKCE = /^[A-Za-z0-9\-._~]{43,128}$/;

export class LoginDto {
  @ApiProperty({ example: 'owner@example.co.th' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ format: 'password' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  password!: string;

  @ApiProperty({ description: 'PKCE S256: BASE64URL(SHA256(code_verifier))' })
  @Matches(PKCE)
  codeChallenge!: string;

  @ApiPropertyOptional({
    example: 'ten_…',
    description: 'ระบุเมื่อ API ตอบ tenant_selection_required (อีเมลเป็นสมาชิกหลายบริษัท)',
  })
  @IsOptional()
  @IsString()
  tenantId?: string;
}

export class LoginResultDto {
  @ApiProperty({ description: 'authorization code ใช้ครั้งเดียว อายุ 60 วินาที' }) code!: string;
  @ApiProperty({ example: 60 }) expiresIn!: number;
}

const GRANT_TYPES = [
  'authorization_code',
  'refresh_token',
  'client_credentials',
  'otp',
  'driver_qr',
] as const;
type GrantType = (typeof GRANT_TYPES)[number];

// ── P2-ST2-T01 แอปคนขับ (grant_type=otp / refresh_token + deviceId) — docs/01 §5.5 ──
export class DriverTokenFields {
  @ApiPropertyOptional({ example: '0812345678', description: 'grant otp — เบอร์มือถือไทย' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({ example: '123456', description: 'grant otp — รหัส 6 หลักจาก SMS' })
  @IsOptional()
  @Matches(/^\d{6}$/)
  otp?: string;

  @ApiPropertyOptional({
    description:
      'grant driver_qr (D-85) — token ใน QR หลัง `TMSDRV1:` (ส่ง qrToken หรือ loginCode อย่างใดอย่างหนึ่ง)',
  })
  @IsOptional()
  @Matches(QR_TOKEN)
  qrToken?: string;

  @ApiPropertyOptional({ description: 'เหมือน qrToken' })
  @IsOptional()
  @Matches(QR_TOKEN)
  qr_token?: string;

  @ApiPropertyOptional({
    example: '40718265',
    description: 'grant driver_qr (D-85) — รหัส 8 หลักใต้ QR',
  })
  @IsOptional()
  @Matches(/^\d{8}$/)
  loginCode?: string;

  @ApiPropertyOptional({ description: 'เหมือน loginCode' })
  @IsOptional()
  @Matches(/^\d{8}$/)
  login_code?: string;

  @ApiPropertyOptional({
    example: '3f1c2a9e-5b7d-4e1a-9c2f-0a1b2c3d4e5f',
    description:
      'grant otp / refresh_token ของแอปคนขับ — id ที่แอปสร้างตอนติดตั้ง (ติดตั้งใหม่ = id ใหม่ = ต้อง OTP ใหม่)',
  })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({ description: 'RFC 6749 snake_case — เหมือน deviceId' })
  @IsOptional()
  @Matches(DEVICE_ID)
  device_id?: string;

  @ApiPropertyOptional({ enum: ['android', 'ios'], description: 'grant otp' })
  @IsOptional()
  @IsIn(['android', 'ios'])
  platform?: 'android' | 'ios';

  @ApiPropertyOptional({ example: '1.0.0', description: 'grant otp / refresh_token — เวอร์ชันแอป' })
  @IsOptional()
  @Matches(SEMVER)
  appVersion?: string;

  @ApiPropertyOptional({ description: 'เหมือน appVersion' })
  @IsOptional()
  @Matches(SEMVER)
  app_version?: string;

  @ApiPropertyOptional({ example: '14', description: 'grant otp — เวอร์ชัน OS' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  osVersion?: string;

  @ApiPropertyOptional({ example: 'Samsung SM-A155F', description: 'grant otp — รุ่นเครื่อง' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @ApiPropertyOptional({ description: 'grant otp — FCM / APNs token' })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  pushToken?: string;

  @ApiPropertyOptional({ description: 'เหมือน pushToken' })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  push_token?: string;

  @ApiPropertyOptional({
    example: 'ten_0123456789abcdef0123456789abcdef',
    description: 'grant otp — บริษัทที่เลือก (หลังได้ 300 `{tenants}`)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  tenantId?: string;

  @ApiPropertyOptional({ description: 'เหมือน tenantId' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  tenant_id?: string;

  @ApiPropertyOptional({
    description:
      'grant otp — "จำเครื่องนี้ 30 วัน" (ไม่ส่ง = true · false = จำถึงสิ้นกะ 12 ชั่วโมง)',
  })
  @IsOptional()
  @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value))
  @IsBoolean()
  remember?: boolean;

  @ApiPropertyOptional({
    description: 'refresh_token ของแอปคนขับ (คู่กับ deviceId) — เว็บใช้ cookie `tms_rt` แทน',
  })
  @IsOptional()
  @Matches(OPAQUE)
  refreshToken?: string;

  @ApiPropertyOptional({ description: 'RFC 6749 §6 — เหมือน refreshToken' })
  @IsOptional()
  @Matches(OPAQUE)
  refresh_token?: string;
}

/**
 * คำขอ token — รับได้ 2 รูปแบบ (D-81 · D68-42 · 23 พ.ย. 2569, docs/04 G1 "OAuth2 client credentials"):
 * - JSON camelCase (เดิม: `grantType`, `clientId`, `clientSecret`, `codeVerifier`)
 * - `application/x-www-form-urlencoded` ชื่อ snake_case ตาม RFC 6749 (`grant_type`, `client_id`, `client_secret`, `code_verifier`)
 * ส่งชื่อแบบใดแบบหนึ่ง (ส่งทั้งสองแบบแล้วค่าไม่ตรงกัน → 422)
 */
export class TokenRequestDto extends DriverTokenFields {
  @ApiPropertyOptional({
    enum: GRANT_TYPES,
    description:
      'client_credentials (ST7-T01) = client ภายนอกด้วย API key: clientId `key_…` + clientSecret `tk_live_…` (หรือ HTTP Basic) → JWT RS256 1 ชม. · ' +
      'otp (P2-ST2-T01) = แอปคนขับ: phone + otp + deviceId + platform + appVersion → JWT scope `driver` 15 นาที + refreshToken ผูกเครื่อง (หลายบริษัท = 300 `{tenants}` ส่งซ้ำพร้อม tenantId) · ' +
      'driver_qr (D-85) = แอปคนขับด้วย QR ที่บริษัทออกให้: qrToken หรือ loginCode + deviceId + platform + appVersion → token เหมือน otp (90 วันนับจากต่ออายุล่าสุด) · ' +
      'refresh_token + refreshToken + deviceId = ต่ออายุของแอปคนขับ (ไม่ใช้ cookie) · ต้องส่ง grantType หรือ grant_type',
  })
  @IsOptional()
  @IsIn(GRANT_TYPES)
  grantType?: GrantType;

  @ApiPropertyOptional({ enum: GRANT_TYPES, description: 'RFC 6749 — เหมือน grantType' })
  @IsOptional()
  @IsIn(GRANT_TYPES)
  grant_type?: GrantType;

  @ApiPropertyOptional({ description: 'grantType=authorization_code' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  code?: string;

  @ApiPropertyOptional({ description: 'grantType=authorization_code (PKCE)' })
  @IsOptional()
  @Matches(PKCE)
  codeVerifier?: string;

  @ApiPropertyOptional({ description: 'RFC 6749/7636 — เหมือน codeVerifier' })
  @IsOptional()
  @Matches(PKCE)
  code_verifier?: string;

  @ApiPropertyOptional({
    example: 'tk_live_8f3a',
    description:
      'grantType=client_credentials — id ของ key (`key_…`) หรือ prefix ที่แสดงในหน้าจอ · หรือส่งใน Authorization: Basic',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  clientId?: string;

  @ApiPropertyOptional({ description: 'RFC 6749 — เหมือน clientId' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  client_id?: string;

  @ApiPropertyOptional({
    description: 'grantType=client_credentials — API key เต็ม (`tk_live_…`)',
    format: 'password',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  clientSecret?: string;

  @ApiPropertyOptional({ description: 'RFC 6749 — เหมือน clientSecret', format: 'password' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  client_secret?: string;

  @ApiPropertyOptional({
    example: 'orders:read orders:write',
    description:
      'grantType=client_credentials — scope ที่ขอ (คั่นด้วยช่องว่าง ⊆ scope ของ key; ไม่ส่ง = ทั้งหมด)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  scope?: string;
}

/** รวมชื่อ camelCase / snake_case (RFC 6749) เป็นค่าเดียว — ส่งทั้งคู่แต่ไม่ตรงกัน = 422 */
export function normalizeTokenRequest(b: TokenRequestDto): {
  grantType: GrantType;
  code?: string;
  codeVerifier?: string;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  driver: {
    phone?: string;
    otp?: string;
    deviceId?: string;
    platform?: 'android' | 'ios';
    appVersion?: string;
    osVersion?: string;
    model?: string;
    pushToken?: string;
    tenantId?: string;
    remember?: boolean;
    refreshToken?: string;
    qrToken?: string;
    loginCode?: string;
  };
} {
  const errors: { field: string; code: string; message: string }[] = [];
  const pick = <T>(camel: keyof TokenRequestDto, snake: keyof TokenRequestDto): T | undefined => {
    const a = b[camel] as T | undefined;
    const s = b[snake] as T | undefined;
    if (a !== undefined && s !== undefined && a !== s)
      errors.push({
        field: String(snake),
        code: 'conflict',
        message: `${String(camel)} and ${String(snake)} differ`,
      });
    return a ?? s;
  };
  const grantType = pick<GrantType>('grantType', 'grant_type');
  const codeVerifier = pick<string>('codeVerifier', 'code_verifier');
  const clientId = pick<string>('clientId', 'client_id');
  const clientSecret = pick<string>('clientSecret', 'client_secret');
  const driver = {
    phone: b.phone,
    otp: b.otp,
    deviceId: pick<string>('deviceId', 'device_id'),
    platform: b.platform,
    appVersion: pick<string>('appVersion', 'app_version'),
    osVersion: b.osVersion,
    model: b.model,
    pushToken: pick<string>('pushToken', 'push_token'),
    tenantId: pick<string>('tenantId', 'tenant_id'),
    remember: b.remember,
    refreshToken: pick<string>('refreshToken', 'refresh_token'),
    qrToken: pick<string>('qrToken', 'qr_token'),
    loginCode: pick<string>('loginCode', 'login_code'),
  };
  if (grantType === 'otp')
    for (const f of ['phone', 'otp', 'deviceId', 'platform', 'appVersion'] as const)
      if (!driver[f]) errors.push({ field: f, code: 'required', message: `${f} is required` });
  if (grantType === 'driver_qr') {
    for (const f of ['deviceId', 'platform', 'appVersion'] as const)
      if (!driver[f]) errors.push({ field: f, code: 'required', message: `${f} is required` });
    if (!driver.qrToken === !driver.loginCode)
      errors.push({
        field: 'qrToken',
        code: 'required',
        message: 'send exactly one of qrToken or loginCode',
      });
  }
  if (!grantType)
    errors.push({
      field: 'grantType',
      code: 'isIn',
      message: 'grantType or grant_type is required',
    });
  if (errors.length || !grantType)
    throw new ProblemException('validation_failed', undefined, errors);
  return {
    grantType,
    code: b.code,
    codeVerifier,
    clientId,
    clientSecret,
    scope: b.scope,
    driver,
  };
}

export class TokenDto {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ example: 'Bearer' }) tokenType!: string;
  @ApiProperty({ example: 900, description: 'วินาที' }) expiresIn!: number;
  @ApiPropertyOptional({ description: 'client_credentials: scope ที่ได้จริง' }) scope?: string;
  @ApiPropertyOptional({
    description:
      'RFC 6749 §5.1 — มีเฉพาะเมื่อขอแบบ application/x-www-form-urlencoded (ค่าเดียวกับ accessToken)',
  })
  access_token?: string;
  @ApiPropertyOptional({ example: 'Bearer', description: 'RFC 6749 §5.1 — เฉพาะคำขอแบบ form' })
  token_type?: string;
  @ApiPropertyOptional({ example: 3600, description: 'RFC 6749 §5.1 — เฉพาะคำขอแบบ form' })
  expires_in?: number;

  // ── P2-ST2-T01 แอปคนขับ (grant otp / refresh_token + deviceId) ──
  @ApiPropertyOptional({
    description:
      'แอปคนขับ: refresh token ของเครื่อง (แสดงครั้งเดียว · หมุนทุกครั้ง · server เก็บแค่ hash) — เว็บได้ทาง cookie แทน',
  })
  refreshToken?: string;
  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description:
      'แอปคนขับ: จำเครื่องถึงเวลานี้ — หลังจากนั้นต้องเข้าสู่ระบบใหม่ (grant otp: ต่ออายุไม่ยืดวัน · driver_qr: 90 วันนับจากต่ออายุล่าสุด)',
  })
  refreshExpiresAt?: string;
  @ApiPropertyOptional({ type: DriverSessionDeviceDto }) device?: DriverSessionDeviceDto;
  @ApiPropertyOptional({ type: DriverProfileDto }) driver?: DriverProfileDto;
  @ApiPropertyOptional({ type: DriverTenantRefDto }) tenant?: DriverTenantRefDto;
  @ApiPropertyOptional({ description: 'RFC 6749 §5.1 — เฉพาะคำขอแบบ form (แอปคนขับ)' })
  refresh_token?: string;
}

/** P2-ST2-T01 ผลของ grant แอปคนขับ → TokenDto */
function driverTokenDto(t: DriverTokens): TokenDto {
  return {
    accessToken: t.accessToken,
    tokenType: t.tokenType,
    expiresIn: t.expiresIn,
    scope: 'driver',
    refreshToken: t.refreshToken,
    refreshExpiresAt: t.refreshExpiresAt,
    device: t.device,
    driver: t.driver,
    tenant: t.tenant,
  };
}

/** POST /oauth/revoke — เว็บไม่ส่ง body (cookie) · แอปคนขับส่ง token + deviceId */
export class RevokeRequestDto {
  @ApiPropertyOptional({ description: 'แอปคนขับ: refresh token ของเครื่องนี้ (RFC 7009)' })
  @IsOptional()
  @Matches(OPAQUE)
  token?: string;

  @ApiPropertyOptional({ description: 'แอปคนขับ: installationId ของเครื่อง' })
  @IsOptional()
  @Matches(DEVICE_ID)
  deviceId?: string;

  @ApiPropertyOptional({ description: 'เหมือน deviceId' })
  @IsOptional()
  @Matches(DEVICE_ID)
  device_id?: string;
}

/** คำขอแบบ form (RFC 6749) → ตอบชื่อ snake_case ตาม §5.1 ด้วย (คงชื่อ camelCase เดิมไว้ — ไม่เปลี่ยนสัญญา JSON) */
function withRfcFields(req: Request, t: TokenDto): TokenDto {
  if (!req.is('application/x-www-form-urlencoded')) return t;
  return {
    ...t,
    access_token: t.accessToken,
    token_type: t.tokenType,
    expires_in: t.expiresIn,
    ...(t.refreshToken ? { refresh_token: t.refreshToken } : {}),
  };
}

export class JwksDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'RSA public keys (RFC 7517) ที่ใช้ตรวจ token ของ client credentials',
  })
  keys!: Record<string, unknown>[];
}

/** HTTP Basic (RFC 6749 §2.3.1) → [client_id, client_secret] */
function basicCredentials(req: Request): [string, string] | null {
  const h = req.header('authorization') ?? '';
  if (!h.startsWith('Basic ')) return null;
  const raw = Buffer.from(h.slice(6), 'base64').toString('utf8');
  const i = raw.indexOf(':');
  if (i < 0) return null;
  try {
    return [decodeURIComponent(raw.slice(0, i)), decodeURIComponent(raw.slice(i + 1))];
  } catch {
    return null;
  }
}

/**
 * review T-1 (login CSRF): grant ที่ตั้ง cookie (`authorization_code`, `refresh_token`) รับเฉพาะคำขอจากหน้าเว็บของเราเอง
 * - body แบบ form (ส่งข้ามเว็บได้โดยไม่ preflight) → 403 · form ใช้ได้เฉพาะ `client_credentials` (API client ไม่มี cookie)
 * - `Sec-Fetch-Site` ต้องเป็น same-origin / none / ไม่ส่ง (client ที่ไม่ใช่เบราว์เซอร์) — อื่น ๆ ผ่านได้เมื่อ `Origin` ตรงกับ
 *   `PUBLIC_WEB_BASE_URL` (เว็บอยู่คนละ origin กับ API) · ไม่ผ่าน → 403 `forbidden`
 */
export function assertCookieGrantSameSite(req: Request): void {
  if (req.is('application/x-www-form-urlencoded'))
    throw new ProblemException(
      'forbidden',
      'this grant sets a session cookie and accepts JSON only (form bodies are for client_credentials)',
    );
  const site = req.header('sec-fetch-site');
  if (site === undefined || site === 'same-origin' || site === 'none') return;
  const web = process.env.PUBLIC_WEB_BASE_URL;
  const origin = req.header('origin');
  let allowed = false;
  try {
    allowed = !!web && !!origin && new URL(web).origin === new URL(origin).origin;
  } catch {
    allowed = false;
  }
  if (!allowed)
    throw new ProblemException('forbidden', 'cross-site request to a cookie-setting grant');
}

export const REFRESH_COOKIE = 'tms_rt';
const COOKIE_PATH = '/v1/oauth';

function cookieOptions(expires?: Date): CookieOptions {
  return {
    httpOnly: true,
    secure: !isLocalEnv(),
    sameSite: 'strict',
    path: COOKIE_PATH,
    ...(expires ? { expires } : {}),
  };
}

function clientOf(req: Request): ClientInfo {
  return { ip: req.ip ?? 'unknown', userAgent: req.header('user-agent') ?? undefined };
}

/**
 * Login ของ UI (ST1-T01, T04) — Authorization Code + PKCE (plan/02 T-04)
 * 1) POST /auth/login → code  2) POST /oauth/token (authorization_code + codeVerifier) → access token + refresh cookie
 * 3) POST /oauth/token (refresh_token, อ่านจาก httpOnly cookie) → access token ใหม่  4) POST /oauth/revoke ออกจากระบบ
 */
/** ST7-T08: เพดานขอ token (`POST /oauth/token`) — หน้าต่างเลื่อน 1 นาที */
export const TOKEN_PER_IP_PER_MIN = Number(process.env.TOKEN_RATE_LIMIT_PER_IP_PER_MIN ?? 120);
export const TOKEN_PER_CLIENT_PER_MIN = 30;

@ApiTags('auth')
@Public()
@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly apiKeys: ApiKeyAuthService,
    private readonly limiter: RateLimitService,
    private readonly drivers: DriverAuthService,
  ) {}

  @Post('auth/login')
  @HttpCode(200)
  @ApiOkResponse({ type: LoginResultDto })
  @ApiUnauthorizedResponse({ description: 'invalid_credentials' })
  @ApiConflictResponse({
    description:
      'tenant_selection_required — มี `tenants: [{id, name, status}]` · signup_incomplete — อีเมล/รหัสของการสมัครที่ยังไม่เสร็จ มี `signupToken` (ใช้ทำต่อที่ /v1/public/signup/session — P1-ST2-T03)',
  })
  @ApiTooManyRequestsResponse({ description: 'account_locked — มี header Retry-After' })
  @ApiServiceBusyResponse()
  @ApiUnauthorizedResponse({
    description:
      'mfa_required / mfa_enrollment_required — มี `mfaToken` ใช้ต่อที่ /v1/auth/2fa/verify หรือ /v1/auth/2fa/enroll',
  })
  async login(@Body() body: LoginDto, @Req() req: Request): Promise<LoginResultDto> {
    const tenantId = body.tenantId ? decodeIdOr404('tenant', body.tenantId) : undefined;
    return this.auth.login(
      {
        email: body.email,
        password: body.password,
        codeChallenge: body.codeChallenge,
        tenantId,
        trustedDevice: req.cookies?.['tms_td'] as string | undefined,
      },
      clientOf(req),
    );
  }

  @Post('oauth/token')
  @HttpCode(200)
  @ApiConsumes('application/json', 'application/x-www-form-urlencoded')
  @ApiOkResponse({
    type: TokenDto,
    description:
      'authorization_code / refresh_token: ตั้ง refresh token ใน cookie httpOnly `tms_rt` — รับเฉพาะ JSON จากหน้าเว็บเดียวกัน (form / `Sec-Fetch-Site` ข้ามเว็บ → 403 `forbidden`) · client_credentials: รับ JSON หรือ form (RFC 6749) ไม่มี refresh token (error: 401 invalid_client / key_revoked / key_expired, 400 invalid_scope, 403 ip_not_allowed / api_disabled_by_platform)',
  })
  @ApiResponse({
    status: 300,
    type: DriverTenantChoicesDto,
    description:
      'grant otp: เบอร์นี้เป็นคนขับหลายบริษัท — ส่งซ้ำ (เบอร์ + รหัสเดิม + deviceId) พร้อม `tenantId` (รหัสใช้ได้จนหมดอายุ 5 นาที)',
  })
  @ApiBadRequestResponse({
    description:
      'invalid_grant — code/refresh ไม่ถูกต้อง · แอปคนขับ: refresh token เพิ่งถูกหมุนโดยคำขอที่มาพร้อมกัน (ลองใหม่ด้วยตัวล่าสุด)',
  })
  @ApiUnauthorizedResponse({
    description:
      'แอปคนขับ: driver_reauth_required — เครื่องถูกเพิกถอน / ครบวันที่จำไว้ / deviceId ไม่ตรง / คนขับถูกปิด (ต้องเข้าสู่ระบบใหม่)',
  })
  @ApiForbiddenResponse({
    description:
      'แอปคนขับ: driver_not_registered (หลังรหัสถูก) / driver_carrier_use_link / driver_app_not_enabled / driver_tenant_unavailable',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'grant otp: otp_invalid (มี `attemptsLeft`) / otp_expired / validation_failed (`tenantId` not_a_choice) · grant driver_qr: driver_login_code_invalid (ไม่รู้จัก/หมดอายุ/ใช้แล้ว ตอบเหมือนกัน)',
  })
  @ApiTooManyRequestsResponse({
    description: `rate_limited — เกิน ${TOKEN_PER_IP_PER_MIN} ครั้ง/นาที ต่อ IP หรือ ${TOKEN_PER_CLIENT_PER_MIN} ครั้ง/นาที ต่อ client id (client_credentials) มี header Retry-After · grant otp: otp_locked (ผิด 5 ครั้ง ล็อก 15 นาที) · grant driver_qr ด้วย loginCode: ผิดเกินเพดานต่อ IP / ทั้งระบบ (สแกน QR ไม่กระทบ)`,
  })
  async token(
    @Body() raw: TokenRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TokenDto | DriverTenantChoicesDto> {
    let pair: TokenPair;
    const body = normalizeTokenRequest(raw);
    const basic = body.grantType === 'client_credentials' ? basicCredentials(req) : null;
    const id = basic?.[0] ?? body.clientId;
    // ST7-T08 (review M3): จำกัดก่อนตรวจรหัส (กันเดา secret) — ต่อ IP ทุก grant + ต่อ client id · ฐานใช้ไม่ได้ = 503
    await this.limiter.assert(
      [
        slidingWindow(`otk:ip:${ipKey(req.ip)}`, TOKEN_PER_IP_PER_MIN, 60_000, 'ip'),
        ...(body.grantType === 'client_credentials' && id
          ? [
              slidingWindow(
                `otk:c:${String(id).slice(0, 100)}`,
                TOKEN_PER_CLIENT_PER_MIN,
                60_000,
                'key',
              ),
            ]
          : []),
      ],
      res,
    );
    if (body.grantType === 'client_credentials') {
      const sec = basic?.[1] ?? body.clientSecret;
      if (!id || !sec) throw new ProblemException('invalid_client');
      const t = await this.apiKeys.issueToken(id, sec, body.scope, req.ip);
      res.setHeader('Cache-Control', 'no-store');
      return withRfcFields(req, {
        accessToken: t.accessToken,
        tokenType: 'Bearer',
        expiresIn: t.expiresIn,
        scope: t.scope,
      });
    }
    // P2-ST2-T01 แอปคนขับ (docs/01 §5.5) — ไม่ใช้ cookie (รับ JSON หรือ form) · token อยู่ใน body
    if (body.grantType === 'otp') {
      const d = body.driver;
      const r = await this.drivers.otpGrant(
        {
          phone: d.phone!,
          otp: d.otp!,
          remember: d.remember,
          tenantId: d.tenantId,
          device: {
            installationId: d.deviceId!,
            platform: d.platform!,
            appVersion: d.appVersion!,
            osVersion: d.osVersion,
            model: d.model,
            pushToken: d.pushToken,
          },
        },
        { ip: req.ip },
        res,
      );
      res.setHeader('Cache-Control', 'no-store');
      if (r.kind === 'choose') {
        res.status(300);
        return { tenants: r.tenants };
      }
      return withRfcFields(req, driverTokenDto(r.tokens));
    }
    // D-85 แอปคนขับเข้าด้วย QR / รหัส 8 หลักที่บริษัทออกให้
    if (body.grantType === 'driver_qr') {
      const d = body.driver;
      const t = await this.drivers.qrGrant(
        {
          qrToken: d.qrToken,
          loginCode: d.loginCode,
          device: {
            installationId: d.deviceId!,
            platform: d.platform!,
            appVersion: d.appVersion!,
            osVersion: d.osVersion,
            model: d.model,
            pushToken: d.pushToken,
          },
        },
        { ip: req.ip },
      );
      res.setHeader('Cache-Control', 'no-store');
      return withRfcFields(req, driverTokenDto(t));
    }
    if (body.grantType === 'refresh_token' && body.driver.deviceId) {
      if (!body.driver.refreshToken) throw new ProblemException('invalid_grant');
      const t = await this.drivers.refresh(
        {
          refreshToken: body.driver.refreshToken,
          deviceId: body.driver.deviceId,
          appVersion: body.driver.appVersion,
        },
        { ip: req.ip },
      );
      res.setHeader('Cache-Control', 'no-store');
      return withRfcFields(req, driverTokenDto(t));
    }
    assertCookieGrantSameSite(req); // review T-1 — ก่อนตรวจ code/cookie
    if (body.grantType === 'authorization_code') {
      if (!body.code || !body.codeVerifier) throw new ProblemException('invalid_grant');
      pair = await this.auth.exchangeCode(
        body.code,
        body.codeVerifier,
        clientOf(req),
        req.cookies?.[REFRESH_COOKIE] as string | undefined,
      );
    } else {
      // refresh ของ UI อ่าน cookie เท่านั้น (form/ข้ามเว็บถูกกันที่ assertCookieGrantSameSite แล้ว)
      // (`refresh_token` ใน body ตาม RFC 6749 §6 มากับงาน Auth Code + PKCE/RS256 ของ UI ก่อนเปิด Open API — D68-42)
      const rt = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      // ไม่มี cookie เลย = ไม่ได้ login (401 — เว็บไม่ต้องลองซ้ำ; 400 สงวนไว้สำหรับ cookie ที่เพิ่งถูกหมุน)
      if (!rt) throw new ProblemException('unauthorized');
      try {
        pair = await this.auth.refresh(rt, clientOf(req));
      } catch (e) {
        res.clearCookie(REFRESH_COOKIE, cookieOptions());
        throw e;
      }
    }
    res.cookie(REFRESH_COOKIE, pair.refreshToken, cookieOptions(pair.refreshExpiresAt));
    res.setHeader('Cache-Control', 'no-store');
    return withRfcFields(req, {
      accessToken: pair.accessToken,
      tokenType: 'Bearer',
      expiresIn: pair.expiresIn,
    });
  }

  /** กุญแจสาธารณะสำหรับตรวจ token ของ client credentials (RS256) — หมุนกุญแจดู auth/signing-keys.ts */
  @Get('.well-known/jwks.json')
  @ApiOkResponse({ type: JwksDto })
  async jwks(@Res({ passthrough: true }) res: Response): Promise<JwksDto> {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return (await jwks()) as unknown as JwksDto;
  }

  @Post('oauth/revoke')
  @HttpCode(204)
  @ApiBody({ type: RevokeRequestDto, required: false })
  @ApiNoContentResponse({
    description:
      'เว็บ: ออกจากระบบด้วย cookie · แอปคนขับ: ส่ง `token` (refresh token) + `deviceId` → เพิกถอนเครื่องนี้ (ตอบ 204 เสมอ)',
  })
  async revoke(
    @Body() body: RevokeRequestDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    // P2-ST2-T01 แอปคนขับออกจากระบบ (RFC 7009 `token`) — ไม่ใช้ cookie
    const deviceId = body.deviceId ?? body.device_id;
    if (body.token && deviceId) {
      await this.drivers.logout(body.token, deviceId, { ip: req.ip });
      return;
    }
    // ST9-T13 R2 (L-03): ใช้ cookie เหมือน refresh — รับเฉพาะคำขอจากหน้าเว็บเดียวกัน (Sec-Fetch-Site / Origin) กันบังคับออกจากระบบข้ามเว็บ
    assertCookieGrantSameSite(req);
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE] as string | undefined);
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
  }
}
