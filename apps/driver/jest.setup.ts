// ไม่มีอุปกรณ์จริงใน test — ใช้ mock ของ safe-area (ขนาดจอคงที่) ตามคำแนะนำของ react-native-safe-area-context
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
