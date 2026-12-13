#!/bin/sh
# ส่วนใน container ของ mirror-prune-purged.sh — อ่านรายการจาก stdin:
#   "P <key>"   ไฟล์ที่ฐานบอกว่า PURGED · "O <uuid>" เจ้าของที่ยังมีในฐาน (tenant / signup_session) · "END <จำนวน tenant>" ปิดท้าย
# DEL=1 = ลบจริง (ค่าเริ่ม = แสดงอย่างเดียว) · ลบเฉพาะใต้ $BACKUP_DIR/files-mirror และเฉพาะของที่ต้นทาง $FILES_DIR ไม่มีแล้ว
# รายการไม่มีบรรทัด END หรือ tenant = 0 → ไม่ลบอะไร
set -eu
M=${BACKUP_DIR:-/backup}/files-mirror
F=${FILES_DIR:-/data/files}
DEL=${DEL:-0}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cat > "$work/list"
t=$(sed -n 's/^END \([0-9][0-9]*\)$/\1/p' "$work/list" | tail -n 1)
[ -n "$t" ] && [ "$t" -gt 0 ] || { echo "mirror-prune: รายการไม่ครบหรือไม่มี tenant — ไม่ลบอะไร" >&2; exit 1; }
[ -d "$M" ] || { echo "mirror-prune: ไม่มี $M" >&2; exit 1; }
n=0; d=0
# (1) ไฟล์ที่ PURGED — รับเฉพาะรูปแบบ key ของ file-store
sed -n 's/^P //p' "$work/list" | grep -E '^[0-9a-f-]{36}/[0-9a-f]{64}\.[a-z0-9]{1,8}$' > "$work/keys" || true
while IFS= read -r k; do
  [ -e "$F/$k" ] && continue
  [ -f "$M/$k" ] || continue
  if [ "$DEL" = 1 ]; then rm -f "$M/$k"; else echo "จะลบไฟล์ $k"; fi
  n=$((n + 1))
done < "$work/keys"
# (2) โฟลเดอร์ชั้นบนสุด (ชื่อเป็น uuid) ที่ไม่มีเจ้าของในฐาน และต้นทางไม่มีแล้ว
sed -n 's/^O //p' "$work/list" | sort -u > "$work/owners"
for p in "$M"/*/; do
  [ -d "$p" ] || continue
  ns=$(basename "$p")
  echo "$ns" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' || continue
  grep -qx "$ns" "$work/owners" && continue
  [ -e "$F/$ns" ] && continue
  if [ "$DEL" = 1 ]; then rm -rf "${M:?}/${ns:?}"; else echo "จะลบโฟลเดอร์ $ns (ไม่มี tenant / signup_session เจ้าของ)"; fi
  d=$((d + 1))
done
if [ "$DEL" = 1 ] && [ -f "$M/.MANIFEST" ]; then
  while IFS= read -r line; do [ -e "$M/${line#*  }" ] && echo "$line"; done < "$M/.MANIFEST" > "$M/.MANIFEST.tmp" || true
  mv "$M/.MANIFEST.tmp" "$M/.MANIFEST"
fi
if [ "$DEL" = 1 ]; then echo "mirror-prune: ลบแล้ว — ไฟล์ PURGED $n · โฟลเดอร์ไม่มีเจ้าของ $d"
else echo "mirror-prune: จะลบ (ยังไม่ได้ลบ — ใส่ --delete) — ไฟล์ PURGED $n · โฟลเดอร์ไม่มีเจ้าของ $d"; fi
