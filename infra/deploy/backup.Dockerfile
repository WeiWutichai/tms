# syntax=docker/dockerfile:1.7
# H1 (review 12 ธ.ค. 2569) — image ของ service `backup`: เครื่องมือ PostgreSQL 16 (pg_basebackup / pg_archivecleanup / psql)
#   + rclone ทางการ (ส่ง backup ออกนอกเครื่องแบบเข้ารหัส — scripts/backup/offsite.sh) + curl (ping dead-man's switch — backup-loop.sh)
# เดิมใช้ postgres:16-alpine ตรง ๆ รันเป็น uid 70 → ไม่มีเครื่องมือส่งออกและติดตั้งเพิ่มไม่ได้ ตั้ง off-site ไปก็ทำไม่ได้จริง
# build จากราก repo:  docker build -f infra/deploy/backup.Dockerfile -t tms/backup:<tag> .   (scripts/deploy/build-images.sh ทำให้)
# สคริปต์ไม่ได้ COPY เข้า image — compose mount scripts/backup:/scripts:ro (ชุดเดียวกับที่ restore-env.sh ใช้จาก checkout)
ARG POSTGRES_IMAGE=postgres:16-alpine
FROM ${POSTGRES_IMAGE}
# /backup-status: volume เล็กที่ api/worker อ่านอย่างเดียว (marker ให้กฎ alert) — สร้างไว้ใน image ให้เป็นของ uid 70
#   (volume ใหม่ที่ว่างจะได้เจ้าของตามโฟลเดอร์ใน image → container ที่รันเป็น 70:70 เขียนได้)
# rclone: binary ทางการ (downloads.rclone.org) ตรึงรุ่น + ตรวจ sha256 ต่อ architecture — ไม่ใช้ package ของ alpine
#   (13 ธ.ค. 2569: package ของ alpine build ด้วย Go 1.24.6 → Trivy แดง CVE-2025-68121 crypto/tls (critical); v1.76.1 build ด้วย Go 1.27.5)
#   เปลี่ยนรุ่น: แก้ RCLONE_VERSION + sha256 ทั้ง 2 ค่า จาก https://downloads.rclone.org/v<รุ่น>/SHA256SUMS (ไฟล์ linux-amd64.zip / linux-arm64.zip)
ARG RCLONE_VERSION=1.76.1
ARG RCLONE_SHA256_AMD64=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31
ARG RCLONE_SHA256_ARM64=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698
ARG TARGETARCH
RUN set -eu; apk add --no-cache curl ca-certificates; \
    arch="${TARGETARCH:-$(apk --print-arch | sed 's/x86_64/amd64/; s/aarch64/arm64/')}"; \
    case "$arch" in \
      amd64) sum="$RCLONE_SHA256_AMD64" ;; \
      arm64) sum="$RCLONE_SHA256_ARM64" ;; \
      *) echo "backup image: ไม่รองรับ architecture $arch" >&2; exit 1 ;; \
    esac; \
    f="rclone-v${RCLONE_VERSION}-linux-${arch}"; \
    curl -fsSL -o /tmp/rclone.zip "https://downloads.rclone.org/v${RCLONE_VERSION}/${f}.zip"; \
    echo "${sum}  /tmp/rclone.zip" | sha256sum -c -; \
    unzip -q /tmp/rclone.zip "${f}/rclone" -d /tmp; \
    install -m 0755 "/tmp/${f}/rclone" /usr/local/bin/rclone; \
    rm -rf /tmp/rclone.zip "/tmp/${f}"; \
    rclone version | head -n 1; \
    # gosu ของ base image postgres (build ด้วย Go 1.24.6 → CVE-2025-68121 critical; ยืนยันจาก scan-images.sh 13 ธ.ค. 2569) ใช้เฉพาะใน
    #   docker-entrypoint.sh ตอนรันเป็น root — image นี้รันเป็น uid 70 ด้วย entrypoint ของเราเอง ไม่เคยเรียก → ลบทิ้ง
    #   (service postgres และ restore-env.sh ใช้ image postgres:16-alpine ตรง ๆ ไม่เกี่ยว)
    rm -f /usr/local/bin/gosu; \
    mkdir -p /backup /backup-status; \
    chown 70:70 /backup /backup-status
USER 70:70
