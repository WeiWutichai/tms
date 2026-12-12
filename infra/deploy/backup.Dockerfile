# syntax=docker/dockerfile:1.7
# H1 (review 12 ธ.ค. 2569) — image ของ service `backup`: เครื่องมือ PostgreSQL 16 (pg_basebackup / pg_archivecleanup / psql)
#   + rclone (ส่ง backup ออกนอกเครื่องแบบเข้ารหัส — scripts/backup/offsite.sh) + curl (ping dead-man's switch — backup-loop.sh)
# เดิมใช้ postgres:16-alpine ตรง ๆ รันเป็น uid 70 → ไม่มีเครื่องมือส่งออกและติดตั้งเพิ่มไม่ได้ ตั้ง off-site ไปก็ทำไม่ได้จริง
# build จากราก repo:  docker build -f infra/deploy/backup.Dockerfile -t tms/backup:<tag> .   (scripts/deploy/build-images.sh ทำให้)
# สคริปต์ไม่ได้ COPY เข้า image — compose mount scripts/backup:/scripts:ro (ชุดเดียวกับที่ restore-env.sh ใช้จาก checkout)
ARG POSTGRES_IMAGE=postgres:16-alpine
FROM ${POSTGRES_IMAGE}
# /backup-status: volume เล็กที่ api/worker อ่านอย่างเดียว (marker ให้กฎ alert) — สร้างไว้ใน image ให้เป็นของ uid 70
#   (volume ใหม่ที่ว่างจะได้เจ้าของตามโฟลเดอร์ใน image → container ที่รันเป็น 70:70 เขียนได้)
RUN apk add --no-cache rclone curl ca-certificates \
 && mkdir -p /backup /backup-status \
 && chown 70:70 /backup /backup-status
USER 70:70
