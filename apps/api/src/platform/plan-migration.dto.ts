import { ApiProperty } from '@nestjs/swagger';
import type { PlanMigration, PrismaClient } from '@prisma/client';
import { encodeId } from '../common/ids';

export class PlanMigrationDto {
  @ApiProperty({ example: 'pmg_…' }) id!: string;
  @ApiProperty({ example: 'std' }) planCode!: string;
  @ApiProperty({ example: 'plv_…' }) fromVersionId!: string;
  @ApiProperty({ example: 1 }) fromVersion!: number;
  @ApiProperty({ example: 'plv_…' }) toVersionId!: string;
  @ApiProperty({ example: 2 }) toVersion!: number;
  @ApiProperty({
    format: 'date-time',
    description: 'วันมีผล — ลูกค้ารายปีที่ยังไม่สิ้นรอบสัญญาย้ายตอนสิ้นรอบ (nextPlanVersionId)',
  })
  effectiveFrom!: string;
  @ApiProperty({ format: 'date-time', description: 'วันที่ส่งอีเมลแจ้งลูกค้า' })
  notifiedAt!: string;
  @ApiProperty({ description: 'ราคาเพิ่มสำหรับลูกค้าอย่างน้อย 1 กรณี' }) priceIncrease!: boolean;
  @ApiProperty({ description: 'สิทธิ์บางฟีเจอร์ลดลง (โหมด/limit)' }) entitlementReduction!: boolean;
  @ApiProperty({ example: 30, description: 'planMigration.noticeDays ณ ตอนตั้ง' })
  noticeDays!: number;
  @ApiProperty({ nullable: true, type: String }) message!: string | null;
  @ApiProperty() reason!: string;
  @ApiProperty({ description: 'จำนวนบริษัทที่ได้รับแจ้ง' }) tenants!: number;
  @ApiProperty({ enum: ['scheduled', 'executed', 'cancelled'] }) status!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'ย้ายทันทีกี่ราย (หลังมีผล)' })
  movedCount!: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'ลูกค้ารายปีที่ย้ายตอนสิ้นรอบสัญญา (หลังมีผล)',
  })
  deferredCount!: number | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) executedAt!: string | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) cancelReason!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

type Reader = Pick<PrismaClient, 'planVersion'>;

export async function toMigrationDtos(
  db: Reader,
  rows: PlanMigration[],
): Promise<PlanMigrationDto[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.fromPlanVersionId, r.toPlanVersionId]))];
  const versions = await db.planVersion.findMany({
    where: { id: { in: ids } },
    select: { id: true, version: true },
  });
  const ver = new Map(versions.map((v) => [v.id, v.version]));
  return rows.map((r) => ({
    id: encodeId('planMigration', r.id),
    planCode: r.planCode,
    fromVersionId: encodeId('planVersion', r.fromPlanVersionId),
    fromVersion: ver.get(r.fromPlanVersionId) ?? 0,
    toVersionId: encodeId('planVersion', r.toPlanVersionId),
    toVersion: ver.get(r.toPlanVersionId) ?? 0,
    effectiveFrom: r.effectiveFrom.toISOString(),
    notifiedAt: r.notifiedAt.toISOString(),
    priceIncrease: r.priceIncrease,
    entitlementReduction: r.entitlementReduction,
    noticeDays: r.noticeDays,
    message: r.message,
    reason: r.reason,
    tenants: r.tenantIds.length,
    status: r.status,
    movedCount: r.movedCount,
    deferredCount: r.deferredCount,
    executedAt: r.executedAt?.toISOString() ?? null,
    cancelledAt: r.cancelledAt?.toISOString() ?? null,
    cancelReason: r.cancelReason,
    createdAt: r.createdAt.toISOString(),
  }));
}

export class MigrationSourceDto {
  @ApiProperty({ example: 'plv_…' }) versionId!: string;
  @ApiProperty({ example: 1 }) version!: number;
  @ApiProperty({
    description: 'บริษัทที่จะย้าย (อยู่บนเวอร์ชันนี้ หรือรอย้ายมาเวอร์ชันนี้ตอนสิ้นรอบ)',
  })
  tenants!: number;
  @ApiProperty() priceIncrease!: boolean;
  @ApiProperty({ type: [String], description: 'featureKey ที่สิทธิ์ลดลง' })
  entitlementsReduced!: string[];
  @ApiProperty({ description: 'ต้องแจ้งล่วงหน้า ≥ noticeDays (ขึ้นราคาหรือลดสิทธิ์)' })
  noticeRequired!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'การย้ายที่รอมีผลอยู่แล้ว (ต้องยกเลิกก่อน)',
  })
  pendingMigrationId!: string | null;
}

export class MigrationCheckDto {
  @ApiProperty({ example: 30 }) noticeDays!: number;
  @ApiProperty({ format: 'date-time', description: 'วันมีผลเร็วสุดเมื่อต้องแจ้งล่วงหน้า' })
  earliestEffectiveFrom!: string;
  @ApiProperty({ description: 'มีเวอร์ชันต้นทางใดต้องแจ้งล่วงหน้า' }) noticeRequired!: boolean;
  @ApiProperty({ description: 'มีการย้ายที่รอมีผลของต้นทางใดอยู่ (ตั้งใหม่ไม่ได้)' })
  blocked!: boolean;
  @ApiProperty({ type: [MigrationSourceDto], description: 'เฉพาะเวอร์ชันต้นทางที่มีลูกค้า' })
  sources!: MigrationSourceDto[];
}
