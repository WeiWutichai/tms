#!/usr/bin/env bash
# build APK release ในเครื่อง (P2D-ST1-T06 ส่วนแรก — แจก APK ตรงให้ทดสอบ · ไม่ใช้ EAS cloud — plan/14)
#
#   EXPO_PUBLIC_API_BASE_URL=https://<host> KEYSTORE_ENV=/path/keystore.env bash apps/driver/scripts/build-apk.sh [abi ...]
#
# - EXPO_PUBLIC_API_BASE_URL (บังคับ, https, ไม่รวม /v1) ฝังใน JS bundle ตอน build
# - KEYSTORE_ENV (บังคับ) ไฟล์นอก repo ที่มี STORE_FILE / STORE_PASSWORD / KEY_ALIAS / KEY_PASSWORD
#   ส่งให้ Gradle ด้วย android.injected.signing.* — ไม่แก้ android/ และไม่มี secret ใน repo
# - abi: ค่าเริ่ม arm64-v8a armeabi-v7a — build แยกทีละ ABI (1 APK ต่อ ABI) · ขนาดแต่ละไฟล์ต้อง ≤ 40 MB (docs/04 E2.2)
# - OUT_DIR (ไม่บังคับ) ที่วาง APK — ค่าเริ่ม apps/driver/dist-apk (ไม่ commit)
# - ต้องมี JDK 17+ (JAVA_HOME หรือ JBR ของ Android Studio) + Android SDK (ANDROID_HOME หรือ ~/Library/Android/sdk)
#   + NDK/platform ตามที่ RN/Expo กำหนด (Gradle แจ้งชื่อแพ็กเกจที่ขาด — ติดตั้งด้วย sdkmanager)
# - android/ สร้างใหม่ทุกครั้งด้วย `expo prebuild --clean` (ไม่ commit — .gitignore)
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
MAX_MB=40

: "${EXPO_PUBLIC_API_BASE_URL:?ตั้ง EXPO_PUBLIC_API_BASE_URL (https, ไม่รวม /v1)}"
: "${KEYSTORE_ENV:?ตั้ง KEYSTORE_ENV = ไฟล์ค่ากุญแจเซ็นแอป (นอก repo)}"
case "$EXPO_PUBLIC_API_BASE_URL" in
  https://*) ;;
  *) echo "EXPO_PUBLIC_API_BASE_URL ต้องเป็น https" >&2; exit 1 ;;
esac
case "$EXPO_PUBLIC_API_BASE_URL" in
  */v1 | */v1/) echo "EXPO_PUBLIC_API_BASE_URL ต้องไม่รวม /v1" >&2; exit 1 ;;
esac

# shellcheck disable=SC1090
set -a; . "$KEYSTORE_ENV"; set +a
: "${STORE_FILE:?}" "${STORE_PASSWORD:?}" "${KEY_ALIAS:?}" "${KEY_PASSWORD:?}"
# L9 (review 12 ธ.ค. 2569): ปฏิเสธ keystore ที่อยู่**ที่ใดก็ตาม**ใน repo (เดิมกันเฉพาะ apps/ และ packages/ — วางที่ราก/infra ผ่านได้)
#   ไฟล์ค่ากุญแจ (KEYSTORE_ENV) ก็เช่นกัน
repo_top=$(cd "$(git -C "$APP_DIR" rev-parse --show-toplevel)" && pwd -P)
for f in "$STORE_FILE" "$KEYSTORE_ENV"; do
  case "$(cd "$(dirname "$f")" && pwd -P)/" in
    "$repo_top"/*) echo "keystore และไฟล์ค่ากุญแจต้องอยู่นอก repo ($f)" >&2; exit 1 ;;
  esac
done

if [ -z "${JAVA_HOME:-}" ] && [ -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
fi
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export NODE_ENV=production EXPO_NO_TELEMETRY=1 CI=1

ABIS=("$@")
[ ${#ABIS[@]} -eq 0 ] && ABIS=(arm64-v8a armeabi-v7a)
OUT_DIR="${OUT_DIR:-$APP_DIR/dist-apk}"
mkdir -p "$OUT_DIR"

cd "$APP_DIR"
# build package ใน workspace ที่แอปใช้ (@tms/contracts ฯลฯ) ก่อน bundle — Metro อ่าน dist/ ของ package
# dist เก่า = ค่าคงที่หาย (เช่น API_VERSION → header `X-Api-Version: undefined` → 400 invalid_api_version ตอนขอ OTP)
pnpm --filter "@tms/driver^..." build
node -e "const c=require('@tms/contracts'); if(!/^\d{4}-\d{2}-\d{2}$/.test(c.API_VERSION||'')){console.error('@tms/contracts ไม่มี API_VERSION — build ไม่ครบ');process.exit(1)}"
# prebuild แก้ scripts.android ใน package.json — คืนค่าเดิมหลังสร้าง android/
cp package.json "$OUT_DIR/.package.json.bak"
npx expo prebuild --platform android --clean --no-install
cp "$OUT_DIR/.package.json.bak" package.json && rm "$OUT_DIR/.package.json.bak"

VERSION_NAME=$(node -p "require('./app.json').expo.version")
VERSION_CODE=$(node -p "require('./app.json').expo.android.versionCode || 1")

fail=0
for abi in "${ABIS[@]}"; do
  # หมายเหตุ (review 12 ธ.ค. 2569 L9): รหัส keystore ยังส่งเป็น -P จึงเห็นใน `ps` ของเครื่อง build ระหว่าง build —
  #   build บนเครื่องที่ใช้คนเดียวเท่านั้น (ย้ายไปส่งทาง environment ต้องทดสอบกับ build จริงก่อน — ยังไม่ได้ทำ)
  (cd android && ./gradlew assembleRelease --no-daemon \
    -PreactNativeArchitectures="$abi" \
    -Pandroid.injected.signing.store.file="$STORE_FILE" \
    -Pandroid.injected.signing.store.password="$STORE_PASSWORD" \
    -Pandroid.injected.signing.key.alias="$KEY_ALIAS" \
    -Pandroid.injected.signing.key.password="$KEY_PASSWORD")
  out="$OUT_DIR/tms-driver-$VERSION_NAME-$VERSION_CODE-$abi.apk"
  cp android/app/build/outputs/apk/release/app-release.apk "$out"
  bytes=$(wc -c <"$out" | tr -d ' ')
  mb=$(awk "BEGIN{printf \"%.1f\", $bytes/1048576}")
  echo "APK $abi: $out ($mb MB · versionName $VERSION_NAME · versionCode $VERSION_CODE)"
  if [ "$bytes" -gt $((MAX_MB * 1048576)) ]; then
    echo "เกิน $MAX_MB MB (docs/04 E2.2)" >&2
    fail=1
  fi
done
exit $fail
