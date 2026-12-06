import { StyleSheet, Text, View } from 'react-native';
import { SheetOption, SheetOptions } from '../../components/BottomSheet';
import { CheckRow } from '../../components/CheckRow';
import { SectionLabel } from '../../components/ListRow';
import { Segmented } from '../../components/Segmented';
import { TextField } from '../../components/TextField';
import type { T } from '../../i18n';
import { useT } from '../../i18n';
import { color, space, text } from '../../theme';
import { NOTE_MAX } from '../jobs/ReasonSheet';
import type { PodNeed, PodRules } from './model';
import { Block, TextArea } from './parts';

/** ข้อความปุ่มเทาของสิ่งที่ขาดในหลักฐาน (M4 / M13) */
export function needText(t: T, n: PodNeed): string {
  switch (n.k) {
    case 'photo':
      return t('pod.needPhoto', { n: n.n });
    case 'sig':
      return t('pod.needSig');
    case 'paper':
      return t('pod.needPaper');
    case 'name':
      return t('pod.needName');
    case 'check':
      return t('pod.needCheck', { label: n.label });
    case 'choice':
      return t('pod.needChoice', { label: n.label });
    case 'note':
      return t('pod.needNote');
    case 'scan':
      return t('pod.needScan');
    case 'pin':
      return t('pod.needPin');
    case 'rating':
      return t('pod.needRating');
  }
}

export interface ChecklistValue {
  checks: Record<string, boolean>;
  choices: Record<string, string>;
  note: string;
  pin: string;
  rating: number | null;
}

/** มีข้อของลูกค้าที่ต้องแสดง (BOOLEAN / SINGLE_CHOICE / NOTE / PIN / RATING) */
export function hasChecklist(r: PodRules, withNote = true): boolean {
  return (
    r.checks.length > 0 ||
    r.choices.length > 0 ||
    (withNote && r.note !== 'DISABLED') ||
    r.pin.level !== 'DISABLED' ||
    r.rating.level !== 'DISABLED'
  );
}

/**
 * ข้อของ checklist ลูกค้าที่ต้นแบบไม่มี (spec/12 §3): BOOLEAN = แถวติ๊ก · SINGLE_CHOICE = หัวข้อ + radio · NOTE = textarea ·
 * PIN = ช่องตัวเลข (ซ่อน) · RATING = segmented 1–N — ใช้ทั้ง M4 (ชุดสำเร็จ) และ M13 (ชุดไม่สำเร็จ — หมายเหตุใช้ช่อง "หมายเหตุ" ของจอ)
 */
export function ChecklistFields({
  rules,
  value,
  onChange,
  idPrefix,
  withNote = true,
}: {
  rules: PodRules;
  value: ChecklistValue;
  onChange: (v: ChecklistValue) => void;
  idPrefix: string;
  withNote?: boolean;
}) {
  const { t } = useT();
  const set = (p: Partial<ChecklistValue>) => onChange({ ...value, ...p });
  const showNote = withNote && rules.note !== 'DISABLED';
  return (
    <>
      {rules.checks.length ? (
        <View style={s.group}>
          {rules.checks.map((c) => (
            <CheckRow
              key={c.key}
              label={c.label}
              checked={!!value.checks[c.key]}
              onToggle={() => set({ checks: { ...value.checks, [c.key]: !value.checks[c.key] } })}
              testID={`${idPrefix}-check-${c.key}`}
            />
          ))}
        </View>
      ) : null}
      {rules.choices.map((c) => (
        <View key={c.key}>
          <SectionLabel>{c.label}</SectionLabel>
          <SheetOptions>
            {c.options.map((o) => (
              <SheetOption
                key={o}
                label={o}
                selected={value.choices[c.key] === o}
                onPress={() => set({ choices: { ...value.choices, [c.key]: o } })}
                testID={`${idPrefix}-choice-${c.key}-${o}`}
              />
            ))}
          </SheetOptions>
        </View>
      ))}
      {showNote || rules.pin.level !== 'DISABLED' || rules.rating.level !== 'DISABLED' ? (
        <Block>
          {showNote ? (
            <View style={s.field}>
              <Text style={s.label}>{t('pod.note')}</Text>
              <TextArea
                value={value.note}
                onChangeText={(note) => set({ note })}
                maxLength={NOTE_MAX}
                testID={`${idPrefix}-note`}
              />
            </View>
          ) : null}
          {rules.pin.level !== 'DISABLED' ? (
            <TextField
              label={t('pod.pin', { n: rules.pin.length })}
              value={value.pin}
              onChangeText={(p) => set({ pin: p.replace(/\D/g, '').slice(0, rules.pin.length) })}
              keyboardType="number-pad"
              secureTextEntry
              testID={`${idPrefix}-pin`}
            />
          ) : null}
          {rules.rating.level !== 'DISABLED' ? (
            <View style={s.field}>
              <Text style={s.label}>{t('pod.rating')}</Text>
              <Segmented
                full
                options={Array.from(
                  { length: rules.rating.max },
                  (_, i) => [String(i + 1), String(i + 1)] as const,
                )}
                value={value.rating ? String(value.rating) : ''}
                onChange={(k) => set({ rating: Number(k) })}
                testID={`${idPrefix}-rating`}
              />
            </View>
          ) : null}
        </Block>
      ) : null}
    </>
  );
}

const s = StyleSheet.create({
  group: { borderTopWidth: 1, borderTopColor: color.lineSoft },
  field: { gap: space[6] },
  label: { ...text.label, color: color.text2 },
});
