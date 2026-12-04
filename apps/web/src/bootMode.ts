/**
 * PLAN §11 ข้อ 4: โครงหน้าระหว่างโหลดใน index.html (src/boot.css) มี 2 แบบ — ค่าเริ่มเป็นไอคอน loader กลางจอ
 * หน้าในแอป (ต้อง login) → main.tsx ใส่ class `tms-boot-app` ที่ <html> ให้เป็นโครง shell (CSP ไม่อนุญาต inline script)
 * หน้าที่ไม่ใช่แอป: landing/ราคา/สมัคร, login และหน้ารหัสผ่าน/เชิญ/เข้าใช้งานแทน, ลิงก์สาธารณะ /link/* /t/*, Platform Console
 */
const NOT_APP =
  /^\/(home|pricing|signup|login|forgot|reset-password|invite|impersonate)\/?$|^\/(link|t|console)(\/|$)/;

export function isAppPath(path: string): boolean {
  return !NOT_APP.test(path);
}
