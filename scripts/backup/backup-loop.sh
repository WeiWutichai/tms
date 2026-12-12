#!/bin/sh
# ST9-T18 ตัววนของ container `backup` (docker-compose.prod.yml · image infra/deploy/backup.Dockerfile)
#   ทุก BACKUP_INTERVAL_HOURS (24) ชม.: base backup → prune (รอบเต็ม) — นับต่อจากชุดสำเร็จล่าสุด (container restart ไม่ทำชุดใหม่)
#   ทุก FILES_SYNC_MINUTES (15) นาที: files-sync (สำเนาไฟล์ใหม่ + ลบตามรายการที่แอปลบ) → ตรวจความสด → off-site (เข้ารหัส) → ping
#   ไฟล์ (PDF/POD) ไม่มี snapshot เต็มชุดรายรอบแล้ว (review 12 ธ.ค. 2569 H2 — ≈120 สำเนาบนดิสก์เดียวกับฐาน): mirror + manifest ชุดเดียว
# ล้มขั้นไหน = log ลง stderr + ไม่ ping BACKUP_HEARTBEAT_URL (dead-man's switch ภายนอกแจ้งเอง) + marker ไม่ขยับ (กฎ alert ภายในจับได้)
#   + BACKUP_HEARTBEAT_FAIL_URL (ถ้าตั้ง) ถูกเรียกทันที
set -u
here=$(dirname "$0")
. "$here/lib.sh"
hours=${BACKUP_INTERVAL_HOURS:-24}
interval=$(( hours * 3600 ))
tick=$(( ${FILES_SYNC_MINUTES:-15} * 60 ))
ts() { date -u +%FT%TZ; }
ping() { # ping <url> — ไม่ตั้ง = ข้าม · ล้ม = log (ไม่ถือว่า backup ล้ม)
  [ -n "${1:-}" ] || return 0
  curl -fsS -m 15 --retry 3 --retry-delay 2 -o /dev/null "$1" || echo "backup-loop: ping ${1%%\?*} ไม่สำเร็จ $(ts)" >&2
}
until pg_isready -q; do sleep 5; done
# รอบเต็มถัดไป = ชุดสำเร็จล่าสุด + interval (ไม่มี = ทำทันที)
next_full=0
if [ -f "$BACKUP_DIR/base/LAST_SUCCESS" ]; then next_full=$(( $(mtime "$BACKUP_DIR/base/LAST_SUCCESS") + interval )); fi
warned_offsite=0
while true; do
  now=$(date +%s); ok=1
  if [ "$now" -ge "$next_full" ]; then
    echo "backup-loop: เริ่มรอบเต็ม $(ts)"
    if sh "$here/base-backup.sh" && sh "$here/prune.sh"; then
      echo "backup-loop: รอบเต็มสำเร็จ $(ts)"
      next_full=$(( now + interval )); warned_offsite=0
    else
      echo "backup-loop: รอบเต็มล้ม $(ts) — ลองใหม่ในรอบถัดไป" >&2
      next_full=$(( now + tick )); ok=0
    fi
  fi
  sh "$here/files-sync.sh" || { echo "backup-loop: files-sync ล้ม $(ts)" >&2; ok=0; }
  # ความสดของ base / WAL archive / mirror (เกณฑ์ base = รอบ + 2 ชม.)
  MAX_BASE_AGE_HOURS=${MAX_BASE_AGE_HOURS:-$(( hours + 2 ))} sh "$here/check-backup.sh" > /tmp/check-backup.out 2>&1 \
    || { echo "backup-loop: check-backup ไม่ผ่าน $(ts)" >&2; cat /tmp/check-backup.out >&2; ok=0; }
  sh "$here/offsite.sh"; rc=$?
  if [ $rc = 3 ]; then
    # ยังไม่ได้ตั้ง off-site: ไม่ถือว่ารอบล้ม (staging) แต่เตือนดัง ๆ รอบเต็มละครั้ง — production ถูกกันที่ scripts/deploy/check-env.sh
    if [ $warned_offsite = 0 ]; then
      echo "backup-loop: !!!! ยังไม่ได้ตั้ง off-site (BACKUP_OFFSITE_*) — backup ทั้งหมดอยู่บนดิสก์เดียวกับฐาน: ดิสก์/เครื่องหาย = ข้อมูลหายทั้งหมด !!!!" >&2
      warned_offsite=1
    fi
  elif [ $rc != 0 ]; then
    echo "backup-loop: off-site ล้ม (exit $rc) $(ts)" >&2; ok=0
  fi
  mark loop_tick
  if [ $ok = 1 ]; then mark loop_ok; ping "${BACKUP_HEARTBEAT_URL:-}"
  else ping "${BACKUP_HEARTBEAT_FAIL_URL:-}"; fi
  sleep "$tick"
done
