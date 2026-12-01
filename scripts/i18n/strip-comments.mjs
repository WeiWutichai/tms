// ตัดคอมเมนต์ออกจากซอร์ส TS/TSX/JS โดยไม่แตะข้อความในสตริง (ใช้ใน lint-i18n ของ apps/web และ apps/driver)
// เดิม lint ตัดด้วย regex `//.*$` → ข้อความไทยหลัง `//` ในสตริง (เช่น 'https://… ไทย') หลุดการตรวจ (review P2D-ST1-T01)
// คืนซอร์สความยาวเท่าเดิม (คอมเมนต์แทนด้วยช่องว่าง, ขึ้นบรรทัดใหม่คงไว้) → เลขบรรทัดของ error ตรงกับไฟล์จริง
// รองรับ: '…' "…" `…` (รวม ${…} ที่ซ้อนสตริง/template) · // · /* */ หลายบรรทัด · JSX {/* */}
// regex literal (/["']/ ฯลฯ) ข้ามทั้งก้อนเมื่อ / อยู่ตำแหน่งที่เป็นนิพจน์ได้ (หลัง ( , = : [ ! & | ? { } ; return …)
// จุดบอด: / หลัง ) หรือชื่อตัวแปรถือเป็นตัวหาร — regex หลัง `)` (เช่น if (x) /re/.test()) หายากและไม่มีในโค้ดปัจจุบัน
export function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  // stack ของบริบท: 'code' | 'tpl' (template literal) — ${ ใน template เปิดบริบท code ซ้อน
  const stack = [];
  let braceDepth = [];
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    const inTpl = stack[stack.length - 1] === 'tpl';
    if (inTpl) {
      if (c === '\\') {
        out += src.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        stack.pop();
        out += c;
        i++;
      } else if (c === '$' && d === '{') {
        stack.push('code');
        braceDepth.push(0);
        out += '${';
        i += 2;
      } else {
        out += c;
        i++;
      }
      continue;
    }
    if (c === '/' && d === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '/' && regexAllowed(out.slice(-40))) {
      let j = i + 1;
      let cls = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') j += 2;
        else if (src[j] === '[') ((cls = true), j++);
        else if (src[j] === ']') ((cls = false), j++);
        else if (src[j] === '/' && !cls) break;
        else j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '`') {
      stack.push('tpl');
      out += c;
      i++;
    } else {
      if (stack.length && stack[stack.length - 1] === 'code') {
        if (c === '{') braceDepth[braceDepth.length - 1]++;
        else if (c === '}') {
          if (braceDepth[braceDepth.length - 1] === 0) {
            stack.pop();
            braceDepth.pop();
          } else braceDepth[braceDepth.length - 1]--;
        }
      }
      out += c;
      i++;
    }
  }
  return out;
}

/** / ตรงนี้เริ่ม regex ได้ไหม — ดูอักขระ/คำก่อนหน้าที่ไม่ใช่ช่องว่าง */
function regexAllowed(before) {
  const m = before.match(/(\S+)\s*$/);
  if (!m) return true;
  const prev = m[1];
  if (/(^|[^\w$])(return|typeof|case|do|else|in|of|void|yield|await)$/.test(prev)) return true;
  return /[(,=:[!&|?{};+\-*%<>~^]$/.test(prev);
}

/**
 * fixture ที่ lint-i18n ทั้งสองแอปรันก่อนตรวจไฟล์จริง (ไม่ใช่ test ใน src ของเว็บ — web.Dockerfile ไม่ COPY scripts/ ราก
 * และ tsc ของ `pnpm --filter @tms/web build` ตรวจไฟล์ test ด้วย) · คืนรายการข้อที่ผิด (ว่าง = ผ่าน)
 */
export function selfTest() {
  const THAI = /[฀-๿]/;
  const thaiLines = (src) =>
    stripComments(src)
      .split('\n')
      .map((l, i) => (THAI.test(l) ? i + 1 : 0))
      .filter(Boolean)
      .join(',');
  const cases = [
    // ข้อความไทยหลัง // ในสตริงยังถูกจับ (บั๊กเดิม: regex //.*$ ตัดทิ้ง)
    ["const u = 'https://example.com ไทย';", '1'],
    ['const u = "a // b ไทย";', '1'],
    ['const u = `//${x} ไทย`;', '1'],
    // คอมเมนต์ทุกแบบถูกตัด และเลขบรรทัดคงเดิม
    [
      [
        'const a = 1; // ไทย',
        '/* ไทย',
        ' * ไทย */ const b = 2;',
        '<View>{/* ไทย */}</View>',
        "const c = 'ไทย';",
      ].join('\n'),
      '5',
    ],
    // regex ที่มีเครื่องหมายคำพูดไม่ทำให้นับสตริงเพี้ยน
    [['const q = /[",\\n]/.test(v) ? 1 : 2;', '{/* ไทย */}', "x = 'ไทย';"].join('\n'), '3'],
  ];
  return cases
    .map(([src, want]) => [src, want, thaiLines(src)])
    .filter(([, want, got]) => want !== got)
    .map(
      ([src, want, got]) =>
        `strip-comments self-test: ${JSON.stringify(src)} → บรรทัด [${got}] ควรเป็น [${want}]`,
    );
}
