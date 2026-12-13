#!/bin/sh
# ส่วนร่วมของสคริปต์ backup (source ด้วย `. "$here/lib.sh"`) — ใช้ได้ทั้ง busybox (image backup) และ GNU/BSD (ทดสอบในเครื่อง)
#   BACKUP_DIR (/backup) · BACKUP_STATUS_DIR (/backup-status — volume เล็กที่ api/worker mount แบบอ่านอย่างเดียว เพื่อให้กฎ alert
#   backup_base_age / backup_offsite_age / backup_files_sync_age อ่านได้ โดยไม่ต้องให้แอปเห็นไฟล์ backup ทั้งฐาน)
BACKUP_DIR=${BACKUP_DIR:-/backup}
BACKUP_STATUS_DIR=${BACKUP_STATUS_DIR:-/backup-status}

# mark <ชื่อ> [ค่า] — เขียน marker แบบ atomic (ค่าเริ่ม = epoch วินาทีตอนนี้) · เขียนไม่ได้ = เตือนแต่ไม่ล้ม (backup สำคัญกว่า marker)
mark() {
  [ -d "$BACKUP_STATUS_DIR" ] || mkdir -p "$BACKUP_STATUS_DIR" 2>/dev/null || true
  if ! { echo "${2:-$(date +%s)}" > "$BACKUP_STATUS_DIR/.$1.tmp" && mv "$BACKUP_STATUS_DIR/.$1.tmp" "$BACKUP_STATUS_DIR/$1"; } 2>/dev/null; then
    echo "backup: เขียน marker $BACKUP_STATUS_DIR/$1 ไม่ได้ — กฎ alert ของ backup จะมองว่าไม่สด" >&2
  fi
}

# marker_age <ชื่อ> → อายุเป็นวินาที (ไม่มี/อ่านไม่ได้ = ไม่พิมพ์อะไร, exit 1)
marker_age() {
  _v=$(cat "$BACKUP_STATUS_DIR/$1" 2>/dev/null || true)
  case $_v in '' | *[!0-9]*) return 1 ;; esac
  echo $(( $(date +%s) - _v ))
}

# mtime <ไฟล์> → epoch (GNU/busybox ก่อน แล้วค่อย BSD)
mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }
