# sign-offs
เก็บหลักฐานการเซ็นรับจากผู้ตรวจภายนอก (นักบัญชี: golden case ภาษี · ทนาย: ข้อความ PDPA · tenant นำร่อง: UAT) เป็น PDF/อีเมลที่ export แล้ว ตั้งชื่อ `YYYY-MM-DD-<ใคร>-<เรื่อง>.pdf` · ไม่เก็บข้อมูลส่วนบุคคลเกินจำเป็น

## แบบฟอร์มที่ต้องเซ็น (ร่าง 24 พ.ย. 2569)
| ไฟล์ | งาน | ใครเซ็น |
|---|---|---|
| `st5-t25-ar-ap-checklist.md` | ST5-T25 ชุดตรวจ AR/AP แบบเบา (รวม ST6-T12) — ชุดเอกสารจาก `pnpm --filter @tms/api uat:samples` | PO (รอบนี้) · นักบัญชี tenant นำร่อง (ก่อน go-live) |
| `st9-t22-uat-standalone.md` | ST9-T22 UAT (ข) Standalone | PO (รอบ 0) · PO + นักบัญชี tenant นำร่อง (รอบ 1) |
| `st4-t15-mobile-checklist.md` | ST4-T15 มือถือ 3 browser × 3 หน้า — ผลจำลอง (`pnpm e2e:mobile`) + ภาพใน `st4-t15/` · ช่องเครื่องจริงรอคนทดสอบ | ผู้ทดสอบเครื่องจริง (Android / iPhone / LINE) |
| `st9-t21-uat-krs.md` | ST9-T21 UAT (ก) KRS | PO (ซ้อม) · ผู้ใช้ KRS + PO (2 งวดจริง) |
| `st9-t18-restore-drill.md` | ST9-T18 บันทึกซ้อมกู้คืน (รอบ 1 ในเครื่อง 25 พ.ย.: RPO 41 วิ / RTO 3 นาที 17 วิ) · รอบ 2 บน cloud ก่อน go-live | DevOps + Tech lead |
| `../../docs/ops/st9-t23-go-live-runbook.md` §1 | ST9-T23 checklist ขึ้นใช้งานจริง | PO + Tech lead |

## ตาราง SoR ต่อ connector เฟส 1 (ร่าง 29 พ.ย. 2569 — P1-ST0-T03)
| ไฟล์ | งาน | ใครเซ็น |
|---|---|---|
| `p1-st0-t03-sor-flowaccount.md` | P1-ST0-T03 ตาราง SoR FlowAccount (ส่ง/ไม่ส่ง/ดึงกลับ ตาม R-01 + คำถามนักบัญชี Q1–Q8) — **ร่าง — รอนักบัญชี (X-07)** | นักบัญชี (ตอบ §4) · ลูกค้า + ผู้ดูแล FlowAccount + Innovera (ต่อ connector ก่อน go-live) |
| `p1-st0-t03-sor-peak.md` | P1-ST0-T03 ตาราง SoR PEAK — **ร่าง — รอนักบัญชี (X-07)** | นักบัญชี (ตอบ §4) · ลูกค้า + ผู้ดูแล PEAK + Innovera |

## Runbook ทีมงาน (เฟส 1)
| ไฟล์ | งาน | ใช้เมื่อ |
|---|---|---|
| `p1-st5-t06-connector-setup-runbook.md` | P1-ST5-T06 ช่วยลูกค้าตั้งค่า connector บัญชีครั้งแรก (add-on → credential โดยลูกค้า → sandbox → production → จับคู่รหัส → วัดเวลาตั้งค่า เกณฑ์ ข) | ทุกลูกค้าใหม่ที่ซื้อ connector บัญชี |
