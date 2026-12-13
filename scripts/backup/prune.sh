#!/bin/sh
# ST9-T18 ลบ backup เกินอายุ — เป้า plan/01: กู้ย้อนได้ทุกจุดในช่วง RETENTION_DAYS (30) วัน
#   base: (รายวัน — BACKUP_INTERVAL_HOURS=24) เก็บทุกชุดที่ใหม่กว่าเส้นตัด + ชุดล่าสุดที่เก่ากว่าเส้นตัด 1 ชุด (จุดเริ่มกู้ของวันที่ 30)
#   WAL : ลบเฉพาะ segment ที่เก่ากว่า START_WAL ของ base ที่เก่าสุดที่ยังเก็บ (pg_archivecleanup)
#   files: ไม่มี snapshot รายรอบแล้ว — files-mirror (ขนาด ≈ ไฟล์จริง) ดูแลโดย files-sync.sh · ที่นี่ลบเฉพาะ snapshot รุ่นเก่าที่ค้าง
# env: BACKUP_DIR (/backup) · RETENTION_DAYS (30) · DRY_RUN=1 แสดงอย่างเดียว
set -eu
BACKUP_DIR=${BACKUP_DIR:-/backup}
RETENTION_DAYS=${RETENTION_DAYS:-30}
cutoff=$(date -u -d "@$(( $(date +%s) - RETENTION_DAYS * 86400 ))" +%Y%m%dT%H%M%SZ)
run() { if [ "${DRY_RUN:-0}" = 1 ]; then echo "DRY_RUN: $*"; else "$@"; fi; }

# --- base ที่ค้างจากรอบที่ถูกฆ่ากลางทาง (.inprogress-*) เก่ากว่า 1 วัน ---
find "$BACKUP_DIR/base" -maxdepth 1 -name ".inprogress-*" -mmin +1440 2>/dev/null | while IFS= read -r d; do echo "prune: ลบ base ค้าง $d"; run rm -rf "$d"; done

# --- base ---
bases=$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort || true)
keep_from=""
for b in $bases; do [ "$b" \< "$cutoff" ] || [ "$b" = "$cutoff" ] && keep_from=$b; done
[ -n "$keep_from" ] || keep_from=$(echo "$bases" | head -n1)
for b in $bases; do
  [ "$b" \< "$keep_from" ] && { echo "prune: ลบ base $b"; run rm -rf "$BACKUP_DIR/base/$b"; }
done
oldest=$(ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort | head -n1 || true)
if [ -n "$oldest" ] && [ -f "$BACKUP_DIR/base/$oldest/meta.env" ]; then
  START_WAL=$(sed -n 's/^START_WAL=//p' "$BACKUP_DIR/base/$oldest/meta.env")
  echo "prune: ลบ WAL ก่อน $START_WAL (base เก่าสุด $oldest)"
  if [ "${DRY_RUN:-0}" = 1 ]; then pg_archivecleanup -n -x .gz "$BACKUP_DIR/wal" "$START_WAL"
  else pg_archivecleanup -x .gz "$BACKUP_DIR/wal" "$START_WAL"; fi
fi

# --- files: snapshot เต็มชุดรุ่นเก่า (files-<ts>.tar.gz — เลิกสร้างแล้ว, review 12 ธ.ค. 2569 H2) ---
# ลบได้เมื่อ mirror + manifest ของรุ่นใหม่มีแล้ว (mirror ไม่เคยลบไฟล์ในยุค snapshot จึงมีครบทุกไฟล์ที่ snapshot มี)
if [ -f "$BACKUP_DIR/files-mirror/.MANIFEST" ]; then
  for f in "$BACKUP_DIR"/files/files-*.tar.gz "$BACKUP_DIR"/files/files-*.tar.gz.sha256 "$BACKUP_DIR"/files/files-*.tar.gz.tmp; do
    [ -e "$f" ] || continue
    echo "prune: ลบ snapshot ไฟล์รุ่นเก่า $f"; run rm -f "$f"
  done
fi
exit 0
