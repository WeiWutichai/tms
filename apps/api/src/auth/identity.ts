/**
 * P1-ST2-T07 ตัวตนข้ามบริษัท = อีเมลเดียวกันหลัง normalize (NFKC + ตัดช่องว่าง + ตัวพิมพ์เล็ก) — เทียบใน JS เท่านั้น
 * (ILIKE ใช้ค้นผู้สมัครได้ แต่ห้ามใช้ตัดสินว่าเป็นคนเดียวกัน — collation/อักขระพิเศษอาจตรงกันผิด)
 */
export function identityEmail(email: string): string {
  return email.normalize('NFKC').trim().toLowerCase();
}

export function sameIdentity(a: string, b: string): boolean {
  return identityEmail(a) === identityEmail(b);
}
