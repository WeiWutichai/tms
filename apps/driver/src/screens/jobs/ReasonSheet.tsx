import { useEffect, useState } from 'react';
import {
  BottomSheet,
  SheetOption,
  SheetOptions,
  SheetTextArea,
} from '../../components/BottomSheet';
import { useT } from '../../i18n';

export interface Reason {
  id: string;
  label: string;
  requiresNote: boolean;
}

/** หมายเหตุสั้นสุดที่นับว่ากรอกแล้ว (ต้นแบบ geo: `r.length >= 3`) */
const MIN_NOTE = 3;
/** server รับหมายเหตุ ≤ 500 ตัวอักษร (DriverBatchEventDto.note / DriverChangeVehicleDto.note) */
export const NOTE_MAX = 500;

/**
 * แผ่นเลือกเหตุผล (ต้นแบบ sheet kind 'geo' / 'decl': radio + ช่องข้อความ 3 บรรทัด) — เหตุผลจาก reason master หมวด OVERRIDE
 * docs/04 E2 Geofence "บังคับเลือกเหตุผลจาก reason master" → ต้องเลือก 1 ข้อ (+ หมายเหตุเมื่อเหตุผลนั้น `requiresNote`)
 * บริษัทไม่มีเหตุผลหมวดนี้เลย → พิมพ์หมายเหตุ ≥ 3 ตัวอักษรแทน (ไม่ให้คนขับติด — เตือนไม่บล็อก) — **[OPEN — PO]** ขัด docs/04 "บังคับเลือกจาก reason master" (spec/12 §3 P2D-ST3-T03)
 */
export function ReasonSheet({
  visible,
  title,
  sub,
  reasons,
  okLabel,
  onConfirm,
  onClose,
  onBlocked,
  busy,
}: {
  visible: boolean;
  title: string;
  sub?: string;
  reasons: readonly Reason[];
  okLabel: string;
  onConfirm: (r: { reason: Reason | null; note: string }) => void;
  onClose: () => void;
  onBlocked: (why: string) => void;
  busy?: boolean;
}) {
  const { t } = useT();
  const [sel, setSel] = useState<string | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!visible) {
      setSel(null);
      setNote('');
    }
  }, [visible]);
  const reason = reasons.find((r) => r.id === sel) ?? null;
  const noteOk = note.trim().length >= MIN_NOTE;
  const needNote = reasons.length === 0 || !!reason?.requiresNote;
  const why =
    reasons.length > 0 && !reason
      ? t('common.pickReason')
      : needNote && !noteOk
        ? t('common.needNote')
        : null;
  return (
    <BottomSheet
      visible={visible}
      title={title}
      sub={sub}
      onClose={onClose}
      onBlocked={onBlocked}
      ok={{
        label: okLabel,
        ok: why === null && !busy,
        why: why ?? undefined,
        onPress: () => onConfirm({ reason, note: note.trim() }),
      }}
    >
      {reasons.length > 0 ? (
        <SheetOptions>
          {reasons.map((r) => (
            <SheetOption
              key={r.id}
              label={r.label}
              selected={sel === r.id}
              onPress={() => setSel(r.id)}
              testID={`reason-${r.id}`}
            />
          ))}
        </SheetOptions>
      ) : null}
      <SheetTextArea
        testID="reason-note"
        label={needNote ? t('common.note') : t('common.noteOptional')}
        value={note}
        maxLength={NOTE_MAX}
        onChangeText={setNote}
      />
    </BottomSheet>
  );
}
