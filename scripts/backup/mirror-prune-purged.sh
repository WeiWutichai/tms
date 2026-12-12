#!/usr/bin/env bash
# H2 (review 12 ธ.ค. 2569) ล้างสำเนาใน files-mirror ที่ค้างจากรุ่นก่อน (mirror รุ่นเก่าไม่เคยลบ) — ทำครั้งเดียวต่อ environment
#   (1) ไฟล์ที่ฐานบอกว่า PURGED แล้ว (ไฟล์ส่งออกหมดอายุ 7 วัน ฯลฯ)
#   (2) โฟลเดอร์ชั้นบนสุดที่**ไม่มีเจ้าของในฐานแล้ว**: ไม่ใช่ id ของ tenant และไม่ใช่ id ของ signup_session
#       (ไฟล์การสมัครที่ถูกลบตามกำหนด 30 วันก่อนมีรายการ .purged — ไม่มีทั้งรายการลบและแถวในฐานให้อ้าง)
#   รุ่นใหม่ files-sync.sh ลบตามรายการที่แอปจดเองแล้ว สคริปต์นี้จึงไม่ต้องรันประจำ
#
#   TMS_TAG=<tag ที่รันอยู่> scripts/backup/mirror-prune-purged.sh <profile>            แสดงสิ่งที่จะลบ (ค่าเริ่ม = ไม่ลบ)
#   TMS_TAG=<tag ที่รันอยู่> scripts/backup/mirror-prune-purged.sh <profile> --delete   ลบจริง
# ลบเฉพาะของที่ต้นทาง /data/files ไม่มีแล้ว · อ่านฐานไม่ครบ/ไม่พบ tenant สักราย = ไม่ลบอะไรเลย
# รอบส่งออกนอกเครื่องถัดไปจะลบที่ปลายทางตาม (เกิน BACKUP_OFFSITE_MAX_DELETE ต่อรอบ = off-site ล้มให้เห็น — เพิ่มค่าชั่วคราว)
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
profile=${1:?ใช้: mirror-prune-purged.sh <profile> [--delete]}
del=0
case ${2:-} in '') ;; --delete) del=1 ;; *) echo "ไม่รู้จัก $2 (ใช้ --delete เพื่อลบจริง)" >&2; exit 2 ;; esac
dir="$root/infra/deploy"
export COMPOSE_PROJECT_NAME=${TMS_PROJECT:-tms-$profile}
: "${TMS_TAG:?ตั้ง TMS_TAG=<tag ที่รันอยู่>}"
export TMS_TAG TMS_APP_ENV_FILE="$dir/$profile.env"
dc() { docker compose -f "$dir/docker-compose.prod.yml" --env-file "$dir/$profile.db.env" --env-file "$dir/$profile.env" "$@"; }
list=$(mktemp)
trap 'rm -f "$list"' EXIT
# อ่านฐานให้จบก่อน (ล้มกลางทาง = หยุดที่นี่ ไม่ส่งรายการครึ่งเดียวไปลบ) · บรรทัด END ปิดท้าย = อ่านครบ
dc exec -T postgres sh -c 'psql -XtA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$list" <<'SQL'
SELECT 'P ' || p.file_key FROM (SELECT DISTINCT file_key FROM stored_document p
 WHERE p.status = 'PURGED' AND p.file_key IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM stored_document u WHERE u.file_key = p.file_key AND u.status <> 'PURGED')) p;
SELECT 'O ' || id::text FROM tenant;
SELECT 'O ' || id::text FROM signup_session;
SELECT 'END ' || count(*) FROM tenant;
SQL
tenants=$(sed -n 's/^END //p' "$list" | tail -n1)
case $tenants in '' | *[!0-9]*) echo "อ่านฐานไม่ครบ (ไม่มีบรรทัดปิดท้าย) — ไม่ลบอะไร" >&2; exit 1 ;; esac
[ "$tenants" -gt 0 ] || { echo "ฐานไม่มี tenant สักราย (ฐานผิดตัว/เพิ่งสร้าง?) — ไม่ลบอะไร" >&2; exit 1; }
# ส่วนที่ลบรันใน container backup (เจ้าของ /backup) — mirror-prune-apply.sh รับรายการทาง stdin และตรวจบรรทัด END ซ้ำ
dc exec -T -e DEL="$del" backup sh /scripts/mirror-prune-apply.sh < "$list"
