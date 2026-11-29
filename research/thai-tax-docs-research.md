# เอกสารบัญชี/ภาษีไทยที่ TMS (บริษัทขนส่งทางบก) ต้องออกเองแบบ standalone — Research Notes สำหรับ Dev

วันที่ค้นข้อมูล: 2026-11-03
วิธี: WebSearch → WebFetch หน้าจริงทุกลิงก์ที่อ้าง (ลิงก์ที่เปิดไม่ได้/404 ถูกตัดออก หรือระบุไว้ชัดว่า "เปิดไม่ได้")
ป้ายกำกับ: **[FACT]** = มีแหล่งอ้างอิงที่เปิดอ่านแล้ว / **[OPINION]** = การตีความ/ข้อเสนอของผู้วิจัยสำหรับ dev / **ไม่พบข้อมูล** = ค้นแล้วไม่พบแหล่งที่เปิดได้

> คำเตือน: หน้า rd.go.th จำนวนมากเป็นข้อหารือเก่า (2540–2550) ที่ยังเผยแพร่อยู่ หลักกฎหมายส่วนใหญ่ยังใช้ แต่ให้นักบัญชียืนยันอีกชั้นก่อน freeze schema

---

## 0. ภาพรวมที่ dev ต้องจำ (TL;DR)

1. **[FACT]** บริการ "ขนส่งในราชอาณาจักร" อย่างเดียว **ได้รับยกเว้น VAT** (ม.81(1)(ณ)) → ออกใบกำกับภาษีไม่ได้สำหรับรายการนั้น แต่บริการประกอบ (ยกขน ล้างตู้ ลานตู้ ฯลฯ) **เสีย VAT** → ต้องแยกบรรทัด/แยกเอกสาร ([ข้อหารือ กค 0811/พ.8812](https://rd.go.th/25300.html), [กค 0702/พ./1209](https://rd.go.th/42084.html))
2. **[FACT]** กรณีมีรายการที่เสีย VAT: จุดความรับผิด (tax point) ของ "บริการ" = **เมื่อได้รับชำระ** เว้นแต่ออกใบกำกับภาษีก่อน → ความรับผิดเกิดเมื่อออก ([กค 0811/พ.05192](https://rd.go.th/23600.html), [ข้อหารือ รปภ.](https://rd.go.th/31508.html)) → ใบแจ้งหนี้/ใบวางบิล ≠ ใบกำกับภาษี; ใบกำกับภาษี+ใบเสร็จออกตอนรับเงิน
3. **[FACT]** ผู้ว่าจ้างที่เป็นนิติบุคคลจ่าย "ค่าขนส่ง" ให้บริษัทขนส่ง → **หัก ณ ที่จ่าย 1%** (ท.ป.4/2528 ข้อ 12/4 แก้ไขโดย ท.ป.104/2544) และบริษัทขนส่งจ่ายต่อให้รถร่วม/ผู้รับขนช่วง → **หัก 1%** เช่นกัน ([ท.ป.104/2544](https://rd.go.th/2690.html), [กค 0706/10578](https://rd.go.th/36191.html)); ขั้นต่ำ **≥ 1,000 บาทต่อสัญญา** (ข้อ 12/5)
4. **[FACT]** เลขที่เอกสารต้อง "เรียงลำดับ" (ม.86/4(4)); ยกเลิกแล้วออกใหม่ได้แต่ต้องอ้างอิงฉบับเดิมและห้ามใช้เลขซ้ำ ([ป.86/2542](https://rd.go.th/3568.html), [กค 0811/พ.9254](https://rd.go.th/25290.html))
5. **[FACT]** ตั้งแต่ 1 ม.ค. 2557/2558 ใบกำกับภาษีเต็มรูปต้องมี **เลขผู้เสียภาษีผู้ซื้อ** + **สำนักงานใหญ่/สาขาที่ xxxxx** ของทั้งผู้ขายและผู้ซื้อ ([ประกาศฯ ฉบับที่ 196](https://www.rd.go.th/48232.html), [ฉบับที่ 39 ฉบับปรับปรุง](https://rd.go.th/3400.html))
6. **[FACT]** เก็บรายงาน/ใบกำกับภาษี **≥ 5 ปี** (ขยายได้ไม่เกิน 7 ปี, เลิกกิจการ +2 ปี) ม.87/3 ([drthawip ม.87–87/3](https://www.drthawip.com/book/export/html/3693))

---

## 1. เอกสารที่บริษัทขนส่งต้องออกให้ลูกค้า

### 1.1 ใบวางบิล / ใบแจ้งหนี้ (Billing Note / Invoice)

- **[FACT]** ไม่มีมาตราในประมวลรัษฎากรกำหนดรูปแบบ "ใบวางบิล/ใบแจ้งหนี้" — บทความ FlowAccount ระบุว่าใบวางบิล "ไม่สามารถใช้แทนใบกำกับภาษีได้" และเอกสารอ้างอิงทางภาษี/บัญชีคือใบกำกับภาษี ([FlowAccount: ใบวางบิล vs ใบแจ้งหนี้](https://flowaccount.com/blog/billing-slip-vs-invoice/))
- **[FACT]** ฟิลด์ที่ใช้กันทั่วไป (ตามบทความเดียวกัน): เลขที่เอกสาร, วันครบกำหนดชำระ, รายการ, ยอดรวม; ผู้ขาย: ชื่อ ที่อยู่ โทร เลขผู้เสียภาษี+สาขา ลายเซ็นผู้ออก วันที่; ลูกค้า: ชื่อ ที่อยู่ เลขผู้เสียภาษี+สาขา ลายเซ็นผู้รับ วันที่
- **[OPINION]** สำหรับ TMS: ใบแจ้งหนี้ควร 1 ใบต่อ 1 งาน/trip หรือต่อรอบบิล, ใบวางบิลเป็น "สรุปหลายใบแจ้งหนี้ + ยอดค้าง" ต่อรอบวางบิลของลูกค้า — เป็นเอกสารภายใน ไม่กระทบ VAT/WHT จนกว่าจะรับเงิน (ยกเว้นกรณีลูกค้าขอใบกำกับภาษีพร้อมใบวางบิล → ดู 1.3)
- **[FACT]** ม.105 ทวิ กำหนดให้ผู้ออก **ใบรับ** (ใบเสร็จ) เก็บต้นขั้ว/สำเนา ≥ 5 ปี และต้องมี: เลขประจำตัวผู้เสียภาษีผู้ออก, ชื่อ/ยี่ห้อผู้ออก, เลขลำดับเล่ม+ใบ, วัน เดือน ปี, จำนวนเงิน, ชนิด/ชื่อ/จำนวน/ราคาสินค้า (กรณีขายสินค้า ≥100 บาท) ([drthawip ม.103–112](https://www.drthawip.com/book/export/html/3700))
- **[FACT]** ม.105: ผู้รับเงินต้องออกใบรับ "ทันทีที่รับเงิน"; เพดานที่อธิบดีกำหนดให้ไม่ต้องออก: ≤1,000 บาท (ผู้ประกอบการ VAT/SBT), ≤10,000 บาท (อื่น) (แหล่งเดียวกัน)

### 1.2 ใบกำกับภาษีเต็มรูป (ม.86/4) — ฟิลด์บังคับ

- **[FACT]** ม.86/4 รายการอย่างน้อย ([legardy ม.86–86/14](https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14)):
  1. คำว่า "ใบกำกับภาษี" ในที่ที่เห็นได้เด่นชัด
  2. ชื่อ ที่อยู่ เลขประจำตัวผู้เสียภาษีของผู้ออก (ถ้าตัวแทนออก ให้มีของตัวแทนด้วย)
  3. ชื่อ ที่อยู่ ของผู้ซื้อ/ผู้รับบริการ
  4. **หมายเลขลำดับของใบกำกับภาษี** และหมายเลขลำดับของเล่ม (ถ้ามี)
  5. ชื่อ ชนิด ประเภท ปริมาณ และมูลค่าของสินค้า/บริการ
  6. จำนวน VAT ที่คำนวณจากมูลค่า โดย **แยกออกจากมูลค่า** ให้ชัดแจ้ง
  7. วัน เดือน ปี ที่ออก
  8. ข้อความอื่นที่อธิบดีกำหนด (→ ประกาศฯ ฉบับที่ 39 และที่แก้ไข)
  - ต้องเป็นภาษาไทย/เงินบาท เว้นแต่ได้รับอนุมัติ
- **[FACT]** ข้อความเพิ่มตาม ม.86/4(8) — ประกาศอธิบดีฯ (ฉบับที่ 39) ฉบับปรับปรุงที่เผยแพร่บน rd.go.th ([rd.go.th/3400](https://rd.go.th/3400.html)) และ (ฉบับที่ 196) ([rd.go.th/48232](https://www.rd.go.th/48232.html)):
  - ข้อ 1: ถ้าใบกำกับภาษีพิมพ์รวมชุดกับเอกสารอื่น (ใบเสร็จ/ใบส่งของ/ใบวางบิล) และไม่ใช่เอกสารแผ่นแรก → ต้องมีคำว่า **"เอกสารออกเป็นชุด"**; สำเนาต้องมีคำว่า "สำเนาใบกำกับภาษี"; ถ้าพิมพ์ด้วยคอมพิวเตอร์ต้องพิมพ์ข้อความนี้จากระบบ ห้ามประทับตรา/เขียน
  - ข้อ 3: สาขาออกใบกำกับภาษีที่มีที่อยู่สำนักงานใหญ่ → ต้องระบุ **"สาขาที่ออกใบกำกับภาษีคือ ..."**
  - ข้อ 4: กิจการน้ำมัน/บริการเกี่ยวกับยานพาหนะต้องระบุ **ทะเบียนรถ** (ไม่บังคับบริษัทขนส่ง แต่ [OPINION] ควรมีช่อง "ทะเบียนรถ/เลขงาน" ไว้เป็น optional)
  - ข้อ 5: สกุลเงินต่างประเทศได้เมื่ออนุมัติ และต้องแสดงอัตราแลกเปลี่ยน
  - ข้อ 7: **เลขประจำตัวผู้เสียภาษีของผู้ซื้อ** (เฉพาะกรณีผู้ซื้อต้องมีเลขฯ) — มีผลสำหรับใบกำกับภาษีที่ออกตั้งแต่ 1 ม.ค. 2557 (ตามฉบับ 196) / หน้าฉบับ 39 ปรับปรุงเขียน 1 ม.ค. 2558 (ดู "คำถามถามนักบัญชี")
  - ข้อ 8: **สถานประกอบการผู้ขาย** ตาม ภ.พ.20: "สำนักงานใหญ่" (หรือรหัส **00000**) / "สาขาที่ .." (หรือรหัส 5 หลัก เช่น **00001**)
  - ข้อ 9: **สถานประกอบการผู้ซื้อ** (เมื่อผู้ซื้อเป็นผู้ประกอบการจดทะเบียน) รูปแบบเดียวกับข้อ 8
  - ข้อ 10: ใบกำกับภาษีอิเล็กทรอนิกส์เต็มรูปที่ออกแทนอย่างย่อ ต้องระบุว่ายกเลิกใบอย่างย่อเลขที่/วันที่ใด
  - ข้อ 11: ใบกำกับภาษีอิเล็กทรอนิกส์ที่ส่งมอบเป็นกระดาษ ต้องมีข้อความว่า **"เอกสารนี้ได้จัดทำและส่งข้อมูลให้แก่กรมสรรพากรด้วยวิธีการทางอิเล็กทรอนิกส์"** (ถ้อยคำสรุปจากหน้า; ดูข้อความจริงในหน้าอ้างอิง)
- **[FACT]** คำสั่ง **ป.86/2542** (แนวปฏิบัติใบกำกับภาษีเต็มรูป) ([rd.go.th/3568](https://rd.go.th/3568.html)):
  - ชื่อผู้ออกใช้ชื่อตามจดทะเบียน/ชื่อสถานประกอบการ/ชื่อการค้าได้; ย่อคำนำหน้าได้ (บจก./บจ., บมจ., หจก., หสน.) — ข้อ 8
  - ชื่อผู้ซื้อบุคคลธรรมดาต้องมีนามสกุล — ข้อ 4
  - รายการที่ไม่เสีย VAT ต้องแยกให้เห็น — ข้อ 4(5) ([OPINION] สำคัญมากสำหรับขนส่ง: บรรทัด "ค่าขนส่ง (ยกเว้น VAT)" vs "ค่ายกขน 7%")
  - วันที่: เดือนเป็นตัวเลขได้, ใช้ พ.ศ./ค.ศ. ได้ — ข้อ 4(7)
  - ใบกำกับภาษีหลายแผ่น: ถ้าพิมพ์เลขที่ไว้ล่วงหน้า แต่ละแผ่นเรียงเลข; ถ้าไม่ได้พิมพ์ ให้ใช้เลขเดียวและระบุ "แผ่นที่ .." — ข้อ 9(2)
  - ถ้าหัวข้อ "ใบกำกับภาษี", ชื่อ/ที่อยู่/เลขฯผู้ออก, "เอกสารออกเป็นชุด" ถูกพิมพ์จากคอมพิวเตอร์ → รายการอื่นทั้งหมดต้องพิมพ์/คอมพิวเตอร์ด้วย ห้ามเขียนมือ (ผู้ซื้อจึงจะใช้ภาษีซื้อได้) — ข้อ 8 วรรค 3
  - VAT คลาดจากการคำนวณเพราะปัดเศษ ยอมรับได้; ถ้าคลาดด้วยเหตุอื่นต้อง **ยกเลิกฉบับเดิมและออกฉบับใหม่** — ข้อ 10
  - เปลี่ยนชื่อ/ที่อยู่ที่จดทะเบียนแล้ว ใบกำกับภาษีต้องใช้ข้อมูลใหม่ — ข้อ 11; ทางราชการเปลี่ยนเลขที่บ้าน/ถนน ให้ขีดฆ่าแก้ได้ภายใน 1 ปี — ข้อ 12
  - ออกใบกำกับภาษี **แยกตามสถานประกอบการ**; งานนอกสถานประกอบการให้ใช้ที่อยู่สำนักงานใหญ่หรือสถานประกอบการที่รับงาน — ข้อ 15
  - สำนักงานใหญ่เป็นผู้พิมพ์ใบกำกับภาษีให้ทุกสาขา → ถือว่าสำนักงานใหญ่เป็นผู้ออก ไม่ต้องใส่ "สาขาที่ออกใบกำกับภาษีคือ" — ข้อ 19

### 1.3 ใบกำกับภาษีออกวันไหน (บริการขนส่ง/บริการ)

- **[FACT]** ม.86: ผู้ประกอบการจดทะเบียนต้องจัดทำใบกำกับภาษี+สำเนา **"ในทันทีที่ความรับผิดในการเสียภาษีมูลค่าเพิ่มเกิดขึ้น"** และส่งมอบให้ผู้รับบริการ ([legardy ม.86](https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14))
- **[FACT]** ม.78/1(1): การให้บริการ ความรับผิดเกิด **เมื่อได้รับชำระราคาค่าบริการ** เว้นแต่มีการออกใบกำกับภาษีก่อน → ความรับผิดเกิดเมื่อออกใบกำกับภาษี ([กค 0811/พ.05192](https://rd.go.th/23600.html)); ข้อหารือบริษัท รปภ. ยืนยัน "ต้องออกใบกำกับภาษีให้แก่ผู้รับบริการในทันทีที่ได้รับชำระราคาค่าบริการ" ([rd.go.th/31508](https://rd.go.th/31508.html))
- **[OPINION]** data model: tax invoice ควร trigger จาก event `payment_received` (default) หรือ event `issue_early` (ผู้ใช้เลือกออกพร้อมใบวางบิล) — ทั้งสองกรณีวันที่ใบกำกับภาษี = วันที่เกิด event นั้น ไม่ใช่วันที่ส่งของ; รายงานภาษีขายใช้เดือนของวันที่นี้
- **[OPINION]** รูปแบบที่ตลาด SME ไทยใช้บ่อย: เอกสาร "ใบเสร็จรับเงิน/ใบกำกับภาษี" ใบเดียว (เอกสารออกเป็นชุด) ออกตอนรับเงิน — เหมาะกับขนส่งเพราะ tax point = รับเงิน

### 1.4 ใบกำกับภาษีอย่างย่อ (ม.86/6)

- **[FACT]** สิทธิออกใบกำกับภาษีอย่างย่อจำกัดเฉพาะ **"ผู้ประกอบการจดทะเบียนที่ประกอบกิจการค้าปลีก"** (และตัวแทนออกไม่ได้); รายการ: คำว่า "ใบกำกับภาษี", ชื่อ/ชื่อย่อ+เลขฯผู้ออก, เลขลำดับ, รายการ, ราคาที่ระบุรวม VAT แล้ว, วันที่ ([legardy ม.86/6](https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14))
- **[OPINION]** บริษัทขนส่ง B2B ไม่ใช่ค้าปลีก → **ไม่ต้องรองรับใบกำกับภาษีอย่างย่อ** ใน MVP (ลด scope)

### 1.5 ใบเพิ่มหนี้ / ใบลดหนี้ (ม.86/9, 86/10)

- **[FACT]** ม.86/9 ใบเพิ่มหนี้ / ม.86/10 ใบลดหนี้ ออก **"ในเดือนภาษีที่เหตุการณ์ดังกล่าวเกิดขึ้น"** (หรือเดือนถัดไปถ้ามีเหตุจำเป็น) รายการบังคับ: คำว่า "ใบเพิ่มหนี้"/"ใบลดหนี้", ชื่อ/ที่อยู่/เลขฯ ผู้ออก, ชื่อ/ที่อยู่ ผู้ซื้อ, วันที่, **เลขที่ใบกำกับภาษีเดิม**, มูลค่าเดิม, มูลค่าที่ถูกต้อง, ผลต่าง, VAT ที่เพิ่ม/คืน, **คำอธิบายสาเหตุโดยย่อ**, ข้อความอื่นที่อธิบดีกำหนด ([legardy](https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14))
- **[FACT]** เหตุออกใบลดหนี้ด้านบริการ (ม.82/10(2)) ที่ข้อหารืออ้าง: "การลดราคาค่าบริการเนื่องจากการให้บริการผิดข้อกำหนดที่ตกลงกัน หรือการคำนวณราคาค่าบริการผิดพลาดสูงกว่าที่เป็นจริง" ([กค 0811/พ./10093](https://rd.go.th/25255.html)); การบอกเลิกสัญญาบริการเพราะบริการบกพร่อง/ไม่เป็นไปตามข้อตกลง เข้าเหตุตาม ม.82/10; ใบลดหนี้ที่ออก "โดยไม่มีการบอกเลิกสัญญาบริการเนื่องจากการให้บริการบกพร่อง" ไม่เข้า 82/10 ([กค 0702/พ./219](https://rd.go.th/44639.html)); ข้อหารือเดียวกันอ้าง **ประกาศอธิบดีฯ (ฉบับที่ 82) พ.ศ. 2542** ว่ากำหนดเหตุเพิ่มเติม — **ไม่พบข้อมูล** ตัวประกาศฉบับ 82 ที่เปิดได้ (หน้า rd.go.th/3380 เป็น 404)
- **[FACT]** ส่วนลด/คืนเงินที่ไม่เข้าเหตุ 82/10 → ออกใบลดหนี้ไม่ได้ ต้องใช้เอกสารภายในปรับบัญชี ([กค 0811/พ./10093](https://rd.go.th/25255.html))
- **[FACT]** มาตรฐาน ETDA กำหนด purpose code สำหรับใบลดหนี้บริการ เช่น **CDNS03** (คำนวณราคาค่าบริการผิดพลาดสูงกว่าจริง) และ **CDNS99** (เหตุอื่น ต้องมี free text) — รายการเต็มอยู่ใน Appendix B.3 ([ETDA Rec 3-2560 EN v03](https://www.etda.or.th/getattachment/43f4a6d7-946e-4fc3-b5d4-e3c64f9d197a/20250515_ETDA-Rec-3-2560_English-V03.pdf.aspx))
- **[OPINION]** schema: `credit_note.reason_code` (enum ตาม CDNG/CDNS ของ ETDA) + `reason_text` + FK `original_tax_invoice_id` (บังคับ) + snapshot `original_amount`, `corrected_amount`, `difference`, `vat_difference`

### 1.6 ใบแทน (ม.86/12)

- **[FACT]** ผู้ซื้อทำใบกำกับภาษี/ใบเพิ่มหนี้/ใบลดหนี้หาย/ชำรุด → ผู้ออกต้องออก **ใบแทน** ที่มีรายการเหมือนเดิมและมีข้อความว่าเป็น "ใบแทนใบกำกับภาษี/ใบแทนใบเพิ่มหนี้/ใบแทนใบลดหนี้" ของฉบับใด ([legardy ม.86/12](https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14))
- **[OPINION]** ต้องมี action "ออกใบแทน" ที่ re-render PDF เดิม + watermark/ข้อความ "ใบแทน" + log วันที่ออกใบแทน ห้ามแก้ข้อมูลเดิม

### 1.7 เลขที่เอกสารต้องเรียง/ห้ามข้ามเลข?

- **[FACT]** กฎหมายใช้คำว่า "หมายเลขลำดับของใบกำกับภาษี" (ม.86/4(4)) และ ป.86/2542 ข้อ 9(2) ใช้คำว่า "เรียงลำดับเลขที่"; **ไม่พบข้อมูล** บทบัญญัติที่เขียนตรง ๆ ว่า "ห้ามมีเลขที่ข้าม"
- **[FACT]** การยกเลิกและออกใหม่: ต้องเรียกคืนฉบับเดิม ประทับ "ยกเลิก" เก็บไว้กับสำเนา, ฉบับใหม่ต้องมีหมายเหตุอ้างเลขที่/วันที่ฉบับเดิม, ลงหมายเหตุในรายงานภาษีขายของเดือนที่ออกใหม่, **ห้ามนำเลขที่/วันที่ของฉบับเดิมมาใช้ซ้ำ** และต้องออกเรียงลำดับตามที่ออกจริง ([กค 0811/พ.9254](https://rd.go.th/25290.html))
- **[FACT]** พิมพ์รหัสสาขานำหน้าเลขที่ผิดแล้วขีดฆ่าพิมพ์ทับ ไม่ถือเป็นการแก้ไขรายการ ([กค 0811/พ.5045](https://rd.go.th/23994.html)) → ใช้ prefix รหัสสาขานำหน้าเลขที่ได้ในทางปฏิบัติ
- **[FACT]** FlowAccount เองออกแบบให้ลบเอกสารนำเข้าได้ "ทีละใบจากใบล่าสุด เพื่อให้เลขที่เอกสารเรียงต่อกัน" ([FlowAccount import sales](https://flowaccount.com/help-center/category/sales-function/import-ca-guide)) → สะท้อน practice ตลาด
- **[OPINION]** ออกแบบ: number series ต่อ (บริษัท × สาขา × ประเภทเอกสาร × ปี/เดือน) ใช้ DB sequence/lock ขณะ "อนุมัติ/ออก" ไม่ใช่ตอน draft; เอกสารที่ยกเลิกคง record ไว้ (status=cancelled) ไม่ reuse เลข; ไม่อนุญาตลบ record ที่ออกแล้ว (สอดคล้องข้อกำหนด e-Tax ที่ "ห้ามลบ ให้เพิ่มรายการปรับปรุง" — ดูข้อ 2)

### 1.8 ขนส่งในประเทศได้รับยกเว้น VAT กรณีไหน

- **[FACT]** การให้บริการขนส่งในราชอาณาจักร ได้รับยกเว้น VAT ตาม ม.81(1)(ณ) เมื่อเข้าลักษณะ "การรับขน" ตาม ป.พ.พ. ม.608 แม้จะ **จ้างช่วง** หรือคิดค่าบริการตามระยะทาง/มีเงื่อนไขชดใช้ความเสียหาย ก็ยังเป็นขนส่ง ([กค 0702/พ./1209](https://rd.go.th/42084.html), [กค 0706/9881](https://rd.go.th/25565.html), [กค 0702/พ./9043](https://rd.go.th/38096.html))
- **[FACT]** บริษัทรับลากตู้คอนเทนเนอร์ท่าเรือ↔โรงงาน "โดยไม่มีบริการอื่น" = ยกเว้น VAT **ออกใบกำกับภาษีไม่ได้** สำหรับเที่ยวนั้น; แต่ **ลานตู้ ยกตู้ ล้างตู้ เช็คอุณหภูมิ เครนยกตู้เปล่า** = บริการตาม ม.77/1(10) เสีย VAT และต้องนำค่าบริการที่เกี่ยวข้องทั้งหมดรวมเป็นฐานภาษี ([กค 0811/พ.8812](https://rd.go.th/25300.html))
- **[FACT]** กรณีขนส่ง+บริการอื่น "แบบรวมสัญญาเดียว" (เช่น ขนส่ง+บรรจุ+คลัง): ข้อหารือที่พบแยกพิจารณาเป็นรายบริการ ไม่พบคำตัดสินที่เปิดได้ว่าทั้งสัญญาต้องเสีย VAT ทั้งจำนวน → **ไม่พบข้อมูล** ต้องถามนักบัญชี (ดูข้อ 6)
- **[FACT]** ผู้ประกอบการที่ได้รับยกเว้น VAT อาจขอจดทะเบียน VAT ได้หรือไม่ (ม.81/3) — **ไม่พบข้อมูล** ในหน้าที่เปิดได้
- **[OPINION]** data model: `service_item.vat_treatment` ∈ {EXEMPT_TRANSPORT, VAT_7, ZERO_RATED}; เอกสารที่มีเฉพาะ EXEMPT → ออก "ใบแจ้งหนี้/ใบเสร็จรับเงิน" (ไม่มีคำว่าใบกำกับภาษี); ถ้ามีรายการ VAT_7 ปนอยู่ → ออกใบกำกับภาษีที่แสดงรายการยกเว้นแยกบรรทัด (ป.86/2542 ข้อ 4(5)) หรือแยกเป็น 2 เอกสาร (ปลอดภัยกว่า — ให้นักบัญชีเลือก)

---

## 2. e-Tax Invoice & e-Receipt

### 2.1 สองระบบที่สรรพากรมี

| | e-Tax Invoice & e-Receipt | e-Tax Invoice by Email (Time Stamp) |
|---|---|---|
| ผู้มีสิทธิ | **[FACT]** ผู้ประกอบการจดทะเบียน VAT (และผู้ที่อธิบดีประกาศ) ไม่จำกัดรายได้ ต้องมีใบรับรองอิเล็กทรอนิกส์ ([RD Overview PDF](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf)) | **[FACT]** รายได้ **ไม่เกิน 30 ล้านบาท/ปี** ([ETDA](https://etda.or.th/en/Our-Service/Digital-Trusted-services-Infrastructure/TEDA/ETAX.aspx), [ฐานเศรษฐกิจ ก.พ. 2567](https://www.thansettakij.com/business/economy/588566), [FlowAccount](https://flowaccount.com/our-integrations/etax-by-email)) |
| เอกสาร | **[FACT]** ใบกำกับภาษีเต็มรูป (86/4), อย่างย่อ (86/6), ใบเพิ่มหนี้/ลดหนี้ (86/9, 86/10), ใบรับ (105 ทวิ) | **[FACT]** ใบกำกับภาษี ใบเพิ่มหนี้ ใบลดหนี้ ([ETDA](https://etda.or.th/en/Our-Service/Digital-Trusted-services-Infrastructure/TEDA/ETAX.aspx)) |
| รูปแบบ | **[FACT]** XML ตาม **ขมธอ.3-2560** ลงลายมือชื่อดิจิทัล **XAdES**; ส่งมอบลูกค้าได้ทั้ง XML, PDF, PDF/A-3 | **[FACT]** PDF/A-3 (ฝัง XML) ส่งอีเมล, ETDA ประทับ time stamp; ไม่ต้องมี certificate ของตนเอง ([vatupdate booklet 2026](https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/)) |
| ส่งสรรพากร | **[FACT]** Web upload / Host-to-Host / Service Provider **ภายในวันที่ 15 ของเดือนถัดไป** ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf)) | **[FACT]** สำเนาถึงระบบกลางพร้อมตอนส่งอีเมล ([vatupdate](https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/)) |
| ข้อจำกัด | ต้อง audit log, ห้ามลบ record | **[FACT]** รองรับเฉพาะอีเมล Gmail/Google Workspace ที่ลงทะเบียน (ตาม FlowAccount, PEAK) |

- **[FACT]** ธุรกิจต้องเลือกใช้ระบบเดียว ใช้สองระบบพร้อมกันไม่ได้; ใช้ Time Stamp อยู่แล้วแม้รายได้เกิน 30 ล้านยังใช้ต่อได้ ([PEAK FAQ](https://intercom.help/peak/en/articles/8764369-คำถามที-พบบ-อยเกี-ยวกับ-e-tax-invoice-faq012)) — หมายเหตุ: PEAK FAQ มีประโยคว่า "ตั้งแต่ปี 2024 ธุรกิจรายได้เกิน 30 ล้านสมัครได้" ซึ่งขัดกับแหล่งอื่น → ถามนักบัญชี/สรรพากร
- **[FACT]** ระบบ e-Tax **ยังเป็นภาคสมัครใจ** ไม่มี mandate B2B และไม่มีกำหนดบังคับปี 2026/2027 ([vatupdate 2026-07](https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/))

### 2.2 รูปแบบ XML (ETDA ขมธอ.3-2560)

- **[FACT]** อิง **UN/CEFACT Cross Industry Invoice (CII)**; root element `<rsm:CrossIndustryInvoice>` (prefix `rsm`, `ram`); message types: INV, RCT (e-Receipt), TIV (e-Tax Invoice), DCN (Debit/Credit Note), ABB (อย่างย่อ), CLN (Cancellation Note) ([ETDA Rec 3-2560 EN v03](https://www.etda.or.th/getattachment/43f4a6d7-946e-4fc3-b5d4-e3c64f9d197a/20250515_ETDA-Rec-3-2560_English-V03.pdf.aspx))
- **[FACT]** Document type code: **T03** = "Receipt/Tax Invoice" ใช้กับ e-Receipt/e-Tax Invoice/DCN/ABB; อ้างอิงเอกสารอื่นใช้ **388** (tax invoice) และ **T01** (receipt); **380** = e-Invoice ธรรมดา (ไม่ใช่ใบกำกับภาษี)
- **[FACT]** Tax ID scheme: `schemeID="TXID"` = เลข 13 หลัก **ต่อด้วยรหัสสาขา** (สำนักงานใหญ่ = `00000`); บุคคลธรรมดา `NIDN`; ต่างชาติ `CCPT` (passport); ผู้ซื้อไม่ให้เลข `OTHR` ค่า `N/A`
- **[FACT]** ฟิลด์บังคับ (Table 2): Document ID + issue date ทุกชนิด; ชื่อผู้ขายทุกชนิด, Tax ID ผู้ขาย (RCT/TIV/DCN/CLN); ชื่อ+Tax ID ผู้ซื้อ (RCT/TIV/DCN); line: line ID, ชื่อสินค้า, charge amount; line-level tax (TIV/DCN); tax totals + grand total (TIV/DCN/ABB)
- **[FACT]** DCN มี arithmetic rules R1–R3 (ความสัมพันธ์ line total / tax base / grand total / difference)
- **[FACT]** ระบบ RD ตรวจ XML Schema + Schematron, data type, length, certificate status, signature format; ส่งไม่ผ่านต้องแก้แล้วส่งใหม่; มี validation tool ให้ทดสอบ ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf))
- **[FACT]** Upload: XML หรือ ZIP ของ XML ≤ 3 MB ต่อการอัปโหลด; ZIP ก่อนบีบอัด ≤ 15 MB; ใบกำกับภาษี/ใบเพิ่มหนี้/ใบลดหนี้ ต้องส่งแยกชนิดกัน ([Business Plus](https://www.businessplus.co.th/features-c018/e-tax-invoice-receipt-v9244))
- **[OPINION]** สำหรับ TMS: อย่าเขียน XML+XAdES เอง ให้เก็บ data model ให้ map เป็น CII ได้ (document id, date, seller/buyer TXID+branch, lines, tax breakdown, reference doc) แล้วส่งผ่าน service provider API หรือผ่าน FlowAccount/PEAK ที่เชื่อม INET/Leceipt อยู่แล้ว

### 2.3 Digital certificate ต้องมีไหม

- **[FACT]** ระบบ e-Tax Invoice & e-Receipt: ต้องมี **ใบรับรองอิเล็กทรอนิกส์ระดับองค์กร** จาก CA ที่ได้รับการรับรอง (ตัวอย่างในเอกสาร RD: Thai Digital ID, INET; ThaiCA สำหรับยืนยันตัวตน) PKCS#11, key pair เก็บใน **USB Token/HSM** (FIPS 140-2 Level 3+) ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf))
- **[FACT]** **ยกเว้น**: มอบให้ Service Provider ลงนามแทนด้วย certificate ของ SP ได้ (ขึ้นทะเบียนแบบ ข. ไม่ต้องมี certificate เอง) และบนเอกสารต้องมีชื่อ/ที่อยู่/เลขฯ ของ SP ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf))
- **[FACT]** e-Tax by Email ไม่ต้องมี certificate ([vatupdate](https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/))

### 2.4 ขั้นตอนขึ้นทะเบียน (บ.อ.01 / ก.อ.01)

- **[FACT]** e-Tax Invoice & e-Receipt ยื่น **บ.อ.01** 2 แบบ ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf)):
  - ก. มี certificate เอง: ขอ cert → ติดตั้งโปรแกรม Ultimate Sign & Viewer → ต่อ Token/HSM ลงทะเบียน (เลขฯ 13 หลัก, ปริมาณเอกสาร/เดือน, อีเมล) → ยืนยันอีเมล → สร้าง Corporate user → ประกาศชื่อบนเว็บ RD
  - ข. ใช้ Service Provider: กรอกเว็บ+เลือก SP → ยืนยันอีเมล → SP ตอบรับ → ดาวน์โหลดแบบ ลงนามกรรมการ+ตราบริษัท → ยื่นเอกสารภายใน 15 วัน → ได้บัญชี "CA"+เลข 13 หลัก
- **[FACT]** e-Tax by Email ยื่น **ก.อ.01** ต่อ RD, สำนักงานสรรพากรพื้นที่พิจารณา; ลงทะเบียนอีเมล Gmail/G Suite ([PEAK FAQ](https://intercom.help/peak/en/articles/8764369-คำถามที-พบบ-อยเกี-ยวกับ-e-tax-invoice-faq012)); หน้า RD ที่ฐานเศรษฐกิจอ้าง (rd.go.th/27659.html) **เปิดไม่ได้ในเซสชันนี้**
- **[FACT]** ข้อกำหนดระบบของผู้ออก: access control, flowchart ระบบ, audit log, **ห้ามลบ record** ต้องแก้ด้วยการเพิ่มรายการปรับปรุงที่เห็นค่าก่อน/หลัง, log การ decrypt ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf))
- **[FACT]** ส่งมอบลูกค้า: อิเล็กทรอนิกส์ (อีเมล ฯลฯ) หรือพิมพ์กระดาษเมื่อลูกค้าขอ โดยต้องมีข้อความว่าได้ส่งข้อมูลให้ RD ทางอิเล็กทรอนิกส์แล้ว
- **[FACT]** RD มี Web Service `checkRegstration` (JSON, etaxws.rd.go.th) รับเลข 13 หลัก คืนสถานะ e-Tax, วันเริ่ม/สิ้นสุด, ชนิดเอกสาร, ช่องทาง ([ETAX Service](https://rd.go.th/62829.html)) — [OPINION] ใช้ตรวจว่าลูกค้ารับ e-Tax ได้ไหมตอนตั้งค่า contact

### 2.5 Service Provider ที่ได้รับอนุญาต + ค่าใช้จ่าย

- **[FACT]** ETDA ตรวจประเมินระบบของผู้ให้บริการนำส่งข้อมูลตาม **RETS/ขมธอ. 21-2562** ([ETDA](https://www.etda.or.th/en/Our-Service/e-tax-Invoice-Receipt-1.aspx)); RD มีหน้ารายชื่อผู้ให้บริการที่ efiling.rd.go.th และหน้าค้นหาผู้ประกอบการ e-Tax ที่ etax.rd.go.th ([ETAX Service](https://rd.go.th/62829.html)) — **ไม่พบข้อมูล**: หน้ารายชื่อทางการเปิดไม่ได้ในเซสชันนี้
- ชื่อผู้ให้บริการที่ยืนยันจากแหล่งที่เปิดได้:
  - **[FACT]** INET — SP ที่ PEAK และ Zort เชื่อมต่อ; เก็บค่าบริการต่อรายการโดยตรงกับ INET ([PEAK API FAQ](https://intercom.help/peak/en/articles/13176287-คำถามที-พบบ-อย-faq-เชื-อมต-อกับโปรแกรมอื-น-api), [PEAK×INET](https://intercom.help/peak/en/articles/6009284-เชื-อมต-อ-e-tax-invoice-และ-e-receipt-ผ-านผู-ให-บริการ-inet))
  - **[FACT]** Leceipt — เชื่อมกับ PEAK ด้วย token, สร้าง PDF+XML มีลายเซ็นดิจิทัล, ส่งอีเมล/SMS ([PEAK×Leceipt](https://intercom.help/peak/en/articles/6280662-เชื-อมต-อ-e-tax-invoice-และ-e-receipt-ผ-านผู-ให-บริการ-leceipt))
  - **[FACT]** ธนาคารกสิกรไทย — ธนาคารแรกที่ได้ license SP ([posttoday](https://www.posttoday.com/finance-stock/news/621957)); กรุงศรี — ลงนามแทน, เก็บ 5 ปี, มี API ([Krungsri](https://www.krungsri.com/en/business/cash-management/e-tax-invoice-e-receipt)); กรุงไทย — "advanced e-Tax Service Provider" มี portal+API ([InfoQuest](https://www.infoquest.co.th/?p=461060))
  - **[FACT]** vatupdate ระบุ Sovos, EDICOM, Pagero, Comarch, Storecove มี connectivity ([vatupdate](https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/))
- **ค่าใช้จ่าย: ไม่พบข้อมูล** ราคาสาธารณะที่เปิดได้ (หน้า Krungsri, KTB, Leceipt, PEAK ไม่ระบุราคา); Business Plus ระบุเพียงว่า "ค่าบริการ SP คิดแยกจากราคาซอฟต์แวร์" ([Business Plus](https://www.businessplus.co.th/features-c018/e-tax-invoice-receipt-v9244))
- **[FACT]** มาตรการภาษี: ครม. 16 มิ.ย. 2569 ต่ออายุหักรายจ่าย **200%** สำหรับลงทุน/ค่าบริการ e-Tax Invoice & e-Receipt และ e-Withholding Tax และค่าธรรมเนียม ETDA ตรวจประเมิน SP สำหรับ 1 ม.ค. 2569 – 31 ธ.ค. 2570 ([The Standard](https://thestandard.co/cabinet-extend-tax-measures-e-withholding/)) — vatupdate ระบุว่ายังรอออกกฎหมายอย่างเป็นทางการ ณ ก.ค. 2569

---

## 3. หัก ณ ที่จ่าย (WHT)

### 3.1 อัตราและเงื่อนไข

- **[FACT]** คำสั่ง **ท.ป.104/2544** (แก้ ท.ป.4/2528 มีผลตั้งแต่ 15 ก.ย. 2544) ([rd.go.th/2690](https://rd.go.th/2690.html)):
  - **ข้อ 12/4 ค่าขนส่ง → 1.0%** ยกเว้น "ค่าโดยสารสำหรับการขนส่งสาธารณะ" (นิยาม: "การรับส่งผู้โดยสารเป็นการทั่วไปเป็นปกติธุระ")
  - **ข้อ 12/1 ค่าบริการ → 3.0%** (นิยามบริการ: "การกระทำใด ๆ อันอาจหาประโยชน์อันมีมูลค่าซึ่งมิใช่การขายสินค้า") ยกเว้นโรงแรม ภัตตาคาร เบี้ยประกันชีวิต
  - **ข้อ 12/5 ขั้นต่ำ**: "ต้องมีจำนวนตามสัญญารายหนึ่ง ๆ มีจำนวนตั้งแต่หนึ่งพันบาทขึ้นไป" — วัดต่อ **สัญญา** แม้แบ่งจ่ายงวดละ <1,000 ก็ยังต้องหัก
  - ผู้มีหน้าที่หัก = บริษัท/ห้างหุ้นส่วน/นิติบุคคลอื่นที่จ่ายเงินได้ (ข้อ 12/1, 12/4)
- **[FACT]** ค่าจ้างทำของ 3% (ข้อ 8 ท.ป.4/2528) — หน้าที่เปิดได้อ้างถึงแต่ไม่แสดงข้อความ → **ไม่พบข้อมูล** ตัวบทข้อ 8 ที่เปิดได้
- **[FACT]** ค่าจ้างรถร่วม/ผู้รับขนช่วง: บริษัทขนส่ง ท. รับงานจากลูกค้าแล้วจ้าง หจก. ก. ขนแทน → ลูกค้าหัก ท. 1% และ **ท. หัก ก. 1%** เพราะเป็นการรับขนหลายทอด (ป.พ.พ. ม.618) เข้าข้อ 12/4 ([กค 0706/10578](https://rd.go.th/36191.html))
- **[FACT]** ค่าขนส่งทางเรือ: ค่าระวาง+ค่าตู้ที่อยู่ใน freight invoice = ค่าขนส่ง 1%; **Handling charge ที่แยกรายการ = ค่าบริการ 3%** ([กค 0811/11620](https://rd.go.th/25349.html))
- **[OPINION]** data model: `wht_rate` ต่อบรรทัด/ต่อเอกสาร ไม่ใช่ต่อคู่ค้า เพราะเอกสารเดียวอาจมีค่าขนส่ง 1% + ค่าบริการ 3% (ยกขน, รอคิว, ค่าบริหาร); ส่วน "ค่าขนส่ง+ค่าน้ำมัน/ค่าทางด่วน" ที่รวมในค่าระวาง — **ไม่พบข้อมูล** ให้ถามนักบัญชี
- **[FACT]** ภ.ง.ด.3 (ผู้รับเป็นบุคคลธรรมดา เช่น รถร่วมบุคคล) / ภ.ง.ด.53 (ผู้รับเป็นนิติบุคคล) — กำหนดยื่นกระดาษ **วันที่ 7** ของเดือนถัดไป, ยื่นอินเทอร์เน็ตขยายถึง **วันที่ 15** (+8 วัน); ภ.พ.30 กระดาษ **วันที่ 15**, ออนไลน์ถึง 26 ต.ค. ในปฏิทินเดือน ต.ค. 2569 ([ปฏิทินภาษีอากร RD](https://rd.go.th/62348.html))

### 3.2 หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)

- **[FACT]** ประกาศอธิบดีฯ เกี่ยวกับภาษีเงินได้ **(ฉบับที่ 100)** แก้ฉบับที่ 62: ต้องทำ **2 ฉบับ** ข้อความตรงกัน — ฉบับ 1 "สำหรับผู้ถูกหักภาษี ณ ที่จ่าย ใช้แนบพร้อมกับแบบแสดงรายการ", ฉบับ 2 "...เก็บไว้เป็นหลักฐาน"; ผู้ออกเก็บสำเนาคู่ฉบับไว้ออก **ใบแทน** (ถ่ายเอกสาร+คำว่า "ใบแทน" ด้านบน+ลงชื่อรับรอง); ภาษาไทยหรืออังกฤษ (ภาษาอื่นต้องมีคำแปล); เลขไทย/อารบิกได้; **ต้องมีหมายเลขลำดับของหนังสือ** และเลขเล่ม (ถ้าทำเป็นเล่ม); ลงชื่อด้วยตรายางหรือ **พิมพ์ลายมือชื่อสแกนจากคอมพิวเตอร์ได้** ([rd.go.th/2914](https://rd.go.th/2914.html))
- **[FACT]** รายการขั้นต่ำ = ตามแบบท้ายประกาศฉบับที่ 62 (15 มี.ค. 2539) — ตัวแบบไม่อยู่ในหน้าที่เปิดได้ → **ไม่พบข้อมูล** รายการฟิลด์ทางการแบบเปิดได้; ให้ใช้แบบฟอร์มมาตรฐานของ RD เป็น template โดยตรง
- **[FACT]** ออก 50 ทวิ **เป็นข้อมูลอิเล็กทรอนิกส์ได้** ถ้ามีรายการครบตามแบบ, ใช้วิธีที่เชื่อถือได้ตามกฎหมายธุรกรรมอิเล็กทรอนิกส์, จัดเก็บตาม **ป.121/2545 ข้อ 4–8**, และ **แจ้งอธิบดีด้วยแบบ ภ.อ.11**; ส่งทางอิเล็กทรอนิกส์ถึงผู้ถูกหักได้ ([กค 0702/1176](https://rd.go.th/52520.html))
- **[OPINION]** TMS ควรออก 50 ทวิ ให้รถร่วม (ฝั่งจ่าย) และ **รับ/บันทึก** 50 ทวิ จากลูกค้า (ฝั่งรับ) เพื่อกระทบยอดรับเงินสุทธิ 99%

### 3.3 e-Withholding Tax

- **[FACT]** กฎกระทรวง ฉบับที่ 389 ลดอัตราเป็น **1%** สำหรับเงินได้ที่จ่ายผ่าน e-Withholding Tax ช่วง 1 ม.ค. 2566 – 31 ธ.ค. 2568 ครอบคลุม 40(2)(3)(5)(6)(7)(8) รวมค่าจ้างทำของ/บริการ ([Forvis Mazars](https://forvismazars.com/th/en/insights/doing-business-in-thailand/tax/extension-withholding-tax-reduction))
- **[FACT]** ครม. 16 มิ.ย. 2569 ต่ออายุอัตรา 1% ผ่าน e-WHT ถึง **31 ธ.ค. 2570** (ค่าขนส่งอัตราปกติ 1% อยู่แล้ว จึงไม่ได้ลด; ที่ลดคือ 2%/3%/5% → 1%) ([The Standard](https://thestandard.co/cabinet-extend-tax-measures-e-withholding/))
- **[FACT]** ยื่น ภ.ง.ด.3/53 ออนไลน์แบบ bulk: โปรแกรมบัญชี export **.txt** → นำเข้าโปรแกรม **RD Prep** (map ฟิลด์แบบ drag) → ได้ไฟล์ **.rdx** → อัปโหลด e-Filing; ข้อควรระวัง: คำนำหน้าชื่อบุคคลต้องเว้นวรรคก่อนชื่อ, ที่อยู่ >100 ตัวอักษรต้องแยกช่อง ([FlowAccount RD Prep](https://flowaccount.com/faq/knowledge-base/%E0%B8%A0%E0%B8%B2%E0%B8%A9%E0%B8%B5-%E0%B8%AB%E0%B8%B1%E0%B8%81-%E0%B8%93-%E0%B8%97%E0%B8%B5%E0%B9%88%E0%B8%88%E0%B9%88%E0%B8%B2%E0%B8%A2%E0%B8%AD%E0%B8%AD%E0%B8%99%E0%B9%84%E0%B8%A5%E0%B8%99/))
- **ไม่พบข้อมูล**: spec คอลัมน์/encoding ของ .txt สำหรับ RD Prep แบบเปิดได้ (RD Prep รับ delimited text แล้ว map เอง จึงยืดหยุ่น) — [OPINION] export CSV/pipe-delimited UTF-8 ที่มี: เลขฯผู้ถูกหัก 13 หลัก, สาขา, คำนำหน้า, ชื่อ, นามสกุล/ชื่อนิติบุคคล, ที่อยู่, วันที่จ่าย, ประเภทเงินได้, อัตรา, จำนวนเงิน, ภาษีที่หัก, เงื่อนไขการหัก (1 หัก ณ ที่จ่าย/2 ออกให้ตลอดไป/3 ออกให้ครั้งเดียว) ก็น่าจะ map ได้ — ยืนยันกับนักบัญชี

---

## 4. รูปแบบไฟล์ import / API ของโปรแกรมบัญชีไทย

| โปรแกรม | API สาธารณะ | ไฟล์ import | หมายเหตุ |
|---|---|---|---|
| **FlowAccount** | **[FACT]** มี Open API (OAuth2 client_credentials) | **[FACT]** .xlsx/.xls/.csv (Cash Invoice เท่านั้น), Google Sheets add-on (ผู้ติดต่อ/สินค้า) | ต้องแพ็กเกจ Pro Business สำหรับ production API |
| **PEAK** | **[FACT]** มี API (Client-Token + User-Token + HMAC) | **[FACT]** .xlsx template สำหรับใบแจ้งหนี้ | ต้อง Pro Plus ขึ้นไป |
| **Express** | **ไม่พบข้อมูล** API สาธารณะ | **ไม่พบข้อมูล** เอกสารทางการเรื่อง format import | ดูหมายเหตุ 4.3 |
| **SAP Business One** | **[FACT]** Service Layer (OData REST) + DI API (.NET) | — | ต้องเข้าถึง server ของลูกค้า |
| **Xero** | **[FACT]** มี API (ผ่าน app ThaiTax เพิ่ม Thai VAT/WHT) | — | ไม่มี Thai localization ในตัว |
| **QuickBooks** | — | — | **ไม่พบข้อมูล** การรองรับไทย |

### 4.1 FlowAccount Open API

- **[FACT]** Production `https://openapi.flowaccount.com/v1`, Sandbox `https://openapi.flowaccount.com/test`; token endpoint `{base}/token`, grant `client_credentials`, scope `flowaccount-api`; client_id/secret แยก sandbox/production ([FlowAccount open-api MCP README](https://raw.githubusercontent.com/flowaccount/open-api/master/libs/api-mcp/README.md))
- **[FACT]** resources ที่ยืนยัน: tax invoices (list/get/post/put), receipts, expenses, contacts, product masters, company info, chart of accounts, bank accounts; list params `currentPage, pageSize, searchString, startDate, endDate (YYYY-MM-DD), month, year, range`; MCP เผย 34 GET tools / 166 tools รวม write ([README](https://raw.githubusercontent.com/flowaccount/open-api/master/libs/api-mcp/README.md))
- **[FACT]** หน้า developers ระบุว่า API สร้าง/แชร์ใบเสนอราคา **ใบวางบิล ใบกำกับภาษี ใบเสร็จ** ใบสั่งซื้อ, เพิ่มสินค้า/ผู้ติดต่อ, อัปเดตสถานะ (approved/paid), เก็บไฟล์; โควตา **5,000 เอกสาร/เดือน** เกินต้องติดต่อฝ่ายขาย; credential ดึงจากเมนู My Company; ต้องแพ็กเกจ **Pro Business**; sandbox ฟรี ([flowaccount.com/developers](https://flowaccount.com/developers))
- **ไม่พบข้อมูล** (เปิดไม่ได้): spec เต็มที่ developers.flowaccount.com/swagger.yml และ /api-reference → ต้องเปิดจากเครื่อง dev เอง; rate limit ไม่ระบุ — **[อัปเดต 29 พ.ย. 2569]** swagger.yml เปิดได้แล้ว ดู §4.1.1 (rate limit ยังไม่ระบุ)
- **[FACT]** Import ไฟล์: Sales Documents → Cash Invoice → Import Sales; .xlsx/.xls/.csv ≤ 5 MB; บังคับคอลัมน์ "วันที่เอกสาร" และ "ราคาต่อหน่วย" (เลือก incl/excl VAT); optional ชื่อสินค้า/ลูกค้า/ช่องทางชำระ; สร้างเป็น **เอกสารขายเงินสด (CA)** เท่านั้น; ต้องแพ็กเกจ Standard+ ([import-ca-guide](https://flowaccount.com/help-center/category/sales-function/import-ca-guide)); template สำเร็จรูปสำหรับ Wongnai/Ocha/Grab/LINE MAN/LINE Shopping ([batch-import-template](https://flowaccount.com/help-center/category/other-platform/batch-import-template))
- **[FACT]** ผู้ติดต่อ/สินค้า นำเข้าผ่าน Google Sheets + FlowAccount Sheet Add-on ([migrate blog](https://flowaccount.com/blog/migrate-offline-to-online-accounting/))
- **[OPINION]** เส้นทางที่แนะนำ: ใช้ Open API สร้าง Tax Invoice/Receipt ตรง ๆ (ไม่ใช้ไฟล์ เพราะไฟล์รองรับแค่ Cash Invoice); fallback = CSV ตาม template import sales

#### 4.1.1 FlowAccount API ที่ใช้ (จากเอกสารสาธารณะ 29 พ.ย. 2569)

> อ่าน 29 พ.ย. 2569 สำหรับ P1-ST5-T02 (adapter `apps/api/src/erp-adapters/flowaccount/` + mock `packages/mock-flowaccount`) ·
> **ยังไม่ได้ทดสอบกับ sandbox จริง (X-02)** · หัวข้อ "ไม่พบข้อมูล" ข้างบนแก้แล้ว: swagger.yml เปิดได้จากเครื่อง dev

ที่มา:
- **[SPEC]** https://developers.flowaccount.com/swagger.yml — OpenAPI 3.0.2 "FlowAccount Open API" (ไฟล์ที่หน้า https://developers.flowaccount.com/api-reference ใช้ — หน้านั้นเป็น JS อ่านตรงไม่ได้) ·
  สำเนาใน repo ทางการ https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/spec/openapi.yaml (commit `18d382ba`, 12 ต.ค. 2569) — path และ schema ที่ใช้ด้านล่าง**ตรงกันทั้งสองฉบับ** (เทียบ 29 พ.ย. 2569)
- **[MCP]** https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/src/server.py `ClientCredentialsAuth` — client ทางการของ FlowAccount
- **[README]** https://github.com/flowaccount/open-api/blob/main/libs/api-mcp/README.md §Credentials, §How it works
- **[DEV]** https://flowaccount.com/developers §รายละเอียดแพ็กเกจ, §ทดสอบใน Sandbox

| เรื่อง | ข้อเท็จจริง | ที่มา |
|---|---|---|
| base URL | **[FACT]** production `https://openapi.flowaccount.com/v1` · sandbox `https://openapi.flowaccount.com/test` (`/v1` = stage ของ API Gateway ไปที่ v3) | SPEC `servers` · README §How it works |
| credential | **[FACT]** `client_id`/`client_secret` แยก production / sandbox · เอาจากเมนู My Company · sandbox ฟรี · ใช้จริงต้องแพ็กเกจ **Pro Business** · โควตา 5,000 เอกสาร/เดือน | README §Credentials · DEV |
| ขอ token | **[FACT]** `POST {base}/token` header `Content-Type: application/x-www-form-urlencoded` · form `grant_type=client_credentials`, `scope=flowaccount-api`, `client_id`, `client_secret` (SPEC มีช่อง `guid` — client ทางการไม่ส่ง) | SPEC `/token` · README "Auth" · MCP |
| คำตอบ token | **[FACT]** `AuthenResponse {access_token, expires_in, token_type, refresh_token, error}` · **client ผิด = HTTP 200 + `{"error":"invalid_client"}`** · ไม่มี `expires_in` = ถือ 3600 วิ · ใช้ถึงก่อนหมด 60 วิ · ได้ 401 = ขอ token ใหม่แล้วลองซ้ำครั้งเดียว | SPEC `AuthenResponse` · MCP `_store`, `async_auth_flow` |
| เรียก API | **[FACT]** header `Authorization: Bearer <access_token>` ทุก endpoint · ซองคำตอบ `{status, message, code, data}` | SPEC parameter `Authorization`, `*Response` schemas |
| healthCheck | **[FACT]** `GET /company/info` → `CompanyInfoResponse` (ช่อง `compnayName` สะกดตาม SPEC) | SPEC tag Business Infomation |
| ผู้ติดต่อ | **[FACT]** `GET /contacts` (`currentPage`, `pageSize`, `sortBy`, `filter`, `searchString` = "contact name or code") · `POST /contacts` · `GET/PUT/DELETE /contacts/{id}` · `Contact`: บังคับ `contactGroup` (1 บุคคล / 3 นิติบุคคล), `contactType` (3 ลูกค้า / 5 ผู้จำหน่าย / 7 ทั้งสอง), `contactName` · มี `contactTaxId`, `contactBranchCode`, `contactBranch` (ค่าเริ่ม "สำนักงานใหญ่"), `contactAddress`, `contactZipCode` | SPEC tag Contacts, schema `Contact` |
| สินค้า/บริการ | **[FACT]** `GET /product-masters` → `ListOfProductMasterResponse` (`data.total`, `data.list[].{id,type,name,code,productLists[].{id,unitName,isMainProduct}}`) · บรรทัดเอกสารอ้าง `ProductItem.id` = **`productLists[].id`** | SPEC tag Product Master, `ProductItem.id` |

**[UNVERIFIED — รอ sandbox X-02]** (ทำไว้เป็นค่าคงที่ที่มีป้ายใน `flowaccount-api.ts` — แก้จุดเดียวเมื่อได้ sandbox):
1. รูปคำตอบเมื่อ **แพ็กเกจไม่รองรับ API** — เอกสารไม่มีรหัส/ข้อความ · ระหว่างรอ: HTTP 403 หรือข้อความที่มีคำว่า package/plan/Pro Business/แพ็กเกจ/upgrade = `plan_unsupported` (R-18)
2. `searchString` ของ `/contacts` ค้นเลขผู้เสียภาษีได้ไหม — เอกสารบอกแค่ชื่อ/รหัส และ **SPEC ประกาศ `searchString` ของ /contacts เป็น `type: integer`** (ของ /product-masters เป็น string) จึงไม่ยืนยันว่าส่งสตริง (เลขภาษีขึ้นต้น 0 / ชื่อ) ได้ · adapter ลองค้นก่อน ถ้าไม่พบ**หรือถูกปฏิเสธ** (4xx ที่ไม่ใช่เรื่องสิทธิ์) ไล่ทุกหน้า (≤ 100 หน้า) — ถูกต้องทุกกรณี
3. คำตอบของ `POST /contacts` / `PUT /contacts/{id}` — SPEC ให้ `ContactResponse` (`data.list`) · adapter อ่าน `data.list[0].id` หรือ `data.id`
4. `PUT /contacts/{id}` แทนทั้งรายการหรือแก้บางช่อง — adapter ส่ง body เต็มของรายเดิม (ปลอดภัยทั้งสองแบบ)
5. `contactCode` — SPEC ประกาศ `integer` แต่ตัวอย่างเป็น `"C0001"` (ขัดกันเอง) · adapter ไม่ส่ง (ให้ FlowAccount ออกเอง — ยังไม่ยืนยันว่าออกให้)
6. เพดาน `pageSize` — SPEC ไม่ระบุ (ค่าเริ่ม 20) · adapter ขอ 100 และ**ไม่ถือหน้าสั้นเป็นหน้าสุดท้าย**เมื่อมี `total` (อ่านจนครบ `total` หรือหน้าว่าง)
7. HTTP 2xx + `status:false` = ถูกปฏิเสธ · rate limit (SPEC/DEV ไม่ระบุ — 429 ถือเป็น TRANSIENT ตามตารางกลาง)

### 4.2 PEAK

- **[FACT]** API ต้อง **Pro Plus** ขึ้นไป (ไม่ระบุค่า API แยก), สมัครผ่านฟอร์ม ติดต่อกลับใน 3 วันทำการ; e-Tax ผ่าน INET ต้อง Pro Plus, ผ่าน Time Stamp ใช้ได้ตั้งแต่ Basic ([PEAK API FAQ](https://intercom.help/peak/en/articles/13176287-คำถามที-พบบ-อย-faq-เชื-อมต-อกับโปรแกรมอื-น-api))
- **[FACT]** Base `https://api.peakaccount.com/api/v1/...` (เช่น `POST /Contacts`); headers บังคับ: `Time-Stamp` (yyyyMMddHHmmss), `Time-Signature` (HMAC-SHA1 ของ Time-Stamp โดยใช้ connectId เป็น key), `User-Token`, `Client-Token`; resource groups: ClientToken, Contacts, Products, Services, PaymentMethods, Quotations, **Invoices, Receipts, CreditNotes, BillingNotes**, PurchaseOrders, Expenses, DailyJournals, FileVault, Webhooks ฯลฯ; **ไม่มี resource "TaxInvoice" แยก** — การส่ง e-Tax เป็น action ใต้ Invoices/Receipts/CreditNotes ([PEAK dev: contacts](https://developers.peakaccount.com/reference/contacts), [legacy/current support](https://developers.peakaccount.com/reference/legacy-and-current-api-support))
- **[FACT]** User Token ขอผ่าน Application Code จากที่ปรึกษา PEAK → ตั้งค่า → เชื่อมต่อแอปพลิเคชันของคุณ ([PEAK user token](https://intercom.help/peak/en/articles/10078711-ขอ-user-token-สำหรับเชื-อมต-อแอปพลิเคชันของคุณ-api-own-use))
- **[FACT]** Import ใบแจ้งหนี้: template **.xlsx** ดาวน์โหลดจากหน้า "นำเข้าเอกสาร"; คอลัมน์บังคับ B วันที่เอกสาร, C–E คู่ค้า, I สินค้า/บริการ, K คำอธิบาย; จำนวน/ราคา/ส่วนลด ≤ 4 ทศนิยม; คำอธิบาย ≤ 1,000 ตัวอักษร ([PEAK NR037](https://intercom.help/peak/en/articles/4624432-การนำเข-าเอกสารใบแจ-งหนี-nr037-import-invoice))
- **[FACT]** PEAK ทำ text file ภ.ง.ด.3/53 สำหรับ RD Prep ได้ ([PEAK Tax](https://intercom.help/peak/en/articles/13457172-เตรียมข-อมูลพิมพ-text-file-ภ-ง-ด-3-ภ-ง-ด-53-ใน-peak-tax))

#### 4.2.1 PEAK API ที่ใช้ (จากเอกสารสาธารณะ 29 พ.ย. 2569) — P1-ST5-T07

อ่านจาก developers.peakaccount.com (ทุกหน้ามีไฟล์ `.md` ที่ฝัง OpenAPI 3.0.1 "PeakAPIs.Core" — ดึงด้วย `https://developers.peakaccount.com/reference/<slug>.md`, ดัชนี `https://developers.peakaccount.com/llms.txt`) · ยังไม่มีระบบทดสอบ UAT จริง (X-03) · โค้ดอ้างที่มาเดียวกันใน `apps/api/src/erp-adapters/peak/peak-api.ts`

- **[FACT]** Base URL: Production `https://api.peakaccount.com/api/v1` · UAT `https://peakengineapidev.azurewebsites.net` (+ `/api/v1`) — `servers` ใน OpenAPI ของทุก endpoint และ [Implementation & Go-Live Guide §Production Endpoint, §Environment Comparison](https://developers.peakaccount.com/reference/peak-api-implementation-go-live-guide) (ตาราง Environment Comparison เขียน UAT เป็น `http://` — ขัดกับ `servers` ที่เป็น https); "ห้ามใช้ UAT Credential กับ Production URL และห้ามใช้ Production Credential กับ UAT URL"; UAT ฟรี 3 เดือน, เวลาทำการ UAT จ.–ศ. 08:00–22:00 น.
- **[FACT]** Header ทุก endpoint: `Time-Stamp` (yyyyMMddHHmmss), `Time-Signature` ("HMAC-SHA1 encrypted Time-Stamp where Secret Key is connectId"), `User-Token`, `Client-Token` — `POST /api/v1/ClientToken` ใช้แค่ 2 ตัวแรก ([Create Client Token](https://developers.peakaccount.com/reference/post_api-v1-clienttoken) parameters)
- **[FACT]** Time-Stamp "ต้องเป็น UTC +0 เท่านั้น" ตัวอย่าง `20160830072630` · `Time-Signature = HMAC-SHA1(Time-Stamp, connectId)` ตัวอย่าง "Time-Stamp: 20160830072630 · Secret Key: connectId · Algorithm: HMAC-SHA1" — **เอกสารไม่แสดงค่าผลลัพธ์และไม่ระบุรูปแบบ (hex/base64)** ([Client Token Guide §รูปแบบ Time-Stamp, §วิธีสร้าง Time-Signature](https://developers.peakaccount.com/reference/peak-api-client-token-guide)) → **[UNVERIFIED — รอ X-03]** ใช้ hex ตัวพิมพ์เล็ก (ค่าเริ่มของ CryptoJS ที่ Postman pre-request script ใช้; client สาธารณะบน GitHub หลายตัวใช้ hex — ไม่ใช่เอกสารของ PEAK) · ค่าของตัวอย่างในเอกสารเมื่อใช้ key ตามตัวอักษร `connectId` = `596133551bfea801f965f674d0b710f7fbcdbb94` (คำนวณด้วย openssl — unit test)
- **[FACT]** Client Token: ขอด้วย `connectId` + รหัสผ่านที่ PEAK ส่งให้ทางอีเมล; "มีอายุ 24 ชั่วโมง"; 1 token ต่อ Client User ใช้ได้ทุกกิจการ; ควร cache และไม่ขอใหม่ทุกคำขอ; rate limit 10 คำขอ/นาที (ต่อ IP — [Rate Limiting §Limit Summary](https://developers.peakaccount.com/reference/copy-of-api-rate-limiting-concurrency-control)) ([Client Token Guide](https://developers.peakaccount.com/reference/peak-api-client-token-guide)) · body ตาม OpenAPI `{"PeakClientToken": {"connectId", "connectKey"}}` (`connectKey` = "Password generated by PEAK", `additionalProperties: false`) — Guide §Request Body เรียกช่องเดียวกันว่า `password` → **[UNVERIFIED]** ใช้ `connectKey` ตาม schema
- **[FACT]** คำตอบผิดเป็น **HTTP 200 + `resCode` ในซอง**: ClientToken `600` "API Client Token Validate User Failed." / "TimeSignature Unauthorized", `400` "Bad Json Request : Missing API Validate Data. (timeStamp)", `500` "PEAK internal server error … CorrelationId"; สำเร็จ = HTTP 200 + มี `token` + `resCode` "200" ([Create Client Token](https://developers.peakaccount.com/reference/post_api-v1-clienttoken) examples, [Client Token Guide §วิธีตรวจสอบ](https://developers.peakaccount.com/reference/peak-api-client-token-guide)) · Edit Contact ไม่พบ = รายการ `resCode` "311" "Contact not found." ([Edit Contact](https://developers.peakaccount.com/reference/post_api-v1-contacts-edit)) · Create Contact ข้อมูลไม่ครบ = ซอง "200" แต่รายการ `resCode` "400" ([Create Contact](https://developers.peakaccount.com/reference/post_api-v1-contacts)) · เกิน rate/concurrency = **HTTP 429** `{error: "RATE_LIMITED", type, policy, retryAfterSeconds}`; concurrency ต่อ User Token GET 20 / POST 10 ([Rate Limiting](https://developers.peakaccount.com/reference/copy-of-api-rate-limiting-concurrency-control)) · ควรบันทึก `resCode`, `resDesc` (Go-Live §Technical Essentials)
- **[FACT]** User Token ผูก "กิจการ + Client User + User ในกิจการ" — Client User สร้าง Application Code ให้กิจการ → ผู้ใช้กรอกในโปรแกรม PEAK หน้าตั้งค่าเชื่อมต่อแอปพลิเคชันภายนอก → ยืนยัน → ได้ User Token ([User Token Guide](https://developers.peakaccount.com/reference/peak-api-user-token-guide))
- **[FACT]** `GET /api/v1/User` → `PeakUser.userMerchant {user{email, firstName, lastName}, merchant{name, type, package (เช่น "ProPlus"), expiredDateTime}, isUserTokenEnable}` ([Get User](https://developers.peakaccount.com/reference/get_api-v1-user)) — ใช้เป็น healthCheck · การนับรายการคิดเงิน "Only successful POST Create calls are counted" — ClientToken / GET / สร้างผู้ติดต่อ ไม่นับ ([Transaction Counting](https://developers.peakaccount.com/reference/peak-api-transaction-counting))
- **[FACT]** ผู้ติดต่อ: `GET /api/v1/Contacts` query `taxId`, `branchCode` ("used together with taxId"), `id`, `code`, `limit`, `page` ([Get Contact](https://developers.peakaccount.com/reference/get_api-v1-contacts)) · `GET /api/v1/Contacts/list` query `status`, `groupId`, `searchText`, `limit`, `page` ("each page will show 10 entries") ([Get Contact List](https://developers.peakaccount.com/reference/get_api-v1-contacts-list)) · ตัวอย่าง "not found" ของทั้งสองตอบ `contacts: []` แต่ `totalContact: 3627` → **`totalContact` เป็นจำนวนทั้งหมด ไม่ใช่จำนวนที่กรอง** · Get List สูงสุด 100 รายการต่อคำขอ ([changelog 23/07/2025](https://developers.peakaccount.com/changelog/api-get-list-limit-update)) · สร้างได้ ≤ 100 รายต่อคำขอ ([Data Limits](https://developers.peakaccount.com/reference/peak-api-data-limits-per-request))
- **[FACT]** `POST /api/v1/Contacts` body `{"PeakContacts": {"contacts": [{name, type, prefixNameType, taxNumber, branchCode ("5-digit"), address, postCode, …, code, contactFinanceType}]}}` — บังคับ `name` + `type`; `type` 5 (บุคคลธรรมดา) บังคับ `prefixNameType` ([Create Contact](https://developers.peakaccount.com/reference/post_api-v1-contacts)) · `POST /api/v1/Contacts/edit` body `{"PeakContacts": {id | code, contacts: {...}}}` ([Edit Contact](https://developers.peakaccount.com/reference/post_api-v1-contacts-edit)) · ContactType 1 หจก. · 2 บริษัทจำกัด · 3 มหาชน · 4 ร้านค้า · 5 บุคคลธรรมดา · 6 คณะบุคคล · 7 อื่นๆ · 8 ห้างหุ้นส่วนสามัญ · 9 มูลนิธิ · 10 สมาคม · 11 กิจการร่วมค้า; PrefixNameType 0 ไม่มี … 5 อื่นๆ ([Numeric Code: Contacts](https://developers.peakaccount.com/reference/contact-numeric)) · `contactFinanceType` enum 0/1/2 "revenue documents, expense documents, or both" — ตัวอย่าง: ลูกค้า 1, ผู้จำหน่าย 2, รายที่มีทั้ง sellAccount + purchaseAccount 0 → **[UNVERIFIED]** 0 = ทั้งสองฝั่ง (หน้า Numeric Code ไม่มีตาราง)
- **[FACT]** สินค้า/บริการ: `GET /api/v1/Products/list` → `PeakProducts.products[] {id, code, name, type}` + `totalProduct` ([Get Product List](https://developers.peakaccount.com/reference/get_api-v1-products-list)) · `GET /api/v1/Services/list` → `PeakServices.services[]` + `totalService` ([Get Service List](https://developers.peakaccount.com/reference/get_api-v1-services-list)) · บรรทัดใบแจ้งหนี้อ้าง `productId` **หรือ** `productCode` ([Create Invoice](https://developers.peakaccount.com/reference/post_api-v1-invoices)) → ผังรหัส ITEM ของ TMS ใช้ `code`
- **[FACT]** ชื่อ key ของซองในตัวอย่างเป็น PascalCase (`PeakContacts`) แต่ schema เป็น camelCase (`peakContacts`) — adapter อ่านแบบไม่สนตัวพิมพ์ ส่งแบบ PascalCase ตามตัวอย่าง
- **[OPEN — X-03]** รายการที่ต้องยืนยันกับ UAT: (1) รูปแบบผลลัพธ์ HMAC (hex/base64) และช่วงเวลาที่ยอมให้ Time-Stamp คลาด (2) UAT รับ https หรือไม่ (3) `connectKey` vs `password` ใน body (4) คำตอบเมื่อ Client Token หมดอายุ / User-Token ผิด ตอนเรียก endpoint อื่น (HTTP 401? resCode 600?) (5) รูปคำตอบเมื่อแพ็กเกจไม่รองรับ API (6) `contactFinanceType` 0 = ทั้งสองฝั่ง (7) `/Contacts/edit` แทนทั้งรายการหรือแก้บางช่อง และ `GET /Contacts?id=` คืนครบทุกช่องที่ edit รับไหม (เช่น `bankAccount`) — adapter อ่านรายการเต็มก่อนแก้ทุกครั้ง (8) `GET /Contacts?taxId=` ต้องส่ง `branchCode` คู่ไหม และ `/Contacts/list` ค่าเริ่มของ `status` รวมผู้ติดต่อที่เก็บถาวรไหม (9) `limit` สูงสุดจริงของแต่ละ endpoint (10) โมเดลบัญชี: Innovera เป็น Client User คนเดียว (ลูกค้าให้แค่ User Token) หรือแต่ละลูกค้ามี connectId/connectKey ของตัวเอง (API Own Use) — ปัจจุบันเก็บทั้งสามค่าต่อ connector (11) ขอ Client Token ใหม่แล้ว token เดิมยังใช้ได้ไหม (หลาย worker ถือ cache แยก) (12) คำตอบ 429 มี header `Retry-After` ไหม (adapter อ่าน `retryAfterSeconds` จาก body ใส่ในข้อความ — core ยังไม่มีช่องรับ retry-after ใช้ backoff ของตัวเอง) (13) ตัวอย่างของ `/Contacts/list` ไม่มี `name`/`code` — ถ้าของจริงไม่คืนชื่อ การจับคู่ด้วยชื่อ (คู่ค้าไม่มีเลขภาษี) ต้องเปลี่ยนไปใช้ `GET /Contacts?id=` ต่อราย

### 4.3 Express

- **ไม่พบข้อมูล** ที่เปิดได้: กระทู้ชุมชน Express เรื่อง "การ import ข้อมูลใบแจ้งหนี้" (esg.co.th/phpBB3/viewtopic.php?t=5772) และ "อยาก Import ข้อมูลจาก Excel เข้า Express" (t=6937) **เปิดไม่ได้ในเซสชันนี้** (client error); พบเพียงชื่อผลการค้นหาที่บ่งว่ามีเครื่องมือ third-party "X Import" (amaccsv.com) สำหรับนำเข้า Excel → Express แต่หน้าเปิดไม่ได้
- **[OPINION]** จากประสบการณ์ตลาด Express เป็น desktop (DBF/ไฟล์ท้องถิ่น) ไม่มี REST API; ทาง integration ที่เป็นไปได้คือ (1) export CSV/Excel ให้นักบัญชีคีย์/ใช้ utility นำเข้า (2) third-party import tool — ต้องยืนยันกับผู้ขาย Express (ESG) โดยตรง **ก่อนโฆษณาว่า "export เข้า Express ได้"**

### 4.4 SAP Business One

- **[FACT]** Service Layer = OData REST; `POST /Login` ด้วย `CompanyDB, UserName, Password` ได้ `SessionId` + cookie `B1SESSION` (หมดอายุ 30 นาที); entities `Invoices` (A/R), `BusinessPartners`, `Items`, `Orders`, `PurchaseInvoices`, `JournalEntries`; ตั้งแต่ FP 2405 ใช้ `/b1s/v2/` (OData v4) เป็นหลัก, `/b1s/v1/` deprecated; OAuth2/OIDC มีตั้งแต่ 10.0 FP 2305; DI API เป็น .NET library สำหรับ add-on บนเครื่องเดียวกัน ([Apideck SAP B1 guide](https://www.apideck.com/blog/sap-business-one-api-integration-guide))
- **ไม่พบข้อมูล** เรื่อง Thai localization (ฟิลด์สาขา/เลขที่ใบกำกับภาษี) ใน B1 จากหน้าที่เปิดได้

### 4.5 Xero / QuickBooks

- **[FACT]** Xero ไม่มี Thai edition ในตัว แต่มี app **ThaiTax** (plizz.co) บน Xero App Store ที่ sync สองทางผ่าน Xero API (invoices, payments, contacts, credit notes ฯลฯ) ทำรายงาน VAT ไทย, ออก **หนังสือรับรอง WHT**, แยก undue VAT; UI ไทย/อังกฤษ; ราคาไม่ระบุ ([Xero App Store: ThaiTax](https://apps.xero.com/sg/app/thaitax))
- **[FACT]** Apideck รองรับ QuickBooks/Xero/Zoho/NetSuite/Odoo/BC ในไทย แต่ **ไม่รองรับ FlowAccount, PEAK** ([Apideck Thailand](https://www.apideck.com/integrations/country/thailand/accounting.md))
- **ไม่พบข้อมูล** การรองรับภาษาไทย/ใบกำกับภาษีไทยของ QuickBooks Online
- **[OPINION]** ลำดับความสำคัญ connector: FlowAccount API → PEAK API → CSV generic (ให้ Express/อื่น ๆ) → Xero API (ถ้ามีลูกค้าใช้ ThaiTax)

---

## 5. ข้อกำหนดอื่นที่กระทบ TMS

### 5.1 เก็บรักษาเอกสาร

- **[FACT]** ม.87/3: เก็บรายงาน+ใบกำกับภาษี+เอกสารประกอบ **"ไม่น้อยกว่าห้าปี นับแต่วันที่ได้ยื่นแบบแสดงรายการภาษีหรือวันทำรายงาน"** ณ สถานประกอบการ (หรือที่อื่นที่อธิบดีกำหนด); เลิกกิจการเก็บ **"ต่อไปอีกสองปี"**; อธิบดีขยายได้ **"แต่ต้องไม่เกินเจ็ดปี"**; ใบกำกับภาษีซื้อต้องเรียงลำดับและสอดคล้องกับรายงาน ([drthawip ม.87–87/3](https://www.drthawip.com/book/export/html/3693))
- **[FACT]** ม.105 ทวิ สำเนาใบรับเก็บ ≥ 5 ปี ([drthawip ม.103–112](https://www.drthawip.com/book/export/html/3700))
- **[FACT]** เก็บเอกสาร VAT ของปีก่อนนอกสถานประกอบการต้อง **ยื่นคำร้องขออนุญาต** ต่อสรรพากรพื้นที่ก่อน (ท.ป.116/2545) ([rd.go.th/9590](https://www.rd.go.th/9590.html)) — [OPINION] เกี่ยวกับ cloud storage → ถามนักบัญชีว่าต้องแจ้ง ภ.อ.11/ป.121 ไหม
- **[FACT]** e-Tax: ต้องเก็บข้อมูลอิเล็กทรอนิกส์ปลอดภัย มี access log/audit; ผู้ซื้อที่ได้รับกระดาษต้องเก็บกระดาษ ([RD Overview](https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf))
- **[OPINION]** นโยบาย retention ใน TMS: ห้าม hard-delete เอกสารภาษี; soft-delete + retention ≥ 7 ปี (เผื่อขยาย); เก็บ PDF ที่ render ณ วันออก (immutable) ไม่ใช่ render ใหม่จาก data ปัจจุบัน

### 5.2 รายงานภาษีขาย / ภาษีซื้อ

- **[FACT]** ม.87: ผู้ประกอบการจดทะเบียนต้องทำ **รายงานภาษีขาย, รายงานภาษีซื้อ** (และรายงานสินค้าและวัตถุดิบ กรณีขายสินค้า) **แยกตามสถานประกอบการ**; ลงรายการ **"ภายในสามวันทำการนับแต่วันที่ได้มาหรือจำหน่ายออกไป"** ([drthawip ม.87](https://www.drthawip.com/book/export/html/3693))
- **[FACT]** ประกาศฯ (ฉบับที่ 89) กำหนดแบบรายงานและวิธีจัดเก็บใบกำกับภาษีซื้อ (แยกจากเอกสารอื่น เรียงตามเดือนภาษี ให้เลขลำดับใหม่มุมบนขวา) ([rd.go.th/3374](https://rd.go.th/3374.html)); ประกาศฯ (ฉบับที่ 197) เพิ่มคอลัมน์ **เลขประจำตัวผู้เสียภาษีของผู้ซื้อ** และ **สำนักงานใหญ่/สาขา** ในรายงานภาษีขาย (และของผู้ขายในรายงานภาษีซื้อ) ตั้งแต่ 1 ม.ค. 2557 (ตามหน้า 48233) / 2558 (ตามหน้า 48265) ([rd.go.th/48233](https://www.rd.go.th/48233.html), [rd.go.th/48265](https://rd.go.th/48265.html)) — คอลัมน์เต็มอยู่ในไฟล์แนบ .doc ที่ไม่ได้เปิด → **ไม่พบข้อมูล** คอลัมน์เต็มแบบเปิดได้
- **[OPINION]** รายงานภาษีขายใน TMS ควรมี: ลำดับ, วัน/เดือน/ปี, เลขที่ใบกำกับภาษี, ชื่อผู้ซื้อ, เลขฯผู้ซื้อ 13 หลัก, สาขาผู้ซื้อ (00000/xxxxx), มูลค่าสินค้า/บริการ, VAT, หมายเหตุ (ยกเลิก/ใบลดหนี้อ้างถึง) — และ **ไม่รวม** รายการขนส่งที่ยกเว้น VAT (แต่ควรมีรายงานแยก "รายได้ยกเว้น" สำหรับ ภ.พ.30 ช่องยอดขายที่ได้รับยกเว้น)

### 5.3 เลขประจำตัวผู้เสียภาษี 13 หลัก + รหัสสาขา 5 หลัก (ภ.พ.20)

- **[FACT]** ภ.พ.20 ออกแยกทุกสถานประกอบการ ระบุเลขประจำตัวผู้เสียภาษี (นิติบุคคล = เลขทะเบียนนิติบุคคล, บุคคล = เลขบัตรประชาชน), ชื่อ, "สำนักงานใหญ่/สาขา", ที่อยู่, วันจดทะเบียน ([FlowAccount: ภ.พ.20](https://flowaccount.com/blog/what-is-pp20/))
- **[FACT]** การแสดงบนใบกำกับภาษี: "สำนักงานใหญ่" หรือ **00000**; "สาขาที่ .." หรือรหัส 5 หลัก เช่น **00001** ([ประกาศฯ ฉบับที่ 39 ข้อ 8–9](https://rd.go.th/3400.html)); ETDA ใช้ TXID = 13 หลัก + 5 หลักสาขา ([ETDA Rec 3-2560](https://www.etda.or.th/getattachment/43f4a6d7-946e-4fc3-b5d4-e3c64f9d197a/20250515_ETDA-Rec-3-2560_English-V03.pdf.aspx))
- **[FACT]** ใบกำกับภาษีต้องออกแยกตามสถานประกอบการ (ป.86/2542 ข้อ 15); สาขาใช้แบบฟอร์มของสำนักงานใหญ่ต้องระบุ "สาขาที่ออกใบกำกับภาษีคือ" (ข้อ 18) เว้นแต่สำนักงานใหญ่เป็นผู้พิมพ์ให้ทุกสาขา (ข้อ 19) ([rd.go.th/3568](https://rd.go.th/3568.html))
- **[OPINION]** schema: `party.tax_id CHAR(13)` + `party.branch_code CHAR(5) DEFAULT '00000'` + `party.branch_label` (แสดง "สำนักงานใหญ่"/"สาขาที่ 00001"); `company_branch` เป็น entity แยก มี ภ.พ.20 ต่อสาขา และ number series ต่อสาขา; ใบกำกับภาษีผูก `issuing_branch_id` บังคับ

### 5.4 PDPA สำหรับข้อมูลคนขับ

- **[FACT]** พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล 2562: ฐานกฎหมายที่ไม่ต้องขอความยินยอม ได้แก่ **ฐานสัญญา** (เช่น ข้อมูลพนักงานเพื่อจ่ายค่าจ้าง), **ฐานประโยชน์โดยชอบด้วยกฎหมาย**, **ฐานหน้าที่ตามกฎหมาย** (เช่น ส่งข้อมูลให้สรรพากร), ฐานประโยชน์สำคัญต่อชีวิต, ฐานภารกิจรัฐ ([Thai PBS: PDPA 6 ข้อยกเว้น](https://www.thaipbs.or.th/now/content/3028)); ผู้ควบคุมต้องแจ้ง privacy notice (วัตถุประสงค์, ฐาน, ข้อมูลที่เก็บ, ระยะเวลาเก็บ, ผู้รับข้อมูล, สิทธิ), มีมาตรการความปลอดภัย, บันทึกรายการประมวลผล, แจ้งเหตุละเมิดต่อ สคส. **ภายใน 72 ชั่วโมง**; ข้อมูลอ่อนไหว (ม.26) ต้องขอความยินยอมโดยชัดแจ้งเว้นแต่มีข้อยกเว้น; ผู้ประมวลผล (processor) ต้องทำตามคำสั่งผู้ควบคุมและมี DPA ([ก.ล.ต. PDPA slides](https://www.sec.or.th/TH/Documents/Seminars/20200305-Presentation-PDPA.pdf))
- **ไม่พบข้อมูล** แนวปฏิบัติ สคส. ฉบับเฉพาะเรื่อง GPS tracking คนขับ/ข้อมูลใบขับขี่ที่เปิดได้ในเซสชันนี้ (ผลค้นหาส่วนใหญ่เป็นต่างประเทศ)
- **[OPINION]** สำหรับ TMS SaaS: บริษัทขนส่ง = ผู้ควบคุมข้อมูล, Innovera = **ผู้ประมวลผล** → ต้องมี DPA ในสัญญา SaaS; ข้อมูลคนขับที่เก็บ (ชื่อ, เลขบัตร/ใบขับขี่, โทร, ตำแหน่ง GPS, รูป) ใช้ฐานสัญญาจ้าง + legitimate interest (ติดตามรถเพื่อความปลอดภัย/ส่งของ) ไม่ใช่ consent; ควรมี field-level encryption สำหรับเลขบัตร, retention policy สำหรับ GPS log (เช่น 90 วัน) แยกจากเอกสารภาษี (7 ปี), และ audit log การเข้าถึง; เลขบัตรประชาชนคนขับที่เป็นรถร่วมบุคคลธรรมดาจะไปอยู่ใน 50 ทวิ/ภ.ง.ด.3 อยู่แล้ว (ฐานหน้าที่ตามกฎหมาย)

---

## 6. สรุปท้าย

### 6.1 ตาราง เอกสาร × ฟิลด์บังคับ × เลขรัน × ใครออกได้

| เอกสาร | ฐานกฎหมาย | ฟิลด์บังคับ (สรุป) | เลขรัน | ใครออกได้ | เวลาออก |
|---|---|---|---|---|---|
| ใบแจ้งหนี้ (Invoice) | ไม่มีกฎหมายกำหนดรูปแบบ **[FACT]** | ตามปฏิบัติ: เลขที่, วันที่, ผู้ขาย/ผู้ซื้อ (ชื่อ ที่อยู่ เลขฯ สาขา), รายการ, ยอดรวม, due date **[OPINION]** | แนะนำเรียง (ไม่บังคับกฎหมาย) | ทุกธุรกิจ | หลังส่งมอบงาน |
| ใบวางบิล (Billing Note) | ไม่มีกฎหมายกำหนด **[FACT]** | สรุปใบแจ้งหนี้ค้าง + ยอดรวม + วันนัดรับเช็ค **[OPINION]** | แนะนำเรียง | ทุกธุรกิจ | ตามรอบวางบิลลูกค้า |
| ใบเสร็จรับเงิน (ใบรับ) | ม.105, 105 ทวิ **[FACT]** | เลขฯผู้ออก, ชื่อ/ยี่ห้อผู้ออก, **เลขลำดับเล่ม+ใบ**, วันที่, จำนวนเงิน, รายการ (ขายสินค้า ≥100) | **บังคับมีเลขลำดับ** | ผู้รับเงินทุกราย (ขนส่งยกเว้น VAT ก็ต้องออก) | **ทันทีที่รับเงิน** |
| ใบกำกับภาษีเต็มรูป | ม.86/4 + ประกาศ 39/196/199 + ป.86/2542 **[FACT]** | คำว่า "ใบกำกับภาษี", ชื่อ/ที่อยู่/เลขฯ ผู้ออก + สำนักงานใหญ่/สาขาที่ xxxxx, ชื่อ/ที่อยู่ผู้ซื้อ + เลขฯ + สำนักงานใหญ่/สาขา, **เลขลำดับ (+เล่ม)**, รายการ ชนิด ปริมาณ มูลค่า (แยกรายการยกเว้น VAT), VAT แยกชัด, วันที่, "เอกสารออกเป็นชุด" (ถ้ารวมชุดและไม่ใช่แผ่นแรก), "สาขาที่ออกใบกำกับภาษีคือ" (กรณีสาขาใช้ฟอร์ม HQ), ข้อความ e-Tax (กรณีพิมพ์จาก e-Tax) | **บังคับเรียงลำดับ**; ยกเลิกห้าม reuse เลข | **เฉพาะผู้ประกอบการจดทะเบียน VAT** และเฉพาะรายการที่เสีย VAT (ค่าขนส่งล้วนออกไม่ได้) | ทันทีที่ tax point: บริการ = **รับเงิน** (หรือออกก่อนโดยสมัครใจ) |
| ใบกำกับภาษีอย่างย่อ | ม.86/6 **[FACT]** | คำว่า "ใบกำกับภาษี", ชื่อ/ชื่อย่อ+เลขฯผู้ออก, เลขลำดับ, รายการ, ราคารวม VAT, วันที่ | บังคับเลขลำดับ | **ค้าปลีกเท่านั้น** → บริษัทขนส่ง B2B ไม่เกี่ยว | — |
| ใบเพิ่มหนี้ | ม.82/9, 86/9 **[FACT]** | คำว่า "ใบเพิ่มหนี้", ผู้ออก, ผู้ซื้อ, วันที่, **เลขที่ใบกำกับภาษีเดิม**, มูลค่าเดิม/ใหม่/ผลต่าง, VAT เพิ่ม, **สาเหตุโดยย่อ** | บังคับเลขลำดับ (series แยก) | ผู้ประกอบการจดทะเบียน VAT ที่ออกใบกำกับภาษีเดิม | เดือนภาษีที่เกิดเหตุ (หรือเดือนถัดไปถ้าจำเป็น) |
| ใบลดหนี้ | ม.82/10, 86/10, ประกาศ 82 **[FACT]** | เหมือนใบเพิ่มหนี้ แต่เป็น VAT ที่คืน; เหตุต้องเข้า 82/10 (บริการผิดข้อตกลง / คำนวณราคาสูงเกินจริง / บอกเลิกสัญญาเพราะบริการบกพร่อง) | บังคับเลขลำดับ (series แยก) | เหมือนใบเพิ่มหนี้ | เดือนภาษีที่เกิดเหตุ |
| ใบแทน (ใบกำกับภาษี/เพิ่มหนี้/ลดหนี้) | ม.86/12 **[FACT]** | รายการเหมือนต้นฉบับ + ข้อความว่าเป็นใบแทนของฉบับใด | ใช้เลขเดิม | ผู้ออกต้นฉบับ เมื่อผู้ซื้อร้องขอ | เมื่อร้องขอ |
| หนังสือรับรอง 50 ทวิ | ม.50 ทวิ, ประกาศภาษีเงินได้ 62/100 **[FACT]** | ตามแบบท้ายประกาศ 62; **มีหมายเลขลำดับ**; 2 ฉบับ; ไทย/อังกฤษ; ลายเซ็นสแกนได้ | บังคับเลขลำดับ | ผู้จ่ายเงินที่เป็นนิติบุคคล (บริษัทขนส่งออกให้รถร่วม) | เมื่อจ่าย/หัก |

### 6.2 คำถามที่ต้องถามนักบัญชี/สรรพากรก่อน freeze schema

1. **สัญญาขนส่งแบบรวมบริการ (ขนส่ง + ยกขน/บรรจุ/คลัง/รอคิว) ในใบเดียว** — ต้องแยกบรรทัดยกเว้น VAT กับ 7% หรือทั้งสัญญาถือเป็น "บริการ" เสีย VAT ทั้งจำนวน? (ข้อหารือที่พบแยกเป็นรายบริการ แต่ไม่พบคำตอบกรณีสัญญาเดียวราคาเดียว)
2. **ค่าน้ำมัน/ค่าทางด่วน/ค่ารอ (demurrage) ที่เรียกเก็บแยก** — เป็น "ค่าขนส่ง" (ยกเว้น VAT, WHT 1%) หรือ "ค่าบริการ" (VAT 7%, WHT 3%)?
3. บริษัทขนส่งที่รายได้หลักยกเว้น VAT แต่มีบริการเสริม 7% — **จดทะเบียน VAT บางส่วน / เฉลี่ยภาษีซื้อ** อย่างไร และ ภ.พ.30 ต้องแสดงยอดยกเว้นอย่างไร
4. **ลูกค้าขอใบกำกับภาษีพร้อมใบวางบิล (ก่อนรับเงิน)** → tax point ขยับมาที่วันออก — ต้องการให้ระบบรองรับโหมดนี้ไหม และถ้าลูกค้าจ่ายช้าข้ามเดือน กระทบ ภ.พ.30 อย่างไร
5. **เลขที่เอกสารข้ามเลข** (เช่น draft ที่ถูกลบ) สรรพากรยอมรับได้แค่ไหนในทางปฏิบัติ? ควรใช้ series ต่อสาขา/ต่อปี หรือ series เดียวทั้งบริษัท?
6. **ใบลดหนี้ส่วนลดเชิงพาณิชย์** (เช่น ลดให้เพราะส่งช้า, volume rebate รายไตรมาส) เข้าเหตุ 82/10 + ประกาศ 82 หรือต้องทำเอกสารภายใน (ขอสำเนาประกาศฯ ฉบับที่ 82)
7. **ฟอร์ม 50 ทวิ**: ขอแบบฟอร์มทางการล่าสุด + ยืนยันว่าออกเป็น PDF ส่งอีเมลให้รถร่วมได้โดยต้องยื่น **ภ.อ.11** หรือไม่ (ข้อหารือ 2557 ระบุว่าต้องแจ้ง)
8. **จ้างรถร่วมบุคคลธรรมดา**: หัก 1% (ค่าขนส่ง) ทุกกรณี? ถ้ารถร่วมเป็นเจ้าของรถ+คนขับและเรารวมค่าน้ำมันให้ด้วย ยังเป็น 1% ไหม; ขั้นต่ำ 1,000 บาท "ต่อสัญญา" ตีความต่อเที่ยวหรือต่อสัญญารายปี
9. **e-Tax**: ถ้าลูกค้ารายได้ <30 ล้าน ใช้ Time Stamp ได้จริงปัจจุบันหรือไม่ (PEAK FAQ มีข้อความขัดแย้งเรื่องเกณฑ์ 30 ล้านปี 2567) และระบบจะรองรับทั้ง 2 โหมดหรือเลือกโหมดเดียว
10. **การเก็บเอกสารบน cloud (นอกสถานประกอบการ)** ต้องขออนุญาต/แจ้งตาม ท.ป.116/2545 หรือ ป.121/2545 หรือไม่ สำหรับเอกสารที่เป็นอิเล็กทรอนิกส์ตั้งแต่ต้น
11. **รายงานภาษีขาย** ขอตัวอย่างคอลัมน์ตามแบบท้ายประกาศ 89/197 ล่าสุด (ไฟล์แนบ .doc ไม่ได้เปิด) และยืนยันปีมีผล (2557 vs 2558 ขัดกันระหว่างสองหน้าของ RD)
12. **Express**: ลูกค้าเป้าหมายใช้ Express เวอร์ชันไหน และสำนักงานบัญชีนำเข้าข้อมูลด้วยวิธีใด (ยืนยันกับ ESG ก่อน commit feature "export Express")

### 6.3 รายการแหล่งอ้างอิงที่เปิดอ่านแล้ว (รวม)

- ประมวลรัษฎากร ม.86–86/14: https://legardy.com/thai-law/revenue-code/revenue-code-vat-tax-invoices-section-86-14
- ประมวลรัษฎากร ม.87–87/3: https://www.drthawip.com/book/export/html/3693
- ประมวลรัษฎากร ม.103–112 (ใบรับ): https://www.drthawip.com/book/export/html/3700
- ประกาศอธิบดี VAT ฉบับที่ 39 (ปรับปรุง): https://rd.go.th/3400.html
- ประกาศอธิบดี VAT ฉบับที่ 196: https://www.rd.go.th/48232.html
- ประกาศอธิบดี VAT ฉบับที่ 89: https://rd.go.th/3374.html
- ประกาศอธิบดี VAT ฉบับที่ 197: https://www.rd.go.th/48233.html และ https://rd.go.th/48265.html
- คำสั่ง ป.86/2542: https://rd.go.th/3568.html
- คำสั่ง ท.ป.104/2544 (แก้ ท.ป.4/2528 ข้อ 12/1, 12/4, 12/5): https://rd.go.th/2690.html
- คำสั่ง ท.ป.116/2545: https://www.rd.go.th/9590.html
- ประกาศภาษีเงินได้ ฉบับที่ 100 (50 ทวิ): https://rd.go.th/2914.html
- ข้อหารือ 50 ทวิ อิเล็กทรอนิกส์ กค 0702/1176: https://rd.go.th/52520.html
- ข้อหารือ VAT ขนส่ง: https://rd.go.th/25300.html, https://rd.go.th/42084.html, https://rd.go.th/25565.html, https://rd.go.th/38096.html
- ข้อหารือ tax point บริการ: https://rd.go.th/23600.html, https://rd.go.th/31508.html
- ข้อหารือ WHT ขนส่ง: https://rd.go.th/36191.html, https://rd.go.th/25349.html
- ข้อหารือ เลขที่/ยกเลิกใบกำกับภาษี: https://rd.go.th/25290.html, https://rd.go.th/23994.html
- ข้อหารือ ใบลดหนี้: https://rd.go.th/25255.html, https://rd.go.th/44639.html
- ปฏิทินภาษีอากร: https://rd.go.th/62348.html
- RD e-Tax Overview (พ.ย. 2568): https://etax.rd.go.th/etax_staticpage/app/emag/flipbook_2567/pdf/01_Overview.pdf
- RD ETAX Web Service: https://rd.go.th/62829.html
- ETDA Rec 3-2560 (EN v03, 2025): https://www.etda.or.th/getattachment/43f4a6d7-946e-4fc3-b5d4-e3c64f9d197a/20250515_ETDA-Rec-3-2560_English-V03.pdf.aspx
- ETDA e-Tax by Email: https://etda.or.th/en/Our-Service/Digital-Trusted-services-Infrastructure/TEDA/ETAX.aspx
- ETDA SP certification: https://www.etda.or.th/en/Our-Service/e-tax-Invoice-Receipt-1.aspx
- vatupdate Thailand booklet (ก.ค. 2569): https://www.vatupdate.com/2026/07/09/thailand-e-invoicing-e-reporting-country-booklet/
- The Standard (ครม. 16 มิ.ย. 2569): https://thestandard.co/cabinet-extend-tax-measures-e-withholding/
- Forvis Mazars (กฎกระทรวง 389): https://forvismazars.com/th/en/insights/doing-business-in-thailand/tax/extension-withholding-tax-reduction
- ฐานเศรษฐกิจ (e-Tax by Email ≤30 ล้าน): https://www.thansettakij.com/business/economy/588566
- Business Plus e-Tax: https://www.businessplus.co.th/features-c018/e-tax-invoice-receipt-v9244
- PEAK: FAQ e-Tax https://intercom.help/peak/en/articles/8764369-คำถามที-พบบ-อยเกี-ยวกับ-e-tax-invoice-faq012 ; API FAQ https://intercom.help/peak/en/articles/13176287-คำถามที-พบบ-อย-faq-เชื-อมต-อกับโปรแกรมอื-น-api ; dev contacts https://developers.peakaccount.com/reference/contacts ; legacy/current https://developers.peakaccount.com/reference/legacy-and-current-api-support ; user token https://intercom.help/peak/en/articles/10078711-ขอ-user-token-สำหรับเชื-อมต-อแอปพลิเคชันของคุณ-api-own-use ; import NR037 https://intercom.help/peak/en/articles/4624432-การนำเข-าเอกสารใบแจ-งหนี-nr037-import-invoice ; Leceipt https://intercom.help/peak/en/articles/6280662-เชื-อมต-อ-e-tax-invoice-และ-e-receipt-ผ-านผู-ให-บริการ-leceipt ; INET https://intercom.help/peak/en/articles/6009284-เชื-อมต-อ-e-tax-invoice-และ-e-receipt-ผ-านผู-ให-บริการ-inet ; PEAK Tax txt https://intercom.help/peak/en/articles/13457172-เตรียมข-อมูลพิมพ-text-file-ภ-ง-ด-3-ภ-ง-ด-53-ใน-peak-tax
- FlowAccount: developers https://flowaccount.com/developers ; open-api README https://raw.githubusercontent.com/flowaccount/open-api/master/libs/api-mcp/README.md ; import sales https://flowaccount.com/help-center/category/sales-function/import-ca-guide ; batch template https://flowaccount.com/help-center/category/other-platform/batch-import-template ; RD Prep https://flowaccount.com/faq/knowledge-base/%E0%B8%A0%E0%B8%B2%E0%B8%A9%E0%B8%B5-%E0%B8%AB%E0%B8%B1%E0%B8%81-%E0%B8%93-%E0%B8%97%E0%B8%B5%E0%B9%88%E0%B8%88%E0%B9%88%E0%B8%B2%E0%B8%A2%E0%B8%AD%E0%B8%AD%E0%B8%99%E0%B9%84%E0%B8%A5%E0%B8%99/ ; ใบวางบิล vs ใบแจ้งหนี้ https://flowaccount.com/blog/billing-slip-vs-invoice/ ; ภ.พ.20 https://flowaccount.com/blog/what-is-pp20/ ; migrate https://flowaccount.com/blog/migrate-offline-to-online-accounting/ ; e-Tax by Email https://flowaccount.com/our-integrations/etax-by-email
- SAP B1: https://www.apideck.com/blog/sap-business-one-api-integration-guide
- Xero ThaiTax: https://apps.xero.com/sg/app/thaitax ; Apideck Thailand: https://www.apideck.com/integrations/country/thailand/accounting.md
- ธนาคาร SP: https://www.posttoday.com/finance-stock/news/621957 ; https://www.krungsri.com/en/business/cash-management/e-tax-invoice-e-receipt ; https://www.infoquest.co.th/?p=461060
- PDPA: https://www.thaipbs.or.th/now/content/3028 ; https://www.sec.or.th/TH/Documents/Seminars/20200305-Presentation-PDPA.pdf

### 6.4 ลิงก์ที่พยายามเปิดแต่ล้มเหลว (เพื่อให้ทีมลองเปิดจากเครื่องตนเอง)

- rd.go.th/3579.html (ตัวบท ม.86/4 บน RD — server error), rd.go.th/27659.html (e-Tax by Email), rd.go.th/3380.html (ประกาศ 82 — 404), rd.go.th/3479.html (ท.ป.4/2528 — 404), rd.go.th/64229.html
- developers.flowaccount.com/swagger.yml, www.peakaccount.com/developers (allowlist)
- esg.co.th/phpBB3/viewtopic.php?t=5772 และ t=6937 (Express import), amaccsv.com (X Import)
- www.scb.co.th e-Tax page, www.rd.go.th/5206.html
