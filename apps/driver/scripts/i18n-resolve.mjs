// P2D-ST1-T03 (แก้ตาม QA B2): เลือกคำแปล EN/中文 ของข้อความแอปแบบไม่เดาความหมาย
//   แหล่ง: (1) src/i18n/extra.mjs ตาม key (ชนะเสมอ) (2) พจนานุกรมต้นแบบ design/prototype/i18n.js ตามข้อความไทย
//   ไม่ใช้คำแปลของเว็บที่จับคู่ด้วยข้อความไทย (ข้อความเดียวกันคนละบริบท เช่น "รับงาน" → "Orders") — ใช้ของเว็บเฉพาะ problem.* ตาม key
//   ล้ม (errors) เมื่อ: ข้อความไทยในพจนานุกรมมีหลายคำแปลที่ต่างกัน (เช่น ปฏิเสธ = Rejected / Decline) หรือ
//   ข้อความไทยต่างกันสอง key ได้คำแปลเดียวกัน (เช่น รอตอบรับ / รอตอบ = 待回复) — ต้องตัดสินใน extra.mjs
//   `skip(key)` = key ที่ไม่แปล (ใช้ไทย)

/** อ่านพจนานุกรม "ไทย|EN|中文" → Map<ไทย, [en, zh][]> (เก็บทุกแบบที่ต่างกัน) */
export function buildDict(raw) {
  const dict = new Map();
  for (const line of raw.split('\n')) {
    const parts = line.split('|');
    if (parts.length !== 3) continue;
    const [th, en, zh] = parts.map((x) => x.trim());
    const v = dict.get(th) ?? [];
    if (!v.some(([e, z]) => e === en && z === zh)) v.push([en, zh]);
    dict.set(th, v);
  }
  return dict;
}

/** คืน { out: { en, zh }, missing, errors } */
export function resolve(th, dict, extra, skip = () => false) {
  const out = { en: {}, zh: {} };
  const missing = [];
  const errors = [];
  for (const [k, v] of Object.entries(th)) {
    if (skip(k)) continue;
    const ex = extra[k];
    const variants = dict.get(v) ?? [];
    ['en', 'zh'].forEach((lang, i) => {
      if (ex?.[lang]) return void (out[lang][k] = ex[lang]);
      const cands = [...new Set(variants.map((x) => x[i]).filter(Boolean))];
      if (cands.length > 1)
        errors.push(
          `${k} (${lang}): "${v}" มีหลายคำแปลในพจนานุกรม (${cands.join(' / ')}) — กำหนดใน extra.mjs`,
        );
      else if (cands.length === 1) out[lang][k] = cands[0];
      else missing.push(`${k} (${lang})`);
    });
  }
  for (const lang of ['en', 'zh']) {
    const by = new Map();
    for (const [k, s] of Object.entries(out[lang])) {
      if (extra[k]?.[lang]) continue; // ตั้งใจกำหนดเอง
      const prev = by.get(s);
      if (prev && th[prev] !== th[k])
        errors.push(
          `${prev} / ${k} (${lang}): ข้อความไทยต่างกันแต่ได้คำแปลเดียวกัน "${s}" — กำหนดใน extra.mjs`,
        );
      else by.set(s, k);
    }
  }
  return { out, missing, errors };
}
