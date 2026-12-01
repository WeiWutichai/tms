import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { scopeAllows } from '@tms/domain';
import { webBaseUrl } from '../../auth/password-reset.controller';
import { AuditService } from '../../audit/audit.service';
import { BlindIndex } from '../../common/blind-index';
import { FieldCipher } from '../../common/crypto';
import { encodeId, tryDecodeId, type IdKind } from '../../common/ids';
import { ProblemException } from '../../common/problem';
import { requestContext } from '../../common/request-context';
import { DbService } from '../../db/db.service';
import { isThaiPhone, phoneNorm } from '../drivers/drivers.service';
import { decodeLinkToken } from '../links/magic-link.service';
import { lockKey } from '../master/master-kit';
import {
  LINE_USER_ID_RE,
  type ChannelKey,
  type ChannelStatusDto,
  type MessageDeliveryDto,
  type MessageDeliveryListQuery,
  type MessagingSettingsDto,
  type SendLinkDto,
  type UpdateMessagingSettingsDto,
} from './messaging.dto';
import { MessagingProviders } from './messaging.providers';
import { maskRecipient, type MessageChannel } from './providers';
import { driverAppInstallUrl, isLinkKind, kindTemplates, LINK_KINDS } from './link-kinds';
import { messageName, type MessageTemplate } from './templates';

/** เพดานต่อ tenant / ชั่วโมง (กันส่งรัว — ค่าใช้จ่าย SMS + LINE quota) */
export const TENANT_PER_HOUR = 300;
/** เพดานต่อผู้รับ / ชั่วโมง ในบริษัทเดียว (กันก่อกวนผู้รับคนเดียว) */
export const RECIPIENT_PER_HOUR = 5;
/** เพดานต่อผู้รับ / ชั่วโมง ข้ามทุกบริษัท (ช่อง SMS ใช้บัญชีของระบบ — review ST3-T21 M1) */
export const RECIPIENT_PLATFORM_PER_HOUR = 10;

const CHANNEL: Record<ChannelKey, MessageChannel> = { line: 'LINE', sms: 'SMS' };
const KEY: Record<string, ChannelKey> = { LINE: 'line', SMS: 'sms' };

/** คอลัมน์ที่ role แอปอ่านได้ (migration 0062 — vars/recipient_enc อ่านไม่ได้) */
const SAFE_SELECT = {
  id: true,
  channel: true,
  template: true,
  status: true,
  recipientMasked: true,
  recipientType: true,
  recipientRefId: true,
  magicLinkId: true,
  entityType: true,
  entityId: true,
  attempts: true,
  runAt: true,
  provider: true,
  providerMessageId: true,
  errorCode: true,
  createdAt: true,
  sentAt: true,
  failedAt: true,
} satisfies Prisma.MessageDeliverySelect;
type SafeRow = Prisma.MessageDeliveryGetPayload<{ select: typeof SAFE_SELECT }>;

const ENTITY_KIND: Record<string, IdKind> = {
  carrier: 'carrier',
  driver: 'driver',
  trip: 'trip',
  subcon_offer: 'subconOffer',
  carrier_settlement: 'settlement',
};

const bad = (field: string, code: string, message: string) =>
  new ProblemException('validation_failed', message, [{ field, code, message }]);

/**
 * ส่งลิงก์ทาง LINE/SMS (ST3-T21) — เขียนแถว outbox ใน transaction ของคำขอ (rollback = ไม่ส่ง), worker ส่งจริง
 * ส่งได้เฉพาะลิงก์ที่ระบบออกและยังใช้ได้ของบริษัทนี้ (ไม่รับ URL อื่น — กันใช้ระบบเราส่งสแปม/ฟิชชิง)
 * ผู้รับ = ช่องทางติดต่อที่บันทึกไว้ของผู้รับเหมาเจ้าของลิงก์เท่านั้น (ไม่รับเบอร์/userId ที่พิมพ์เอง — review M1)
 * outbox ไม่เก็บเนื้อความ/ลิงก์ — เก็บตัวแปร template + magic_link_id ให้ worker render ตอนส่ง (review M2)
 * ผู้รับเข้ารหัส + ปิดบัง · ส่งไม่ได้ = ผู้ใช้ยังคัดลอกลิงก์ไปส่งเองได้เสมอ (fallback ของเกณฑ์ตรวจรับ)
 */
@Injectable()
export class MessagingService {
  private cipherInstance?: FieldCipher;
  private blindInstance?: BlindIndex;

  constructor(
    private readonly db: DbService,
    private readonly providers: MessagingProviders,
    private readonly audit: AuditService,
  ) {}

  private get cipher() {
    return (this.cipherInstance ??= new FieldCipher());
  }
  private get blind() {
    return (this.blindInstance ??= new BlindIndex());
  }

  // ---------- ช่องทาง ----------

  private async setting() {
    return this.db.tx.messagingSetting.findFirst();
  }

  async channels(): Promise<ChannelStatusDto[]> {
    const s = await this.setting();
    return (['line', 'sms'] as const).map((k) => {
      const reason = this.unavailable(CHANNEL[k], s);
      return { channel: k, available: !reason, reason };
    });
  }

  /** null = ส่งได้ */
  private unavailable(
    ch: MessageChannel,
    s: { lineEnabled: boolean; lineTokenEnc: string | null; smsEnabled: boolean } | null,
  ): 'provider_disabled' | 'not_configured' | 'channel_disabled' | null {
    const p = this.providers.get(ch);
    if (!p) return 'provider_disabled';
    // ปิดเป็นค่าเริ่มต้นทั้งสองช่อง — admin ของบริษัทเปิดเอง (review M1)
    if (ch === 'SMS') return s?.smsEnabled ? null : 'channel_disabled';
    // mock (dev/test) ไม่ต้องตั้ง token · LINE จริง = ต้องตั้ง token
    if (p.needsTenantCredentials && !s?.lineTokenEnc) return 'not_configured';
    return s?.lineEnabled ? null : 'channel_disabled';
  }

  // ---------- ส่ง ----------

  async sendLink(input: SendLinkDto): Promise<MessageDeliveryDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const channel = CHANNEL[input.channel];
    const { kind, link } = await this.resolveLink(input.url);
    const k = LINK_KINDS[kind];
    if (!scopeAllows(ctx.scopes ?? [], k.sendScope))
      throw new ProblemException('permission_denied');

    // ผู้รับ = ผู้รับเหมาเจ้าของลิงก์ (ช่องทางที่บันทึกไว้เท่านั้น) · ข้อเสนองาน (ST3-T23) = รถร่วมของการจ้างที่ยังรอตอบ
    let carrierId = link.entityId;
    let ref: string | null = null;
    if (kind === 'trip_offer') {
      const offer = await tx.subconOffer.findFirst({
        where: { id: link.entityId },
        select: { carrierId: true, status: true, trip: { select: { tripNo: true } } },
      });
      if (!offer || offer.status !== 'OFFERED')
        throw bad(
          'url',
          'offer_closed',
          'the job offer of this link is no longer awaiting a reply',
        );
      carrierId = offer.carrierId;
      ref = offer.trip.tripNo;
    }
    let template: MessageTemplate = k.template;
    if (kind === 'settlement_review') {
      // ST6-T05: รถร่วมของใบ · ลิงก์ตรวจ (ดู + ตอบ) ส่งได้เฉพาะใบที่ยังรอรถร่วมตรวจ (ST6-T06: DISPUTED ยังตอบได้)
      // D-62: ลิงก์ดูอย่างเดียว (action `settlement.view` อย่างเดียว — ออกให้ใบ APPROVED/PAID, D-59) → template ดูสถานะการจ่าย
      // ชนิดลิงก์กับสถานะใบต้องตรงกัน — ลิงก์ตรวจเดิมของใบที่อนุมัติแล้วส่งไม่ได้ (ข้อความ "ให้ตรวจ" ผิด — ออกลิงก์ใหม่แทน)
      // FOR SHARE: กันอนุมัติ/จ่าย/เรียกกลับ (FOR UPDATE) แทรกระหว่างตรวจสถานะกับลงคิว (review D-62)
      await tx.$queryRaw`SELECT id FROM carrier_settlement WHERE id = ${link.entityId}::uuid FOR SHARE`;
      const st = await tx.carrierSettlement.findFirst({
        where: { id: link.entityId },
        select: { carrierId: true, status: true },
      });
      // 'settlement.respond' = REVIEW_LINK_ACTIONS.respond (ไม่ import settlement service — กันวงจร import)
      const viewOnly = !link.actions.includes('settlement.respond');
      const ok = viewOnly
        ? st?.status === 'APPROVED' || st?.status === 'PAID'
        : st?.status === 'SENT_TO_CARRIER' || st?.status === 'DISPUTED';
      if (!st || !ok)
        throw bad(
          'url',
          'settlement_not_sent',
          viewOnly
            ? 'the settlement of this view-only link is not approved or paid'
            : 'the settlement of this link is no longer awaiting the carrier review',
        );
      carrierId = st.carrierId;
      if (viewOnly) template = LINK_KINDS.settlement_review.viewTemplate;
    }
    const carrier = await tx.carrier.findFirst({
      where: { id: carrierId, deletedAt: null },
      select: { id: true, legalName: true, phone: true, lineContact: true },
    });
    if (!carrier) throw bad('url', 'link_invalid', 'the carrier of this link no longer exists');
    const to = this.recipient(channel, carrier);
    return this.enqueue({
      channelKey: input.channel,
      to,
      template,
      recipientType: 'carrier',
      recipientRefId: carrier.id,
      recipientName: carrier.legalName,
      ref,
      magicLinkId: link.id,
      entityType: link.entityType,
      entityId: link.entityId,
    });
  }

  /**
   * P2D-ST2-T05 ส่งลิงก์ติดตั้งแอปคนขับ (plan/14 P2D-ST2-T05 "ส่งลิงก์ติดตั้งแอป" — LINE/SMS ผ่าน messaging เดิม)
   * - ผู้รับ = เบอร์มือถือที่บันทึกของคนขับ (SMS) · LINE: คนขับยังไม่มี LINE userId ในระบบ → 422 `recipient_missing` (ปุ่ม LINE ไม่แสดง)
   * - URL = ค่า env `DRIVER_APP_INSTALL_URL` ของระบบ (Play Store / หน้าแจก APK — X-14) อ่านตอน worker ส่ง ไม่เก็บใน outbox ·
   *   ไม่ตั้ง → 409 `channel_unavailable` (`install_url_missing`)
   * - คนขับที่ปิดใช้งาน/ลบแล้ว = 404 · เพดานส่งชุดเดียวกับลิงก์อื่น · audit `message.queued`
   */
  async sendDriverAppInstall(
    driverId: string,
    channelKey: ChannelKey,
  ): Promise<MessageDeliveryDto> {
    const tx = this.db.tx;
    const driver = await tx.driver.findFirst({
      where: { id: driverId, deletedAt: null },
      select: { id: true, name: true, phone: true, status: true },
    });
    if (!driver) throw new ProblemException('not_found');
    if (driver.status === 'INACTIVE')
      throw new ProblemException('invalid_state_transition', 'driver is inactive');
    const channel = CHANNEL[channelKey];
    if (!driverAppInstallUrl())
      throw new ProblemException(
        'channel_unavailable',
        'the driver app install link is not configured (DRIVER_APP_INSTALL_URL)',
        [{ field: 'channel', code: 'install_url_missing', message: 'install link not configured' }],
      );
    const to = this.recipient(channel, { phone: driver.phone, lineContact: null });
    return this.enqueue({
      channelKey,
      to,
      template: 'driver_app_install',
      recipientType: 'driver',
      recipientRefId: driver.id,
      recipientName: driver.name,
      ref: null,
      magicLinkId: null,
      entityType: 'driver',
      entityId: driver.id,
    });
  }

  /** ตรวจช่องทาง + เพดาน แล้วเขียนแถว outbox (worker ส่งจริง) + audit */
  private async enqueue(m: {
    channelKey: ChannelKey;
    to: string;
    template: MessageTemplate;
    recipientType: 'carrier' | 'driver';
    recipientRefId: string;
    recipientName: string;
    ref: string | null;
    magicLinkId: string | null;
    entityType: string;
    entityId: string;
  }): Promise<MessageDeliveryDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    const channel = CHANNEL[m.channelKey];
    const input = { channel: m.channelKey };
    const to = m.to;
    const ref = m.ref;

    const s = await this.setting();
    const reason = this.unavailable(channel, s);
    if (reason)
      throw new ProblemException(
        'channel_unavailable',
        `${input.channel} is not available (${reason}) — copy the link and send it yourself`,
        [{ field: 'channel', code: reason, message: `${input.channel} is not available` }],
      );

    // rate limit — นับใต้ lock ของ tenant (คำขอพร้อมกันไม่หลุดเพดาน)
    const hash = this.blind.of(`${channel}:${to}`);
    await lockKey(tx, 'messaging.rate');
    const since = new Date(Date.now() - 3600_000);
    const [tenantCount, recipientCount] = await Promise.all([
      tx.messageDelivery.count({ where: { createdAt: { gt: since } } }),
      tx.messageDelivery.count({ where: { recipientHash: hash, createdAt: { gt: since } } }),
    ]);
    if (tenantCount >= TENANT_PER_HOUR)
      throw new ProblemException('rate_limited', `at most ${TENANT_PER_HOUR} messages per hour`, [
        { field: 'channel', code: 'tenant_hourly_limit', message: 'too many messages this hour' },
      ]);
    if (recipientCount >= RECIPIENT_PER_HOUR)
      throw new ProblemException(
        'rate_limited',
        `at most ${RECIPIENT_PER_HOUR} messages per recipient per hour`,
        [
          {
            field: 'channel',
            code: 'recipient_hourly_limit',
            message: 'too many messages to recipient',
          },
        ],
      );

    // เพดานต่อผู้รับข้ามทุกบริษัท (hash ใช้ key เดียวกันทั้งระบบ) — ตัวนับรายชั่วโมง เพิ่มแบบ atomic
    const [counter] = await tx.$queryRaw<{ count: number }[]>`
      SELECT tms_message_recipient_hit(${hash}) AS count`;
    if ((counter?.count ?? 0) > RECIPIENT_PLATFORM_PER_HOUR)
      throw new ProblemException('rate_limited', 'too many messages to this recipient', [
        {
          field: 'channel',
          code: 'recipient_platform_limit',
          message: 'too many messages to recipient',
        },
      ]);

    const tenant = await tx.tenant.findFirst({ select: { name: true, yearStyle: true } });
    // ตัวแปร template (ชื่อผ่าน sanitiser ตั้งแต่ตอนเก็บ) — ไม่มี URL/token
    const vars = {
      sender: messageName(tenant?.name ?? '') || 'TMS',
      recipientName: messageName(m.recipientName) || null,
      ...(ref ? { ref } : {}),
      yearStyle: tenant?.yearStyle === 'CE' ? 'CE' : 'BE',
    };
    const id = randomUUID();
    // createMany = ไม่มี RETURNING (role แอปอ่าน vars/recipient_enc ไม่ได้)
    await tx.messageDelivery.createMany({
      data: [
        {
          id,
          tenantId: ctx.tenantId!,
          channel,
          template: m.template,
          locale: 'th',
          recipientEnc: this.cipher.encrypt(to),
          recipientMasked: maskRecipient(channel, to),
          recipientHash: hash,
          recipientType: m.recipientType,
          recipientRefId: m.recipientRefId,
          vars,
          magicLinkId: m.magicLinkId,
          entityType: m.entityType,
          entityId: m.entityId,
          provider: this.providers.get(channel)!.name,
          createdBy: ctx.actorId ?? null,
        },
      ],
    });
    await this.audit.record({
      action: 'message.queued',
      entityType: m.entityType,
      entityId: m.entityId,
      after: {
        messageId: encodeId('messageDelivery', id),
        channel: input.channel,
        template: m.template,
        recipient: maskRecipient(channel, to),
        ...(m.magicLinkId ? { linkId: encodeId('magicLink', m.magicLinkId) } : {}),
      },
    });
    return toDto(
      await tx.messageDelivery.findUniqueOrThrow({ where: { id }, select: SAFE_SELECT }),
    );
  }

  /** URL ต้องเป็น `{PUBLIC_WEB_BASE_URL}/link/{path}/{token}` ของลิงก์ที่ยังใช้ได้ในบริษัทนี้ */
  private async resolveLink(url: string) {
    const invalid = () =>
      bad('url', 'link_invalid', 'url is not an active link issued by this organisation');
    const base = webBaseUrl();
    if (!url.startsWith(`${base}/link/`)) throw invalid();
    const m = /^\/link\/([a-z-]+)\/(ml1\.[A-Za-z0-9._-]+)$/.exec(url.slice(base.length));
    const kind = (Object.keys(LINK_KINDS) as (keyof typeof LINK_KINDS)[]).find(
      (k) => LINK_KINDS[k].path === m?.[1],
    );
    const t = m && kind ? decodeLinkToken(m[2]!) : null;
    if (!t || !kind) throw invalid();
    // RLS: ลิงก์ของบริษัทอื่นมองไม่เห็น = ไม่ถูกต้อง
    const link = await this.db.tx.magicLink.findFirst({ where: { id: t.id } });
    if (
      !link ||
      link.purpose !== kind ||
      link.revokedAt ||
      link.expiresAt.getTime() <= Date.now() ||
      Math.floor(link.expiresAt.getTime() / 1000) !== t.exp
    )
      throw invalid();
    if (!isLinkKind(link.purpose) || link.entityType !== LINK_KINDS[kind].entityType)
      throw invalid();
    if (!LINK_KINDS[kind].enabled)
      throw bad('url', 'link_kind_not_supported', 'this link type cannot be sent yet');
    return { kind, link };
  }

  private recipient(
    channel: MessageChannel,
    carrier: { phone: string | null; lineContact: string | null },
  ): string {
    if (channel === 'LINE') {
      const v = (carrier.lineContact ?? '').trim();
      // LINE ID ที่ตั้งเอง (@xxx) ใช้ push ไม่ได้ — ต้องเป็น userId จาก webhook (ยังไม่มี — OPEN #49)
      if (!LINE_USER_ID_RE.test(v))
        throw bad('channel', 'recipient_missing', 'carrier has no LINE userId (U + 32 hex)');
      return v;
    }
    const n = phoneNorm((carrier.phone ?? '').trim());
    if (!isThaiPhone(n) || !/^0[689]/.test(n))
      throw bad('channel', 'recipient_missing', 'carrier has no Thai mobile number');
    return n;
  }

  // ---------- บันทึกการส่ง ----------

  /** template ที่ผู้เรียกดูได้ (ตามสิทธิ์ดูของชนิดลิงก์) */
  private readable(): string[] {
    const scopes = requestContext.require().scopes ?? [];
    const kinds: string[] = (Object.keys(LINK_KINDS) as (keyof typeof LINK_KINDS)[])
      .filter((k) => scopeAllows(scopes, LINK_KINDS[k].readScope))
      .flatMap((k) => kindTemplates(k));
    // P2D-ST2-T05 ลิงก์ติดตั้งแอปคนขับ = ข้อมูลหลักคนขับ (ส่ง master:write / ดู master:read)
    if (scopeAllows(scopes, 'master:read')) kinds.push('driver_app_install');
    return kinds;
  }

  async list(q: MessageDeliveryListQuery) {
    const limit = q.limit ?? 20;
    const cursor = q.cursor ? decodeCursor(q.cursor) : undefined;
    const carrierId = q.carrierId ? tryDecodeId('carrier', q.carrierId) : undefined;
    const linkId = q.linkId ? tryDecodeId('magicLink', q.linkId) : undefined;
    // id ผิดรูป = ไม่มีผลลัพธ์ (ไม่บอกใบ้)
    if (carrierId === null || linkId === null)
      return { data: [], nextCursor: null, hasMore: false };
    const rows = await this.db.tx.messageDelivery.findMany({
      where: {
        template: { in: this.readable() },
        ...(carrierId ? { recipientType: 'carrier', recipientRefId: carrierId } : {}),
        ...(linkId ? { magicLinkId: linkId } : {}),
        ...(q.channel ? { channel: CHANNEL[q.channel] } : {}),
        ...(q.status ? { status: q.status.toUpperCase() } : {}),
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.at } },
                { createdAt: cursor.at, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      select: SAFE_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      data: page.map(toDto),
      nextCursor:
        hasMore && last
          ? Buffer.from(JSON.stringify({ a: last.createdAt.toISOString(), i: last.id })).toString(
              'base64url',
            )
          : null,
      hasMore,
    };
  }

  async get(id: string): Promise<MessageDeliveryDto> {
    const row = await this.db.tx.messageDelivery.findFirst({
      where: { id, template: { in: this.readable() } },
      select: SAFE_SELECT,
    });
    if (!row) throw new ProblemException('not_found');
    return toDto(row);
  }

  // ---------- ตั้งค่า ----------

  async getSettings(): Promise<MessagingSettingsDto> {
    return this.settingsDto(await this.setting());
  }

  private settingsDto(s: Awaited<ReturnType<MessagingService['setting']>>): MessagingSettingsDto {
    return {
      lineEnabled: s?.lineEnabled ?? false,
      lineConfigured: !!s?.lineTokenEnc,
      lineTokenHint: s?.lineTokenLast4 ? `•••• ${s.lineTokenLast4}` : null,
      smsEnabled: s?.smsEnabled ?? false,
      lineProvider: this.providers.get('LINE')?.name ?? null,
      smsProvider: this.providers.get('SMS')?.name ?? null,
      version: s?.version ?? 0,
      updatedAt: s?.updatedAt.toISOString() ?? null,
    };
  }

  async updateSettings(dto: UpdateMessagingSettingsDto): Promise<MessagingSettingsDto> {
    const tx = this.db.tx;
    const ctx = requestContext.require();
    await lockKey(tx, 'messaging.setting');
    const before = await this.setting();
    const next = {
      lineTokenEnc: before?.lineTokenEnc ?? null,
      lineTokenLast4: before?.lineTokenLast4 ?? null,
      lineEnabled: before?.lineEnabled ?? false,
      smsEnabled: before?.smsEnabled ?? false,
    };
    const tokenChanged = dto.lineChannelAccessToken !== undefined;
    if (dto.lineChannelAccessToken === null) {
      next.lineTokenEnc = null;
      next.lineTokenLast4 = null;
      next.lineEnabled = false;
    } else if (dto.lineChannelAccessToken !== undefined) {
      next.lineTokenEnc = this.cipher.encrypt(dto.lineChannelAccessToken);
      next.lineTokenLast4 = dto.lineChannelAccessToken.slice(-4);
      // ตั้ง token ครั้งแรกโดยไม่ระบุ = เปิดใช้
      if (!before?.lineTokenEnc && dto.lineEnabled === undefined) next.lineEnabled = true;
    }
    if (dto.lineEnabled !== undefined) next.lineEnabled = dto.lineEnabled;
    if (dto.smsEnabled !== undefined) next.smsEnabled = dto.smsEnabled;
    if (
      next.lineEnabled &&
      !next.lineTokenEnc &&
      this.providers.get('LINE')?.needsTenantCredentials === true
    )
      throw bad(
        'lineEnabled',
        'line_token_required',
        'set lineChannelAccessToken before enabling LINE',
      );
    const changed =
      tokenChanged ||
      next.lineEnabled !== (before?.lineEnabled ?? false) ||
      next.smsEnabled !== (before?.smsEnabled ?? false);
    if (!changed) return this.settingsDto(before);
    const row = before
      ? await tx.messagingSetting.update({
          where: { tenantId: before.tenantId },
          data: { ...next, version: { increment: 1 }, updatedBy: ctx.actorId ?? null },
        })
      : await tx.messagingSetting.create({
          data: { tenantId: ctx.tenantId!, ...next, updatedBy: ctx.actorId ?? null },
        });
    // ไม่ลงค่า token (แม้ 4 ตัวท้าย) ใน audit — บอกแค่ว่าเปลี่ยน
    await this.audit.record({
      action: 'messaging_setting.updated',
      entityType: 'messaging_setting',
      entityId: ctx.tenantId!,
      before: {
        lineEnabled: before?.lineEnabled ?? false,
        lineConfigured: !!before?.lineTokenEnc,
        smsEnabled: before?.smsEnabled ?? false,
      },
      after: {
        lineEnabled: row.lineEnabled,
        lineConfigured: !!row.lineTokenEnc,
        lineCredentialChanged: tokenChanged,
        smsEnabled: row.smsEnabled,
      },
    });
    return this.settingsDto(row);
  }
}

function toDto(r: SafeRow): MessageDeliveryDto {
  const kind = r.entityType ? ENTITY_KIND[r.entityType] : undefined;
  const done = r.status === 'SENT' || r.status === 'FAILED';
  return {
    id: encodeId('messageDelivery', r.id),
    channel: KEY[r.channel] ?? 'line',
    template: r.template,
    status: r.status.toLowerCase(),
    recipient: r.recipientMasked,
    carrierId:
      r.recipientType === 'carrier' && r.recipientRefId
        ? encodeId('carrier', r.recipientRefId)
        : null,
    linkId: r.magicLinkId ? encodeId('magicLink', r.magicLinkId) : null,
    entityType: r.entityType,
    entityId: r.entityId && kind ? encodeId(kind, r.entityId) : null,
    attempts: r.attempts,
    provider: r.provider,
    providerMessageId: r.providerMessageId,
    errorCode: r.errorCode,
    createdAt: r.createdAt.toISOString(),
    sentAt: r.sentAt?.toISOString() ?? null,
    failedAt: r.failedAt?.toISOString() ?? null,
    nextAttemptAt: done ? null : r.runAt.toISOString(),
  };
}

function decodeCursor(c: string): { at: Date; id: string } {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) as { a: string; i: string };
    const at = new Date(v.a);
    if (
      Number.isNaN(at.getTime()) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v.i))
    )
      throw new Error();
    return { at, id: v.i };
  } catch {
    throw new ProblemException('validation_failed', undefined, [
      { field: 'cursor', code: 'invalid_cursor', message: 'cursor is invalid' },
    ]);
  }
}
