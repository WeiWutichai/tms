#!/bin/sh
# ST9-T18 ตรวจความสดของ backup — backup-loop.sh เรียกทุกรอบ (ไม่ผ่าน = ไม่ ping dead-man's switch) และรันมือได้:
#   dc exec backup sh /scripts/check-backup.sh        exit 1 ถ้า
#   base backup สำเร็จล่าสุดเก่ากว่า MAX_BASE_AGE_HOURS (26 = รอบรายวัน + เผื่อ) หรือ
#   WAL ที่ archive ล่าสุดเก่ากว่า MAX_WAL_AGE_MIN (15 — archive_timeout 60 วิ; worker เขียน heartbeat ทุก 30 วิ จึงมี segment ใหม่เสมอ) หรือ
#   สำเนาไฟล์ (files-mirror) ล่าสุดเก่ากว่า MAX_FILES_SYNC_AGE_MIN (45) หรือ
#   ตั้ง off-site แล้วแต่ส่งสำเร็จล่าสุดเก่ากว่า MAX_OFFSITE_AGE_MIN (60) — เฉพาะเมื่อ CHECK_OFFSITE=1 (รันมือ; ในลูป offsite.sh รายงานเอง)
# env: BACKUP_DIR (/backup) · BACKUP_STATUS_DIR (/backup-status)
set -eu
. "$(dirname "$0")/lib.sh"
now=$(date +%s); rc=0
if [ ! -f "$BACKUP_DIR/base/LAST_SUCCESS" ]; then echo "ยังไม่มี base backup สำเร็จ"; rc=1
else
  age=$(( (now - $(mtime "$BACKUP_DIR/base/LAST_SUCCESS")) / 3600 ))
  echo "base ล่าสุด $(cat "$BACKUP_DIR/base/LAST_SUCCESS") (${age} ชม.)"; [ "$age" -lt "${MAX_BASE_AGE_HOURS:-26}" ] || rc=1
fi
w=$(ls -1t "$BACKUP_DIR/wal" 2>/dev/null | grep -E '^[0-9A-F]{24}\.gz$' | head -n1 || true)
if [ -z "$w" ]; then echo "ยังไม่มี WAL ใน archive"; rc=1
else
  wage=$(( (now - $(mtime "$BACKUP_DIR/wal/$w")) / 60 ))
  echo "WAL ล่าสุด $w (${wage} นาที)"; [ "$wage" -lt "${MAX_WAL_AGE_MIN:-15}" ] || rc=1
fi
if [ ! -f "$BACKUP_DIR/files-mirror/.LAST_SYNC" ]; then echo "ยังไม่มีสำเนาไฟล์ (files-mirror)"; rc=1
else
  fage=$(( (now - $(mtime "$BACKUP_DIR/files-mirror/.LAST_SYNC")) / 60 ))
  echo "สำเนาไฟล์ล่าสุด $(cat "$BACKUP_DIR/files-mirror/.LAST_SYNC") (${fage} นาที)"; [ "$fage" -lt "${MAX_FILES_SYNC_AGE_MIN:-45}" ] || rc=1
fi
state=$(cat "$BACKUP_STATUS_DIR/offsite_state" 2>/dev/null || echo unknown)
if [ "$state" = enabled ]; then
  if oage=$(marker_age offsite_ok); then
    echo "off-site (WAL + ไฟล์) ล่าสุด $(( oage / 60 )) นาที"
    [ "${CHECK_OFFSITE:-0}" != 1 ] || [ "$oage" -lt $(( ${MAX_OFFSITE_AGE_MIN:-60} * 60 )) ] || rc=1
    if bage=$(marker_age offsite_base_ok); then echo "off-site ของ base ล่าสุด $(( bage / 3600 )) ชม."
    else echo "off-site ของ base: ยังไม่เคยส่งจบ"; fi
  else
    echo "off-site ตั้งค่าแล้วแต่ยังไม่เคยส่งสำเร็จ"; [ "${CHECK_OFFSITE:-0}" != 1 ] || rc=1
  fi
else
  echo "off-site: ยังไม่ได้ตั้ง (backup อยู่บนเครื่องเดียวกับฐาน)"
fi
exit $rc
