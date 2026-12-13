#!/usr/bin/env bash
# ST0-T03 ตรวจไฟล์ env ก่อน deploy (checklist G-14 ของ runbook) — exit 1 ถ้าพบปัญหา
#   scripts/deploy/check-env.sh <profile>     (อ่าน infra/deploy/<profile>.db.env + <profile>.env — ไม่ source ไฟล์, อ่านทีละบรรทัด)
set -uo pipefail
profile=${1:?ใช้: check-env.sh <profile>}
root=$(cd "$(dirname "$0")/../.." && pwd)
db="$root/infra/deploy/$profile.db.env"; app="$root/infra/deploy/$profile.env"
err=0
fail() { echo "✗ $*"; err=1; }
warn() { printf '\033[1;33m⚠ %s\033[0m\n' "$*"; }
for f in "$db" "$app"; do
  [ -f "$f" ] || { echo "✗ ไม่พบ $f (สร้างด้วย scripts/deploy/gen-secrets.sh $profile)"; exit 1; }
  # GNU stat ก่อน (บน Linux `stat -f` = ข้อมูล file system ไม่ใช่สิทธิ์ไฟล์) แล้วค่อย BSD/macOS
  perm=$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f")
  [ "$perm" = 600 ] || fail "$f ควรมีสิทธิ์ 600 (ตอนนี้ $perm)"
done
val() { # val <file> <KEY> → ค่าบรรทัดสุดท้ายที่ไม่ใช่ comment
  grep -E "^$2=" "$1" | tail -n1 | cut -d= -f2- || true
}
has() { [ -n "$(val "$1" "$2")" ]; }

for k in POSTGRES_PASSWORD POSTGRES_APP_PASSWORD POSTGRES_PLATFORM_PASSWORD POSTGRES_BACKUP_PASSWORD OAUTH_KEYS_HOST_DIR TMS_DOMAIN; do
  has "$db" "$k" || fail "$profile.db.env: ต้องตั้ง $k"
done
for k in POSTGRES_PASSWORD POSTGRES_APP_PASSWORD POSTGRES_PLATFORM_PASSWORD POSTGRES_BACKUP_PASSWORD; do
  v=$(val "$db" "$k"); [ -z "$v" ] || [[ "$v" =~ ^[A-Za-z0-9]{24,}$ ]] || fail "$k ต้องเป็นตัวอักษร/ตัวเลข ≥ 24 ตัว (ใส่ใน URL ตรง ๆ)"
done
dom=$(val "$db" TMS_DOMAIN)
if [ -n "$dom" ] && [ "${dom#:}" = "$dom" ]; then has "$db" ACME_EMAIL || fail "TMS_DOMAIN เป็นโดเมนจริง ต้องตั้ง ACME_EMAIL (ใบรับรอง TLS)"; fi
keys=$(val "$db" OAUTH_KEYS_HOST_DIR)
[ -z "$keys" ] || ls "$keys"/*.pem >/dev/null 2>&1 || fail "OAUTH_KEYS_HOST_DIR ($keys) ไม่มีไฟล์ .pem"

node_env=$(val "$app" NODE_ENV)
case "$node_env" in production|staging) ;; *) fail "NODE_ENV ต้องเป็น production หรือ staging (ตอนนี้ '$node_env')" ;; esac
# L1: profile ชื่อ production ต้องเป็น NODE_ENV=production จริง (เดิม staging ผ่านได้ → DRIVER_OTP_LOG / demo adapter หลุดเข้า production)
[ "$profile" != production ] || [ "$node_env" = production ] || fail "profile production ต้องตั้ง NODE_ENV=production (ตอนนี้ '$node_env')"
# กติกาเข้มของ production ใช้เมื่อ profile ชื่อ production หรือ NODE_ENV=production
strict=0; if [ "$profile" = production ] || [ "$node_env" = production ]; then strict=1; fi
need() { if [ $strict = 1 ]; then fail "$*"; else warn "$* (staging: ยอมได้ — production จะไม่ให้ deploy)"; fi; }
for k in AUTH_JWT_SECRET FIELD_ENCRYPTION_KEYS BLIND_INDEX_KEY API_KEY_PEPPER DOCUMENT_URL_SECRET MAGIC_LINK_SECRET METRICS_TOKEN TRUST_PROXY PUBLIC_WEB_BASE_URL PUBLIC_API_BASE_URL EMAIL_SMTP_URL EMAIL_FROM; do
  has "$app" "$k" || fail "$profile.env: ต้องตั้ง $k"
done
for k in AUTH_JWT_SECRET API_KEY_PEPPER DOCUMENT_URL_SECRET MAGIC_LINK_SECRET; do
  v=$(val "$app" "$k"); [ -z "$v" ] || [ ${#v} -ge 32 ] || fail "$k ต้องยาว ≥ 32 ตัว"
done
v=$(val "$app" METRICS_TOKEN); [ -z "$v" ] || [ ${#v} -ge 24 ] || fail "METRICS_TOKEN ต้องยาว ≥ 24 ตัว"
# ค่าตัวอย่างของ repo (.env.example) — API/worker ไม่ยอมเริ่มอยู่แล้ว (R2-M01) แต่จับให้ได้ก่อน deploy
grep -q "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=" "$app" && fail "FIELD_ENCRYPTION_KEYS ใช้กุญแจ dev ของ .env.example"
grep -q "YmxpbmQtaW5kZXgtZGV2LW9ubHktMDEyMzQ1Njc4OWE=" "$app" && fail "BLIND_INDEX_KEY ใช้กุญแจ dev ของ .env.example"
for k in AUTH_DEV_SECRET WEBHOOK_ALLOW_PRIVATE_TARGETS; do has "$app" "$k" && fail "ห้ามตั้ง $k นอก dev/test"; done
[ "$(val "$app" TRIP_COSTING_ENABLED)" = 0 ] && fail "TRIP_COSTING_ENABLED=0 (ปิดต้นทุนเที่ยว) — G-14 ห้ามปิดใน production"
[ "$(val "$app" EMAIL_TRANSPORT)" = log ] && fail "EMAIL_TRANSPORT=log ใช้ได้เฉพาะ dev/test"
[ "$(val "$app" GEO_PROVIDER)" = mock ] && fail "GEO_PROVIDER=mock ใช้ได้เฉพาะ dev/test"
# review 12 ธ.ค. 2569 M2: OTP สมัครต้องส่งทางอีเมล (พิสูจน์อีเมลของ owner) — ตั้ง sms แล้ว API ไม่ยอมเริ่ม จับให้ได้ก่อน deploy
su=$(val "$app" SIGNUP_OTP_CHANNEL); [ -n "$su" ] || su=$(val "$app" OTP_CHANNEL)
[ "$(printf %s "$su" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')" = sms ] && fail "OTP สมัครส่งทาง SMS ไม่ได้ — ตั้ง SIGNUP_OTP_CHANNEL=email และใช้ DRIVER_OTP_CHANNEL=sms สำหรับแอปคนขับ (อย่าตั้ง OTP_CHANNEL=sms)"
if [ $strict = 1 ]; then
  has "$app" ERP_DEMO_ADAPTERS && fail "production ห้ามตั้ง ERP_DEMO_ADAPTERS (G-14)"
  has "$app" DRIVER_OTP_LOG && fail "production ห้ามตั้ง DRIVER_OTP_LOG (เขียนรหัส OTP คนขับลง log — staging เท่านั้น, G-14)"
fi
# L1: สวิตช์ที่ปิดการป้องกัน — production ห้าม · staging เตือน
[ "$(val "$app" RATE_LIMIT)" = off ] && need "RATE_LIMIT=off ปิดตัวจำกัดอัตราทั้งระบบ"
[ "$(val "$app" MONITOR)" = off ] && need "MONITOR=off ปิด heartbeat / self-probe / alert ทั้งหมด"
[ "$(val "$app" HIBP_ENABLED)" = false ] && need "HIBP_ENABLED=false ปิดการตรวจรหัสผ่านรั่ว"
bp=$(val "$app" BOT_PROTECTION_PROVIDER)
if [ "$(val "$app" SIGNUP_ENABLED)" = true ] && { [ -z "$bp" ] || [ "$bp" = none ]; }; then
  need "SIGNUP_ENABLED=true แต่ไม่ได้ตั้ง BOT_PROTECTION_PROVIDER (หน้าสมัครสาธารณะไม่มีตัวกัน bot)"
fi

# M1: proxy 2 ชั้นต้องตั้งคู่กัน — TRUST_PROXY ≥ 2 (API) กับ TRUSTED_PROXIES (Caddy) · ไม่คู่ = IP ผู้ใช้ผิดทั้งระบบ
tp=$(val "$app" TRUST_PROXY); txs=$(val "$db" TRUSTED_PROXIES)
if [[ "$tp" =~ ^[0-9]+$ ]] && [ "$tp" -ge 2 ] && [ -z "$txs" ]; then
  fail "TRUST_PROXY=$tp แต่ไม่ได้ตั้ง TRUSTED_PROXIES ใน $profile.db.env — Caddy จะทิ้ง X-Forwarded-For ของ proxy ชั้นนอก ทำให้ API เห็นผู้ใช้ทุกคนเป็น IP เดียว (ดูหัวไฟล์ infra/deploy/caddy/Caddyfile.edge)"
fi
if [ -n "$txs" ] && [ "$tp" = 1 ]; then
  fail "ตั้ง TRUSTED_PROXIES แล้วแต่ TRUST_PROXY=1 — API จะใช้ IP ของ proxy ชั้นนอกเป็น IP ผู้ใช้ ต้องตั้ง TRUST_PROXY=2"
fi
case " $txs " in *" 0.0.0.0/0 "* | *" ::/0 "*) fail "TRUSTED_PROXIES ห้ามเป็น 0.0.0.0/0 หรือ ::/0 (ใครก็ปลอม X-Forwarded-For ได้)" ;; esac

# H1: backup นอกเครื่อง — production บังคับ (ดิสก์/เครื่องหาย = ฐาน + backup 30 วัน + ไฟล์ POD หายพร้อมกัน)
has "$db" BACKUP_OFFSITE_CMD && fail "BACKUP_OFFSITE_CMD เลิกใช้แล้ว (container backup เดิมไม่มีเครื่องมือส่งออก) — ใช้ BACKUP_OFFSITE_S3_* / BACKUP_OFFSITE_REMOTE + BACKUP_OFFSITE_PASSPHRASE"
offsite=0
if has "$db" BACKUP_OFFSITE_REMOTE; then offsite=1
elif has "$db" BACKUP_OFFSITE_S3_BUCKET; then
  offsite=1
  for k in BACKUP_OFFSITE_S3_ACCESS_KEY_ID BACKUP_OFFSITE_S3_SECRET_ACCESS_KEY; do has "$db" "$k" || fail "$profile.db.env: ตั้ง BACKUP_OFFSITE_S3_BUCKET แล้วต้องตั้ง $k"; done
fi
if [ $offsite = 1 ]; then
  v=$(val "$db" BACKUP_OFFSITE_PASSPHRASE); [ ${#v} -ge 32 ] || fail "BACKUP_OFFSITE_PASSPHRASE ต้องยาว ≥ 32 ตัว (backup ที่ส่งออกนอกเครื่องต้องเข้ารหัส)"
else
  need "ยังไม่ได้ตั้ง backup นอกเครื่อง (BACKUP_OFFSITE_S3_BUCKET + key หรือ BACKUP_OFFSITE_REMOTE, และ BACKUP_OFFSITE_PASSPHRASE) — backup ทั้งหมดอยู่บนดิสก์เดียวกับฐาน"
fi
# H3: dead-man's switch ของ backup — production บังคับ (backup ล้มเงียบ ๆ / เครื่องดับ ต้องมีคนนอกเครื่องรู้)
hb=$(val "$db" BACKUP_HEARTBEAT_URL)
if [ -z "$hb" ]; then need "ยังไม่ได้ตั้ง BACKUP_HEARTBEAT_URL (dead-man's switch ภายนอกของ backup — runbook §4.5)"
else case "$hb" in https://*) ;; *) fail "BACKUP_HEARTBEAT_URL ต้องเป็น https://" ;; esac; fi
wh=$(val "$app" MONITOR_ALERT_WEBHOOK_URL)
case "$wh" in '' | https://*) ;; *) fail "MONITOR_ALERT_WEBHOOK_URL ต้องเป็น https://" ;; esac
[ -n "$wh" ] || warn "ไม่ได้ตั้ง MONITOR_ALERT_WEBHOOK_URL — alert ไปทางอีเมล (SMTP เดียวกับระบบ) ทางเดียว (runbook §4.5)"
# M3/L6
if [ $strict = 1 ]; then has "$db" PG_SHARED_BUFFERS || warn "production ไม่ได้ตั้ง PG_SHARED_BUFFERS (ใช้ 256MB — เครื่อง 8 GB ควรตั้ง 2GB)"; fi
for k in PG_MAX_CONNECTIONS API_DB_POOL_APP API_DB_POOL_PLATFORM WORKER_DB_POOL_APP WORKER_DB_POOL_PLATFORM DB_POOL_TIMEOUT_SEC; do
  v=$(val "$db" "$k"); [ -z "$v" ] || [[ "$v" =~ ^[1-9][0-9]*$ ]] || fail "$k ต้องเป็นจำนวนเต็มบวก (ตอนนี้ '$v')"
done
n() { v=$(val "$db" "$1"); if [[ "$v" =~ ^[1-9][0-9]*$ ]]; then echo "$v"; else echo "$2"; fi; }
pool_sum=$(( $(n API_DB_POOL_APP 20) + $(n API_DB_POOL_PLATFORM 10) + $(n WORKER_DB_POOL_APP 10) + $(n WORKER_DB_POOL_PLATFORM 10) + 8 ))
maxc=$(n PG_MAX_CONNECTIONS 120)
[ "$maxc" -ge $(( pool_sum + 10 )) ] || fail "PG_MAX_CONNECTIONS=$maxc น้อยเกินไป: pool ของ api + worker รวม $pool_sum (+ เผื่อ migrate/psql 10) — เพิ่ม PG_MAX_CONNECTIONS หรือลด *_DB_POOL_*"
for k in MIGRATE_LOCK_TIMEOUT MIGRATE_STATEMENT_TIMEOUT; do
  v=$(val "$db" "$k"); [ -z "$v" ] || [[ "$v" =~ ^(0|[0-9]+(ms|s|min|h))$ ]] || fail "$k ต้องเป็นรูปแบบเวลาของ PostgreSQL ไม่มีเว้นวรรค เช่น 5s / 15min · 0 = ไม่จำกัด (ตอนนี้ '$v')"
done
if [ $err = 0 ]; then echo "✓ env ของ $profile ผ่าน"; fi
exit $err
