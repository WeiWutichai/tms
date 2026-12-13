#!/bin/sh
# H1 (review 12 ธ.ค. 2569) คัดลอก backup ออกนอกเครื่องแบบเข้ารหัสฝั่งเรา (rclone crypt — ปลายทางเห็นแต่ ciphertext + ชื่อไฟล์เข้ารหัส)
#   offsite.sh            รอบ tick: ส่ง wal → files-mirror (sync: ของที่ prune/ลบตามรายการของแอป ถูกลบที่ปลายทางด้วย) มีเพดานเวลา
#   offsite.sh --base     รอบ base: ส่ง base/ (ชุดใหญ่ ใช้เวลานาน) — backup-loop.sh สั่งเบื้องหลังแยกจากรอบ tick, ทีละตัว
#   offsite.sh --check    ตรวจการตั้งค่า + ต่อปลายทางได้ (ไม่ส่งอะไร)
# exit: 0 = สำเร็จ · 3 = ยังไม่ได้ตั้งค่า (ไม่ได้ส่ง) · อื่น = ล้ม (ดังใน stderr + marker offsite_ok ไม่ขยับ)
# env (compose แทนค่าจาก <profile>.db.env — infra/deploy/env/db.env.example):
#   BACKUP_OFFSITE_S3_BUCKET + _ACCESS_KEY_ID + _SECRET_ACCESS_KEY [+ _ENDPOINT, _REGION, _PROVIDER]  object storage แบบ S3
#     หรือ BACKUP_OFFSITE_REMOTE = remote ของ rclone แบบ connection string (เช่น ":sftp,host=h,user=u:/path") สำหรับปลายทางชนิดอื่น
#   BACKUP_OFFSITE_PREFIX      โฟลเดอร์ในปลายทาง (ค่าเริ่ม = ชื่อ compose project) — environment ละ prefix ห้ามใช้ร่วม
#   BACKUP_OFFSITE_PASSPHRASE  รหัสเข้ารหัส ≥ 32 ตัว — **หาย = backup นอกเครื่องอ่านไม่ได้อีก** (เก็บคู่กับไฟล์ env นอกเครื่อง)
#   BACKUP_OFFSITE_MAX_DELETE  เพดานจำนวนไฟล์ใน files-mirror ที่ลบที่ปลายทางได้ต่อรอบ (5000) — เกิน = ล้ม ให้คนดู
#   BACKUP_OFFSITE_WAL_MAX_DELETE (20000) เพดานเดียวกันของ WAL (prune รายวันลบ ~1,440 segment/วัน)
#   BACKUP_OFFSITE_TICK_MAX_DURATION (10m) เพดานเวลาต่อขั้นของรอบ tick · BACKUP_OFFSITE_BASE_MAX_DURATION (6h) ของรอบ base
# marker: offsite_ok (WAL + ไฟล์ ทุก tick — กฎ backup_offsite_age) · offsite_wal_ok · offsite_base_ok (กฎ backup_offsite_base_age)
# กันเขียนทับผิด environment: ไฟล์ OFFSITE_ID ที่ปลายทางต้องตรงกับ $BACKUP_DIR/.offsite-id — volume backup ใหม่/ว่าง (เครื่องใหม่
#   ก่อนกู้) ชี้ prefix เดิม = ปฏิเสธ ไม่ sync ทับ (ไม่งั้น backup เดิมที่ปลายทางถูกลบตาม volume ว่าง)
set -eu
here=$(dirname "$0")
. "$here/lib.sh"
check=0; mode=tick
case ${1:-} in --check) check=1 ;; --base) mode=base ;; '') ;; *) echo "ไม่รู้จัก $1" >&2; exit 2 ;; esac
fail() { echo "offsite: $*" >&2; exit 1; }

if [ -n "${BACKUP_OFFSITE_REMOTE:-}" ]; then
  base=$BACKUP_OFFSITE_REMOTE
elif [ -n "${BACKUP_OFFSITE_S3_BUCKET:-}" ]; then
  [ -n "${BACKUP_OFFSITE_S3_ACCESS_KEY_ID:-}" ] && [ -n "${BACKUP_OFFSITE_S3_SECRET_ACCESS_KEY:-}" ] \
    || fail "ตั้ง BACKUP_OFFSITE_S3_BUCKET แล้วต้องตั้ง BACKUP_OFFSITE_S3_ACCESS_KEY_ID และ BACKUP_OFFSITE_S3_SECRET_ACCESS_KEY"
  export RCLONE_CONFIG_TMSS3_TYPE=s3 RCLONE_CONFIG_TMSS3_PROVIDER="${BACKUP_OFFSITE_S3_PROVIDER:-Other}"
  export RCLONE_CONFIG_TMSS3_ACCESS_KEY_ID="$BACKUP_OFFSITE_S3_ACCESS_KEY_ID" RCLONE_CONFIG_TMSS3_SECRET_ACCESS_KEY="$BACKUP_OFFSITE_S3_SECRET_ACCESS_KEY"
  [ -z "${BACKUP_OFFSITE_S3_ENDPOINT:-}" ] || export RCLONE_CONFIG_TMSS3_ENDPOINT="$BACKUP_OFFSITE_S3_ENDPOINT"
  [ -z "${BACKUP_OFFSITE_S3_REGION:-}" ] || export RCLONE_CONFIG_TMSS3_REGION="$BACKUP_OFFSITE_S3_REGION"
  [ -n "${BACKUP_OFFSITE_PREFIX:-}" ] || fail "ต้องตั้ง BACKUP_OFFSITE_PREFIX (โฟลเดอร์ของ environment นี้ใน bucket)"
  base="tmss3:$BACKUP_OFFSITE_S3_BUCKET/$BACKUP_OFFSITE_PREFIX"
else
  mark offsite_state disabled
  exit 3
fi
pass=${BACKUP_OFFSITE_PASSPHRASE:-}
[ ${#pass} -ge 32 ] || fail "BACKUP_OFFSITE_PASSPHRASE ต้องยาว ≥ 32 ตัว (ไม่ส่ง backup ที่ไม่เข้ารหัสออกนอกเครื่อง)"
mark offsite_state enabled
export RCLONE_CONFIG=/dev/null # config จาก env ล้วน ไม่เขียนไฟล์
export RCLONE_CONFIG_TMSCRYPT_TYPE=crypt RCLONE_CONFIG_TMSCRYPT_REMOTE="$base" RCLONE_CONFIG_TMSCRYPT_FILENAME_ENCRYPTION=standard
RCLONE_CONFIG_TMSCRYPT_PASSWORD=$(printf %s "$pass" | rclone obscure -) || fail "rclone obscure ล้ม"
export RCLONE_CONFIG_TMSCRYPT_PASSWORD
rc() { rclone --retries 3 --low-level-retries 5 --contimeout 20s --timeout 5m --stats 0 --log-level NOTICE "$@"; }

# --- ตัวตนของ environment ที่ปลายทาง ---
idf="$BACKUP_DIR/.offsite-id"
local_id=$(cat "$idf" 2>/dev/null || true)
# rclone exit 3 = ยังไม่มีโฟลเดอร์ที่ปลายทาง (ครั้งแรก) = ว่าง
has_id=$(rc lsf tmscrypt: --files-only --include "/OFFSITE_ID") || { [ $? = 3 ] && has_id=""; } || fail "ต่อปลายทาง off-site ไม่ได้ (ตรวจ endpoint/bucket/key)"
if [ -n "$has_id" ]; then
  remote_id=$(rc cat tmscrypt:OFFSITE_ID) || fail "อ่าน OFFSITE_ID ที่ปลายทางไม่ได้"
  [ -n "$local_id" ] && [ "$remote_id" = "$local_id" ] \
    || fail "ปลายทาง $BACKUP_OFFSITE_PREFIX เป็น backup ของ environment อื่น/volume ชุดก่อน (OFFSITE_ID ไม่ตรงกับ $idf) — ไม่ sync ทับ: ถ้าเป็นเครื่องใหม่ให้กู้คืนก่อน (offsite-pull.sh) แล้วตั้ง BACKUP_OFFSITE_PREFIX ใหม่ให้ environment นี้"
else
  # ปลายทางยังไม่มี OFFSITE_ID: ต้องว่างจริง (รวมของที่ถอดรหัสไม่ได้ = passphrase ไม่ตรง / prefix ถูกใช้อยู่) จึงเริ่มใช้ได้
  raw=$(rc lsf "$base" --max-depth 1 2>/dev/null | head -n 1 || true)
  [ -z "$raw" ] || fail "ปลายทาง $BACKUP_OFFSITE_PREFIX มีข้อมูลอยู่แล้วแต่ไม่มี OFFSITE_ID ที่ถอดรหัสได้ (passphrase ไม่ตรง หรือ prefix ถูกใช้อยู่) — เลือก prefix ใหม่"
  if [ $check = 0 ]; then
    [ -n "$local_id" ] || { local_id="$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"; echo "$local_id" > "$idf"; }
    rc copyto "$idf" tmscrypt:OFFSITE_ID || fail "เขียน OFFSITE_ID ที่ปลายทางไม่ได้"
  fi
fi
if [ $check = 1 ]; then echo "offsite: ตั้งค่าถูกต้อง ต่อปลายทางได้"; exit 0; fi

mkdir -p "$BACKUP_DIR/wal" "$BACKUP_DIR/base" "$BACKUP_DIR/files-mirror"
# กันกรณี volume ถูกล้างแต่ .offsite-id ยังอยู่: ไม่มี base ที่สมบูรณ์สักชุด = ไม่ sync (sync จะลบของที่ปลายทางตาม volume ว่าง)
ls -1 "$BACKUP_DIR/base" 2>/dev/null | grep -Eq '^[0-9]{8}T[0-9]{6}Z$' || fail "ไม่มี base backup ในเครื่องสักชุด — ไม่ sync (กันลบ backup ที่ปลายทาง)"

if [ $mode = base ]; then
  # --- รอบ base (แยกจากรอบ tick — backup-loop.sh สั่งเบื้องหลัง): base ชุดใหญ่ใช้เวลานาน ต้องไม่ขวาง WAL/ไฟล์/heartbeat ---
  # ทีละตัว: lock = โฟลเดอร์ + pid (ตัวที่ถือ lock ตายแล้ว = ยึดต่อ)
  lock="$BACKUP_DIR/.offsite-base.lock"
  if ! mkdir "$lock" 2>/dev/null; then
    holder=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then exit 0; fi # รอบก่อนยังส่งอยู่
    echo "offsite: lock ของรอบ base ค้างจาก process ที่ตายแล้ว — ยึดต่อ" >&2
  fi
  echo $$ > "$lock/pid"
  trap 'rm -rf "$lock"' EXIT
  # เพดานเวลา (กันค้างไม่รู้จบ) — ต้องยาวพอให้ base ชุดใหญ่สุดส่งจบ: ถึงเพดานแล้วไฟล์ที่ค้างต้องเริ่มส่งใหม่รอบหน้า
  rc sync "$BACKUP_DIR/base" tmscrypt:base --exclude ".inprogress-*/**" --exclude "*.log" --transfers 2 \
    --max-duration "${BACKUP_OFFSITE_BASE_MAX_DURATION:-6h}" \
    || fail "ส่ง base backup ไม่สำเร็จ (ถ้าถึงเพดานเวลา: เพิ่ม BACKUP_OFFSITE_BASE_MAX_DURATION หรือดูความเร็วอัปโหลด)"
  mark offsite_base_ok
  exit 0
fi

# --- รอบ tick: WAL ก่อน (RPO) → ไฟล์ · มีเพดานเวลาต่อขั้น (ปลายทางช้า/ค้างต้องไม่ทำให้รอบถัดไปและ heartbeat หยุด) ---
ls -1 "$BACKUP_DIR/wal" 2>/dev/null | grep -Eq '^[0-9A-F]{24}\.gz$' || fail "ไม่มี WAL ในเครื่องสักไฟล์ — ไม่ sync (กันลบ WAL ที่ปลายทาง)"
rc sync "$BACKUP_DIR/wal" tmscrypt:wal --exclude "*.tmp" --transfers 8 \
  --max-delete "${BACKUP_OFFSITE_WAL_MAX_DELETE:-20000}" --max-duration "${BACKUP_OFFSITE_TICK_MAX_DURATION:-10m}" \
  || fail "ส่ง WAL ไม่สำเร็จ (เพดานลบ BACKUP_OFFSITE_WAL_MAX_DELETE / เพดานเวลา BACKUP_OFFSITE_TICK_MAX_DURATION)"
mark offsite_wal_ok
rc sync "$BACKUP_DIR/files-mirror" tmscrypt:files-mirror --exclude "*.tmp" --exclude ".purged-applied/**" \
  --max-delete "${BACKUP_OFFSITE_MAX_DELETE:-5000}" --max-duration "${BACKUP_OFFSITE_TICK_MAX_DURATION:-10m}" --transfers 8 \
  || fail "ส่ง files-mirror ไม่สำเร็จ (ถ้าเป็นเพดาน --max-delete: ตรวจว่าการลบตั้งใจ แล้วเพิ่ม BACKUP_OFFSITE_MAX_DELETE ชั่วคราว)"
date -u +%Y-%m-%dT%H:%M:%SZ > "$BACKUP_DIR/LAST_OFFSITE_SUCCESS"
mark offsite_ok
