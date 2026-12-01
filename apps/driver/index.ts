import { registerRootComponent } from 'expo';

import App from './App';
import { assertConfig } from './src/config';

// release ที่ไม่ได้ตั้งฐาน URL ของ API → ConfigError ตั้งแต่เปิดแอป (src/config.ts)
assertConfig();
// ลงทะเบียน component หลัก ('main') — ใช้ได้ทั้ง Expo Go และ development build
registerRootComponent(App);
