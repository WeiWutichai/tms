import type { Schemas } from '@tms/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, idempotent, unwrap } from '../../api';
import { useCursorList } from '../master/useCursorList';

export type FuelTank = Schemas['FuelTankDto'];
export type TankMove = Schemas['FuelTankMovementDto'];
export type TankMoveType = TankMove['type'];

/** ถัง + รายการ + drawer ใช้ key เดียว — ทำรายการแล้วโหลดใหม่พร้อมกัน (รวมบันทึกน้ำมันที่สร้างจากการจ่าย) */
const KEY = 'fuel-tanks';

/**
 * แท็บของต้นแบบ v4 specTank(): ทั้งหมด · รับเข้าถัง · จ่ายออก · กระทบยอด · ส่วนต่างผิดปกติ
 * รับเข้าถัง = รับเข้า + ยอดยกมา (ตั้งค่าถัง)
 */
export const TABS = ['all', 'in', 'out', 'meas', 'flag'] as const;
export type Tab = (typeof TABS)[number];
export function tabQuery(tab: Tab): Record<string, string> {
  if (tab === 'in') return { type: 'OPENING,RECEIVE' };
  if (tab === 'out') return { type: 'DISPENSE' };
  if (tab === 'meas') return { type: 'DIP' };
  if (tab === 'flag') return { type: 'DIP', flagged: 'true' };
  return {};
}

/** ถังของบริษัท — หน้าเลือกถังได้เมื่อมีหลายถัง (ค่าเริ่ม = ถังแรก) [DECISION spec/12 §3 แถว P2-FLEET-T03 / หลายถัง] */
export function useTanks(enabled = true) {
  return useQuery({
    queryKey: [KEY, 'tanks'],
    enabled,
    queryFn: () => unwrap(api.GET('/v1/fuel-tanks')),
  });
}

export function useTankMoves(tankId: string | null, filters: Record<string, string>) {
  return useCursorList<TankMove>(
    KEY,
    { tank: tankId ?? '', ...filters },
    ({ tank, ...query }) =>
      unwrap(
        api.GET('/v1/fuel-tanks/{id}/movements', {
          params: { path: { id: String(tank) }, query: query as never },
        }),
      ),
    { sort: '-occurredAt', enabled: !!tankId, persist: 'tms.tank.page' },
  );
}

export function useTankMove(id: string | null) {
  return useQuery({
    queryKey: [KEY, 'one', id],
    enabled: !!id,
    queryFn: () =>
      unwrap(api.GET('/v1/fuel-tank-movements/{id}', { params: { path: { id: id! } } })),
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: [KEY] });
    void qc.invalidateQueries({ queryKey: ['fuel-logs'] });
  };
}

export type ReceiptBody = Schemas['CreateTankReceiptDto'];
export type DispenseBody = Schemas['CreateTankDispenseDto'];
export type DipBody = Schemas['CreateTankDipDto'];
export type TankBody = Schemas['CreateFuelTankDto'];

/** รับเข้าถัง / จ่ายออก / วัดยอด (Idempotency-Key ต่อชุดข้อมูลของฟอร์ม) */
export function useTankRecord() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: (
      v: { tankId: string; idempotencyKey: string } & (
        | { kind: 'in'; body: ReceiptBody }
        | { kind: 'out'; body: DispenseBody }
        | { kind: 'meas'; body: DipBody }
      ),
    ) => {
      const params = { path: { id: v.tankId } };
      const headers = { 'Idempotency-Key': v.idempotencyKey };
      return idempotent(() =>
        v.kind === 'in'
          ? api.POST('/v1/fuel-tanks/{id}/receipts', { params, headers, body: v.body })
          : v.kind === 'out'
            ? api.POST('/v1/fuel-tanks/{id}/dispenses', { params, headers, body: v.body })
            : api.POST('/v1/fuel-tanks/{id}/dips', { params, headers, body: v.body }),
      );
    },
    onSettled: inv,
  });
}

export function useCreateTank() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: (v: { body: TankBody; idempotencyKey: string }) =>
      idempotent(() =>
        api.POST('/v1/fuel-tanks', {
          body: v.body,
          headers: { 'Idempotency-Key': v.idempotencyKey },
        }),
      ),
    onSettled: inv,
  });
}

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` }) as never;

export type TankPatch = Schemas['UpdateFuelTankDto'];

/** แก้การตั้งค่าถัง (ชื่อ ความจุ ชนิดน้ำมัน ค่าเผื่อ) — If-Match */
export function useUpdateTank() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: (v: { tank: FuelTank; body: TankPatch }) =>
      unwrap(
        api.PATCH('/v1/fuel-tanks/{id}', {
          params: { path: { id: v.tank.id }, header: ifMatch(v.tank.version) },
          body: v.body,
        }),
      ),
    onSettled: inv,
  });
}

/** ปรับยอดตามวัด / ยกเลิกรายการ — เหตุผล ≥ 10 + If-Match */
export function useTankAction() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: (v: { m: TankMove; action: 'reconcile' | 'void'; reason: string }) => {
      const opts = {
        params: { path: { id: v.m.id }, header: ifMatch(v.m.version) },
        body: { reason: v.reason },
      };
      return unwrap(
        v.action === 'reconcile'
          ? api.POST('/v1/fuel-tank-movements/{id}/reconcile', opts)
          : api.POST('/v1/fuel-tank-movements/{id}/void', opts),
      );
    },
    onSettled: inv,
  });
}

/** "12,080" — ต้นแบบ num() ลิตรเป็นจำนวนเต็ม · มีเศษลิตรแสดง 2 ตำแหน่ง (ไม่ปัดทิ้ง) */
export function litersNum(v: string | null | undefined): string {
  if (v === null || v === undefined) return '—';
  const neg = v.startsWith('-');
  const [i = '0', f = '00'] = v.replace('-', '').split('.');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${int}${/^0*$/.test(f) ? '' : `.${f}`}`;
}

/** "+40" / "-210" (ต้นแบบ diff > 0 ? '+' : '') */
export const signedLiters = (v: string | null) =>
  v === null ? '—' : `${!v.startsWith('-') && !/^0(\.0+)?$/.test(v) ? '+' : ''}${litersNum(v)}`;

/** ฿/ลิตร 2 ตำแหน่ง (ต้นแบบ ppl.toFixed(2)) — ต้นทุนเฉลี่ย 4 ตำแหน่ง ปัดครึ่งขึ้นเพื่อแสดง */
export function ppl2(v: string | null): string {
  if (v === null) return '—';
  const [i = '0', f = ''] = v.split('.');
  const n = BigInt(i) * 10000n + BigInt((f + '0000').slice(0, 4));
  const r = (n + 50n) / 100n;
  return `${r / 100n}.${String(r % 100n).padStart(2, '0')}`;
}
