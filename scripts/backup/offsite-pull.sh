#!/bin/sh
# H1 ดึง backup จาก off-site (ถอดรหัส) มาไว้ในโฟลเดอร์ เพื่อกู้ด้วย restore-env.sh --from <โฟลเดอร์> (runbook §4.4)
#   offsite-pull.sh <ปลายทางในเครื่อง> [--base <UTC ts> | --all-bases]
#     ค่าเริ่ม: base ชุดล่าสุด + WAL ทั้งหมด + files-mirror (รวม .MANIFEST) · --base = ชุดที่ระบุ (PITR ต้องใช้ชุดที่เริ่มก่อนเวลาเป้า)
#   env ชุดเดียวกับ offsite.sh (BACKUP_OFFSITE_*) — รันด้วย image backup บนเครื่องใหม่ เช่น
#     docker run --rm --user root --env-file infra/deploy/<profile>.db.env -e BACKUP_OFFSITE_PREFIX=<prefix เดิม> \
#       -v /srv/restore:/restore -v "$PWD/scripts/backup:/scripts:ro" --entrypoint sh tms/backup:<tag> /scripts/offsite-pull.sh /restore
# อ่านอย่างเดียว: ไม่เขียน/ลบอะไรที่ปลายทาง
set -eu
dest=${1:?ใช้: offsite-pull.sh <dir> [--base ts | --all-bases]}; shift
want=""; all=0
while [ $# -gt 0 ]; do
  case $1 in
    --base) want=$2; shift 2 ;;
    --all-bases) all=1; shift ;;
    *) echo "ไม่รู้จัก $1" >&2; exit 2 ;;
  esac
done
fail() { echo "offsite-pull: $*" >&2; exit 1; }
if [ -n "${BACKUP_OFFSITE_REMOTE:-}" ]; then
  base=$BACKUP_OFFSITE_REMOTE
else
  [ -n "${BACKUP_OFFSITE_S3_BUCKET:-}" ] && [ -n "${BACKUP_OFFSITE_PREFIX:-}" ] || fail "ต้องตั้ง BACKUP_OFFSITE_S3_BUCKET + BACKUP_OFFSITE_PREFIX (หรือ BACKUP_OFFSITE_REMOTE)"
  export RCLONE_CONFIG_TMSS3_TYPE=s3 RCLONE_CONFIG_TMSS3_PROVIDER="${BACKUP_OFFSITE_S3_PROVIDER:-Other}"
  export RCLONE_CONFIG_TMSS3_ACCESS_KEY_ID="${BACKUP_OFFSITE_S3_ACCESS_KEY_ID:?}" RCLONE_CONFIG_TMSS3_SECRET_ACCESS_KEY="${BACKUP_OFFSITE_S3_SECRET_ACCESS_KEY:?}"
  [ -z "${BACKUP_OFFSITE_S3_ENDPOINT:-}" ] || export RCLONE_CONFIG_TMSS3_ENDPOINT="$BACKUP_OFFSITE_S3_ENDPOINT"
  [ -z "${BACKUP_OFFSITE_S3_REGION:-}" ] || export RCLONE_CONFIG_TMSS3_REGION="$BACKUP_OFFSITE_S3_REGION"
  base="tmss3:$BACKUP_OFFSITE_S3_BUCKET/$BACKUP_OFFSITE_PREFIX"
fi
pass=${BACKUP_OFFSITE_PASSPHRASE:-}
[ ${#pass} -ge 32 ] || fail "ต้องตั้ง BACKUP_OFFSITE_PASSPHRASE (ค่าเดิมของ environment ต้นทาง)"
export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_TMSCRYPT_TYPE=crypt RCLONE_CONFIG_TMSCRYPT_REMOTE="$base" RCLONE_CONFIG_TMSCRYPT_FILENAME_ENCRYPTION=standard
RCLONE_CONFIG_TMSCRYPT_PASSWORD=$(printf %s "$pass" | rclone obscure -)
export RCLONE_CONFIG_TMSCRYPT_PASSWORD
rc() { rclone --retries 3 --low-level-retries 5 --contimeout 20s --timeout 5m --stats 0 --log-level NOTICE "$@"; }

bases=$(rc lsf tmscrypt:base --dirs-only | sed 's#/$##' | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort) || fail "อ่านรายการ base ที่ปลายทางไม่ได้ (ตรวจ key/prefix/passphrase)"
[ -n "$bases" ] || fail "ไม่พบ base backup ที่ปลายทาง (prefix หรือ passphrase ไม่ตรง?)"
mkdir -p "$dest/base" "$dest/wal" "$dest/files-mirror"
if [ $all = 1 ]; then pick=$bases
elif [ -n "$want" ]; then echo "$bases" | grep -qx "$want" || fail "ไม่มี base $want ที่ปลายทาง (มี: $(echo "$bases" | tr '\n' ' '))"; pick=$want
else
  # ชุดล่าสุดที่**ส่งครบ** (มี SHA256SUMS + meta.env — เขียนท้ายสุด; ชุดที่กำลังอัปโหลดค้างข้ามไป)
  pick=""
  for b in $(echo "$bases" | sort -r); do
    have=$(rc lsf "tmscrypt:base/$b" --files-only || true)
    if echo "$have" | grep -qx SHA256SUMS && echo "$have" | grep -qx meta.env && echo "$have" | grep -qx base.tar.gz; then pick=$b; break; fi
    echo "offsite-pull: ข้าม base $b (ที่ปลายทางยังไม่ครบ)" >&2
  done
  [ -n "$pick" ] || fail "ไม่มี base ที่ครบสมบูรณ์ที่ปลายทาง"
fi
for b in $pick; do
  echo "offsite-pull: base $b"
  rc copy "tmscrypt:base/$b" "$dest/base/$b" --transfers 2
done
echo "offsite-pull: WAL"
rc copy tmscrypt:wal "$dest/wal" --transfers 8
echo "offsite-pull: files-mirror"
rc copy tmscrypt:files-mirror "$dest/files-mirror" --transfers 8
echo "offsite-pull: เสร็จ → $dest (base: $(echo "$pick" | tr '\n' ' ')) — ต่อด้วย scripts/backup/restore-env.sh <profile> --from $dest"
