import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { DriverApp, RequireScope, TenantResource } from '../../common/decorators';
import { decodeIdOr404 } from '../../common/ids';
import {
  DriverNotificationListDto,
  DriverNotificationQueryDto,
  DriverNotificationReadDto,
  DriverNotificationReadResultDto,
  DriverPushTokenDto,
  DriverPushTokenResultDto,
  SendDriverMessageDto,
  TripDriverMessageListDto,
} from './driver-notifications.dto';
import { DriverNotificationsService } from './driver-notifications.service';

/** P2D-ST6-T02 M18 ข้อความจากฝ่ายจัดรถ + P2D-ST2-T06 push token — token แอปคนขับเท่านั้น */
@ApiTags('driver')
@ApiBearerAuth()
@Controller('driver')
export class DriverNotificationsController {
  constructor(private readonly notes: DriverNotificationsService) {}

  @Get('notifications')
  @DriverApp()
  @ApiOperation({
    summary: 'ข้อความ/แจ้งเตือนถึงคนขับ (M18) — ใหม่สุดก่อน',
    description:
      'ชนิด: งานใหม่ / งานถูกแก้ไข (เวลา จุด ลำดับ — สร้างอัตโนมัติเมื่อผู้จัดรถแก้แผน DRV-230) / งานยกเลิก / ข้อความจากฝ่ายจัดรถ / ' +
      'ผลตรวจเคลียร์เงินเบิก / ใบขับขี่ใกล้หมด (≤ 30 วัน) · แอป render หัวข้อจาก `kind` + `vars` เอง · ' +
      'รายการที่ดึงครั้งแรกถูกนับว่า "ถึงเครื่องแล้ว" (DRV-231) · `unread` = จำนวนที่ยังไม่อ่านทั้งหมด',
  })
  @ApiOkResponse({ type: DriverNotificationListDto })
  list(@Query() q: DriverNotificationQueryDto): Promise<DriverNotificationListDto> {
    return this.notes.listMine(q.limit ?? 50);
  }

  @Post('notifications/read')
  @HttpCode(200)
  @DriverApp()
  @ApiOperation({
    summary: 'บันทึกว่าอ่านแล้ว (ระบุ id หรือไม่ระบุ = อ่านทั้งหมด)',
    description: 'ส่งซ้ำได้ปลอดภัย · id ที่ไม่ใช่ของตน/ไม่มี = ข้าม (ไม่ error)',
  })
  @ApiOkResponse({ type: DriverNotificationReadResultDto })
  read(@Body() body: DriverNotificationReadDto): Promise<DriverNotificationReadResultDto> {
    return this.notes.markRead(body.ids);
  }

  @Put('me/devices/current/push-token')
  @DriverApp()
  @ApiOperation({
    summary: 'ลงทะเบียน push token (FCM) ของเครื่องนี้ — null = เลิกรับ',
    description:
      'plan/14 P2D-ST2-T06 · token เก็บที่เครื่อง (`driver_device`) · token ตาย (FCM `UNREGISTERED`) ถูกล้างอัตโนมัติ · ' +
      'server ไม่ได้ตั้ง FCM = `pushEnabled: false` (แอปดึงข้อมูลเองตามรอบ — docs/04 E2.2)',
  })
  @ApiOkResponse({ type: DriverPushTokenResultDto })
  pushToken(@Body() body: DriverPushTokenDto): Promise<DriverPushTokenResultDto> {
    return this.notes.setPushToken(body.token);
  }
}

/** P2D-ST6-T02 ผู้จัดรถ ↔ คนขับของเที่ยว (DRV-231) */
@ApiTags('trips')
@ApiBearerAuth()
@Controller('trips')
export class TripDriverMessagesController {
  constructor(private readonly notes: DriverNotificationsService) {}

  @Get(':id/driver-messages')
  @TenantResource('trip')
  @RequireScope('trips:read')
  @ApiOperation({
    summary:
      'ข้อความถึงคนขับของเที่ยว (อัตโนมัติ + ที่ผู้จัดรถพิมพ์) พร้อมสถานะ ส่งแล้ว/ถึงเครื่อง/อ่านแล้ว',
  })
  @ApiOkResponse({ type: TripDriverMessageListDto })
  async list(@Param('id') id: string): Promise<TripDriverMessageListDto> {
    return { data: await this.notes.listTripMessages(decodeIdOr404('trip', id)) };
  }

  @Post(':id/driver-messages')
  @TenantResource('trip')
  @RequireScope('trips:dispatch')
  @ApiOperation({
    summary: 'ส่งข้อความถึงคนขับของเที่ยว (คนขับหลัก + สำรอง) — push + กล่องข้อความในแอป',
    description:
      '≤ 500 ตัวอักษร · เที่ยวที่ยังไม่มีคนขับ = 422 `tripId` no_driver · เที่ยวที่จบ/ยกเลิกแล้ว = 409 `invalid_state_transition`',
  })
  @ApiCreatedResponse({ type: TripDriverMessageListDto })
  async send(
    @Param('id') id: string,
    @Body() body: SendDriverMessageDto,
  ): Promise<TripDriverMessageListDto> {
    return { data: await this.notes.sendTripMessage(decodeIdOr404('trip', id), body.text) };
  }
}
