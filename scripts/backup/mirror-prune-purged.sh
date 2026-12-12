#!/usr/bin/env bash
# H2 (review 12 ธ.ค. 2569) ล้างสำเนาใน files-mirror ของไฟล์ที่ฐานบอกว่า PURGED แล้ว — ทำครั้งเดียวต่อ environment ที่มี mirror จากรุ่นก่อน
#   (mirror รุ่นเก่าไม่เคยลบ: ไฟล์ส่งออกที่หมดอายุ 7 วันยังค้างอยู่ทั้งหมด · รุ่นใหม่ files-sync.sh ลบตามรายการที่แอปจดเองแล้ว)
#
#   scripts/backup/mirror-prune-purged.sh <profile> [--dry-run]
#     ต้องมี TMS_TAG ของ tag ที่รันอยู่ (compose ใช้แทนค่า) · รันบนเครื่องของ environment นั้น
# ลบเฉพาะ key ที่ (1) ทุกแถว stored_document ที่อ้างเป็น PURGED และ (2) ต้นทาง /data/files ไม่มีไฟล์นั้นแล้ว
# รอบส่งออกนอกเครื่องถัดไปจะลบที่ปลายทางตาม (เกิน BACKUP_OFFSITE_MAX_DELETE ต่อรอบ = off-site ล้มให้เห็น — เพิ่มค่าชั่วคราว)
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
profile=${1:?ใช้: mirror-prune-purged.sh <profile> [--dry-run]}
dry=0; [ "${2:-}" != --dry-run ] || dry=1
dir="$root/infra/deploy"
export COMPOSE_PROJECT_NAME=${TMS_PROJECT:-tms-$profile}
: "${TMS_TAG:?ตั้ง TMS_TAG=<tag ที่รันอยู่>}"
export TMS_TAG TMS_APP_ENV_FILE="$dir/$profile.env"
dc() { docker compose -f "$dir/docker-compose.prod.yml" --env-file "$dir/$profile.db.env" --env-file "$dir/$profile.env" "$@"; }
dc exec -T postgres sh -c 'psql -XtA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL' |
SELECT DISTINCT p.file_key FROM stored_document p
 WHERE p.status = 'PURGED' AND p.file_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM stored_document u WHERE u.file_key = p.file_key AND u.status <> 'PURGED');
SQL
  dc exec -T -e DRY="$dry" backup sh -euc '
    M=${BACKUP_DIR:-/backup}/files-mirror; F=${FILES_DIR:-/data/files}; n=0
    while IFS= read -r k; do
      echo "$k" | grep -Eq "^[0-9a-f-]{36}/[0-9a-f]{64}\.[a-z0-9]{1,8}$" || continue
      [ -e "$F/$k" ] && continue
      [ -e "$M/$k" ] || continue
      if [ "$DRY" = 1 ]; then echo "จะลบ $k"; else rm -f "$M/$k"; fi
      n=$((n + 1))
    done
    if [ "$DRY" != 1 ] && [ "$n" != 0 ] && [ -f "$M/.MANIFEST" ]; then
      while IFS= read -r line; do [ -e "$M/${line#*  }" ] && echo "$line"; done < "$M/.MANIFEST" > "$M/.MANIFEST.tmp" || true
      mv "$M/.MANIFEST.tmp" "$M/.MANIFEST"
    fi
    echo "mirror-prune-purged: $([ "$DRY" = 1 ] && echo "จะลบ" || echo "ลบแล้ว") $n ไฟล์"'
