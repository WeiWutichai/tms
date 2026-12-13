#!/bin/sh
# ST9-T18 สำเนาไฟล์ (PDF/POD/ไฟล์แนบ — FILES_ROOT) แบบต่อเนื่อง → $BACKUP_DIR/files-mirror + รายการตรวจ .MANIFEST (sha256sum)
#   ไฟล์ของระบบเขียนครั้งเดียว ไม่แก้ทับ (key = <tenant>/<sha256>.<ext> — apps/api/src/pdf/file-store.ts) → คัดลอกเฉพาะ path ที่ยังไม่มี
#   RPO ของไฟล์ ≈ FILES_SYNC_MINUTES · mirror = สำเนาชุดเดียว (ไม่มี snapshot เต็มชุดรายรอบแล้ว — review 12 ธ.ค. 2569 H2)
#   ลบ: เฉพาะรายการที่**แอปตั้งใจลบ** (retention / ลบข้อมูลการสมัคร) ซึ่ง file-store จดไว้ที่ $FILES_DIR/.purged/<วัน>.log
#     ("F <key>" ไฟล์ · "D <namespace>" ทั้งโฟลเดอร์) และต้นทางไม่มี path นั้นแล้วจริง → ลบจาก mirror + manifest
#     ไฟล์ที่หายจากต้นทางโดยไม่มีรายการ (ดิสก์เสีย/ลบผิด) **ไม่ถูกลบ** จาก mirror — นั่นคือสิ่งที่ backup ต้องกันไว้
# env: FILES_DIR (/data/files) · BACKUP_DIR (/backup) · FILES_SYNC_MIN_AGE_MIN (2)
set -eu
here=$(dirname "$0")
. "$here/lib.sh"
FILES_DIR=${FILES_DIR:-/data/files}
M="$BACKUP_DIR/files-mirror"
MAN="$M/.MANIFEST"
mkdir -p "$M" "$M/.purged-applied"
cd "$FILES_DIR"

# --- ครั้งแรกหลังอัปเกรด (mirror มีไฟล์แต่ยังไม่มี manifest): สร้างจากของที่มี (hash ครั้งเดียว) ---
if [ ! -f "$MAN" ]; then
  (cd "$M" && find . -type f ! -name '.*' ! -path './.purged-applied/*' ! -name '*.tmp' | sed 's#^\./##' | sort | while IFS= read -r f; do sha256sum "$f"; done) > "$MAN.tmp"
  mv "$MAN.tmp" "$MAN"
  echo "files-sync: สร้าง manifest จาก mirror เดิม $(wc -l < "$MAN" | tr -d ' ') ไฟล์"
fi

# --- สำเนาไฟล์ใหม่ ---
# ข้ามไฟล์ที่แก้ล่าสุดไม่ถึง FILES_SYNC_MIN_AGE_MIN (2) นาที — อาจกำลังเขียนอยู่ (API เขียนลง path จริงตรง ๆ) · รอบถัดไปจะได้
n=0
find . -type f -mmin +"${FILES_SYNC_MIN_AGE_MIN:-2}" ! -path './.purged/*' > "$M/.list.tmp"
: > "$M/.added.tmp"
while IFS= read -r f; do
  f=${f#./}
  [ -e "$M/$f" ] && continue
  mkdir -p "$M/$(dirname "$f")"
  if cp "$f" "$M/$f.tmp" 2>/dev/null; then
    touch -r "$f" "$M/$f.tmp"
    mv "$M/$f.tmp" "$M/$f"
    (cd "$M" && sha256sum "$f") >> "$M/.added.tmp"
    n=$((n + 1))
  else
    rm -f "$M/$f.tmp"
    # ต้นทางถูกลบระหว่างรอบ (retention) = ข้าม · ยังอยู่แต่คัดลอกไม่ได้ = ล้ม (ดิสก์เต็ม/สิทธิ์)
    [ ! -e "$f" ] || { echo "files-sync: คัดลอก $f ไม่ได้" >&2; exit 1; }
  fi
done < "$M/.list.tmp"
[ "$n" = 0 ] || cat "$M/.added.tmp" >> "$MAN"
rm -f "$M/.list.tmp" "$M/.added.tmp"
[ "$n" = 0 ] || echo "files-sync: สำเนาไฟล์ใหม่ $n ไฟล์"

# --- ลบตามรายการที่แอปลบ (เฉพาะบรรทัดใหม่ของแต่ละ log — จำนวนบรรทัดที่ทำแล้วเก็บใน .purged-applied/) ---
removed=0
if [ -d "$FILES_DIR/.purged" ]; then
  for log in "$FILES_DIR"/.purged/*.log; do
    [ -f "$log" ] || continue
    name=$(basename "$log")
    done_n=$(cat "$M/.purged-applied/$name" 2>/dev/null || echo 0)
    total=$(wc -l < "$log" | tr -d ' ')
    [ "$total" -gt "$done_n" ] || continue
    # รับเฉพาะรูปแบบ key ของ file-store (กัน path แปลกปลอม: ไม่มี .. / ขึ้นต้นด้วย /)
    tail -n +"$((done_n + 1))" "$log" | head -n "$((total - done_n))" \
      | grep -E '^(F [0-9a-f-]{36}/[0-9a-f]{64}\.[a-z0-9]{1,8}|D [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$' > "$M/.purge.tmp" || true
    while read -r kind path; do
      [ -e "$FILES_DIR/$path" ] && continue # ถูกเขียนกลับมาใหม่ (เนื้อเดิม = key เดิม) — ยังใช้อยู่ ไม่ลบ
      [ -e "$M/$path" ] || continue
      if [ "$kind" = D ]; then rm -rf "${M:?}/$path"; else rm -f "$M/$path"; fi
      removed=$((removed + 1))
    done < "$M/.purge.tmp"
    rm -f "$M/.purge.tmp"
    echo "$total" > "$M/.purged-applied/$name"
  done
fi
if [ "$removed" != 0 ]; then
  # manifest เหลือเฉพาะไฟล์ที่ยังอยู่ใน mirror (รูปแบบ sha256sum: 64 ตัว + เว้น 2 + path)
  while IFS= read -r line; do [ -e "$M/${line#*  }" ] && echo "$line"; done < "$MAN" > "$MAN.tmp" || true
  mv "$MAN.tmp" "$MAN"
  echo "files-sync: ลบจาก mirror ตามรายการของแอป $removed รายการ"
fi
date -u +%Y-%m-%dT%H:%M:%SZ > "$M/.LAST_SYNC"
mark files_sync_ok
