import { registerRootComponent } from 'expo';

import App from './App';
import { assertConfig } from './src/config';
import { defineGpsTask } from './src/gps/deviceBackground';

// release ที่ไม่ได้ตั้งฐาน URL ของ API → ConfigError ตั้งแต่เปิดแอป (src/config.ts)
assertConfig();
// task ตำแหน่งระหว่างมีเที่ยว (P2D-ST6-T04) ต้องลงทะเบียนตอนโหลด JS ก่อน render — ระบบเรียกได้ตอนแอปอยู่เบื้องหลัง
defineGpsTask();
// ลงทะเบียน component หลัก ('main') — ใช้ได้ทั้ง Expo Go และ development build
registerRootComponent(App);
