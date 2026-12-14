/** jest-expo (Jest 30) — รันใน Node ไม่ต้องมี emulator/อุปกรณ์/เครือข่าย */
module.exports = {
  preset: 'jest-expo',
  // gesture handler: mock โมดูล native + ตัวตรวจจับ ด้วยไฟล์ที่แพ็กเกจให้มา (test ยิง gesture ผ่าน react-native-gesture-handler/jest-utils)
  setupFiles: [
    require.resolve('react-native-gesture-handler/jestSetup'),
    '<rootDir>/jest.setup.ts',
  ],
  transformIgnorePatterns: [
    // แปลงเฉพาะ RN/Expo/React Navigation/svg ที่ส่งมาเป็นซอร์ส (Flow/ESM) · `.pnpm` ในรายการ = ไม่ตัดสินที่ชั้นนอก
    // แต่ไปตัดสินที่ชั้นใน (node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>) → แพ็กเกจอื่นยังถูกข้ามตามปกติ
    'node_modules/(?!(\\.pnpm|(jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|@react-navigation/.*|react-native-svg))',
  ],
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  // ยังจำเป็น: ci:local รัน test ทุก workspace พร้อมกัน — render แรกของ RN (transform + โหลดโมดูลแบบไม่มี cache)
  // เกิน 5 วิ ค่าเริ่มของ jest เมื่อเครื่องโหลดหนัก (ล้มจริงใน ci:local 30 พ.ย. 2569)
  testTimeout: 30000,
};
