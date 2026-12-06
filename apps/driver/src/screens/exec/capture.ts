import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useState } from 'react';
import { useT, type MessageKey } from '../../i18n';
import type { DocKind, Shot } from '../../media/pipeline';
import type { RootStackParamList } from '../../navigation/types';
import type { PermStatus } from '../../session/permissions';
import { useApp } from '../../session/context';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/**
 * คำขอถ่ายรูปที่รอผล (จอที่เรียก → จอกล้อง → ผลกลับ) — เก็บ callback นอก navigation params (params ต้อง serialize ได้)
 * จอกล้องปิดโดยไม่ได้รูป = null
 */
let seq = 0;
const pending = new Map<string, (s: Shot | null) => void>();

export function resolveCapture(req: string, shot: Shot | null): void {
  const f = pending.get(req);
  pending.delete(req);
  f?.(shot);
}

/**
 * กล้องของจองานหน้างาน (P2D-ST4-T01): สิทธิ์กล้อง (S3 — ตรวจทุกครั้งที่กลับมาที่จอ เช่น กลับจากหน้าตั้งค่า) + เปิดจอกล้องแล้วรอรูป
 * ไม่ให้สิทธิ์: ยังถามได้ = ขอใหม่ · ปฏิเสธถาวร = toast "ไม่ได้ให้สิทธิ์กล้อง / เปิดได้ที่ ของฉัน > สิทธิ์ของแอป" (ต้นแบบ) — ไม่มีทางเลี่ยงด้วยคลังภาพ (DRV-166)
 */
export function useCamera(say: (m: string, sub?: string) => void) {
  const { t } = useT();
  const { app } = useApp();
  const nav = useNavigation<Nav>();
  const [perm, setPerm] = useState<PermStatus | null>(null);
  useFocusEffect(
    useCallback(() => {
      let live = true;
      void app.permissions.check('cam').then((s) => {
        if (live) setPerm(s);
      });
      return () => {
        live = false;
      };
    }, [app]),
  );

  async function ensure(): Promise<boolean> {
    let s = await app.permissions.check('cam');
    if (s === 'undetermined' || s === 'denied') s = await app.permissions.request('cam');
    setPerm(s);
    if (s === 'granted') return true;
    say(t('cam.denied'), t('cam.deniedSub'));
    return false;
  }

  /** ถ่ายรูป 1 ใบ → Shot (อยู่ในที่เก็บของแอปแล้ว ยังไม่เข้าคิว) · ยกเลิก/ไม่มีสิทธิ์ = null */
  async function capture(kind: DocKind, title: MessageKey = 'cam.title'): Promise<Shot | null> {
    if (!app.media) {
      say(t('cam.unavailable'));
      return null;
    }
    if (!(await ensure())) return null;
    const req = `cap-${++seq}`;
    const shot = await new Promise<Shot | null>((resolve) => {
      pending.set(req, resolve);
      nav.navigate('Camera', { req, kind, title });
    });
    if (shot?.lowStorage) say(t('cam.lowStorage'));
    return shot;
  }

  /** ปุ่ม "เปิดการตั้งค่า" ของ S3 — ยังถามได้ = ขอสิทธิ์ · ไม่งั้นเปิดหน้าตั้งค่าของแอป */
  async function fix(): Promise<void> {
    const s = await app.permissions.check('cam');
    if (s === 'undetermined' || s === 'denied') {
      const r = await app.permissions.request('cam');
      setPerm(r);
      if (r === 'granted') say(t('cam.granted'));
      return;
    }
    await app.permissions.openSettings();
  }

  return { denied: perm === 'denied' || perm === 'blocked', capture, fix, ensure };
}
