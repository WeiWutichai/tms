# แอปคนขับ (`@tms/driver`)

แอปมือถือของคนขับ (เฟส 2 — docs/02 §3.3/§6/§7: M1–M9, Android ก่อน · docs/04 E2: offline-first, scope `driver`, login OTP, `driver_device`)
ต้นแบบที่ใช้: `design/prototype/TMS Driver App.dc.html` (ไฟล์ `TMS Driver.dc.html` เป็นฉบับเก่า — ไม่ใช้อ้างอิง, `design/README.md`)

- เทคโนโลยี: React Native + Expo SDK 58 (managed, TypeScript strict) — [DECISION — lead 30 พ.ย. 2569, ย้อนได้ — D-47 ค่าเริ่มต้น]
- สถานะ: P2D-ST1-T01 โครงแอป — มีจอ M1 เข้าสู่ระบบ (ขั้นกรอกเบอร์) แบบคงที่ ยังไม่ขอ/ยืนยัน OTP · P2D-ST1-T02/T03 tokens + component พื้นฐาน + i18n (จอ gallery สำหรับ dev)

## รัน

ต้องใช้ Node ตาม `.nvmrc` (22) และ `pnpm install` ที่รากแล้ว

```sh
pnpm --filter @tms/driver start      # เปิด Metro (Expo dev server)
```

- **Expo Go** (เร็วสุด): ติดตั้ง Expo Go รุ่นที่รองรับ SDK 58 บนมือถือ แล้วสแกน QR ที่ขึ้นในเทอร์มินัล (มือถือกับเครื่องต้องอยู่เครือข่ายเดียวกัน)
- **Android emulator**: เปิด emulator จาก Android Studio ก่อน แล้วกด `a` ในหน้าจอ Metro (หรือ `pnpm --filter @tms/driver android`)
- development build (ต้องใช้เมื่อเพิ่ม native module ที่ Expo Go ไม่มี): `npx expo run:android` ในโฟลเดอร์นี้ — โฟลเดอร์ `android/` `ios/` สร้างจาก `app.json` อัตโนมัติ ห้ามแก้มือและไม่ commit

จอ gallery ของ component (`src/dev/` ข้อความใน `src/dev/i18n` — dev เท่านั้น — เรียงแบบโหมด "ภาพรวมทุกจอ" ของต้นแบบ): `EXPO_PUBLIC_DRIVER_GALLERY=1 pnpm --filter @tms/driver start` (release ไม่มีจอนี้ — ตรวจ `__DEV__`)

ฐาน URL ของ API (ไม่รวม `/v1`): `EXPO_PUBLIC_API_BASE_URL=https://api.example.com pnpm --filter @tms/driver start`
ไม่ตั้ง: dev = `http://10.0.2.2:4410` (API ในเครื่องเมื่อเปิดจาก Android emulator) · release = แอปล้มตอนเปิดด้วย `ConfigError` (ต้องตั้งเสมอ) · มือถือจริงต้องตั้งเป็น IP ของเครื่องที่รัน API

## APK release สำหรับทดสอบบนมือถือจริง (sideload — P2D-ST1-T06 ส่วนแรก)

```sh
EXPO_PUBLIC_API_BASE_URL=https://<host ของ API ไม่รวม /v1> \
KEYSTORE_ENV=<ไฟล์ค่ากุญแจนอก repo> \
bash apps/driver/scripts/build-apk.sh            # ค่าเริ่ม: arm64-v8a + armeabi-v7a (1 APK ต่อ ABI)
```

- `KEYSTORE_ENV` = ไฟล์ `STORE_FILE=` `STORE_PASSWORD=` `KEY_ALIAS=` `KEY_PASSWORD=` — keystore เก็บนอก repo เสมอ (สร้างด้วย `keytool -genkeypair -storetype PKCS12 ...`) · เครื่องที่ติดตั้งแล้วอัปเดตทับได้เฉพาะ APK ที่เซ็นด้วยกุญแจเดียวกัน
- ต้องมี JDK 17+ (สคริปต์ใช้ JBR ของ Android Studio ถ้าไม่ได้ตั้ง `JAVA_HOME`), Node 22, Android SDK + NDK/platform ตาม RN/Expo (Expo SDK 58: NDK `27.1.12297006`, platform `android-37.0`, build-tools `37.0.0` — `sdkmanager --install ...`)
- ผลลัพธ์ `apps/driver/dist-apk/tms-driver-<versionName>-<versionCode>-<abi>.apk` (ไม่ commit) · ล้มถ้า APK ใดเกิน 40 MB (docs/04 E2.2)
- versionName = `expo.version`, versionCode = `expo.android.versionCode` (ยังไม่ตั้ง = 1) ใน `app.json` · การเพิ่ม versionCode อัตโนมัติและอัปโหลด Play ยังค้าง (X-14)
- ติดตั้ง: `adb install -r <apk>` หรือส่งไฟล์ให้มือถือแล้วเปิด (อนุญาต "ติดตั้งแอปที่ไม่รู้จัก" ให้แอปที่ใช้เปิดไฟล์)

## ตรวจ (รันใน `pnpm ci:local` ด้วย — ไม่ต้องมี emulator/อุปกรณ์/เครือข่าย)

| คำสั่ง | ทำอะไร |
|---|---|
| `pnpm --filter @tms/driver test` | jest (jest-expo) + @testing-library/react-native |
| `pnpm --filter @tms/driver typecheck` | TypeScript strict |
| `pnpm --filter @tms/driver lint` | ห้ามข้อความไทย hard-code นอก `src/i18n` + key ต้องมีใน `th.ts`/`problem.gen.ts` + ห้ามสี (#hex/rgb) และ fontSize/fontFamily ตรง ๆ นอก `src/theme` (`scripts/lint-i18n.mjs`) + ไฟล์ i18n ที่สร้างต้องตรงต้นทาง (`build-i18n.mjs --check`) + prettier |
| `pnpm --filter @tms/driver i18n:build` | สร้าง `src/i18n/en.ts`, `zh.ts` (จาก th.ts + `extra.mjs` + พจนานุกรมต้นแบบ + คำแปลของเว็บ) และ `problem.gen.ts` (ข้อความ `problem.*` จาก `apps/web/src/i18n`) — รันเมื่อแก้ th.ts ของแอปหรือ `problem.*` ของเว็บ |
| `pnpm --filter @tms/driver build` | bundle Android ด้วย Metro (`expo export` → `dist/`, offline) — ตรวจว่า resolve package ใน workspace (pnpm) ได้ + `scripts/check-bundle.mjs` (bundle production ต้องไม่มีจอ gallery) |

## โครง

- `App.tsx` — โหลดฟอนต์ (bundle ในแอป ใช้ offline ได้) + safe area + navigation
- `src/theme` — design tokens จากต้นแบบ (สี/ฟอนต์/ขนาด/radius/ระยะ) ชื่อสีตรงกับ `packages/ui/src/tokens.ts`
- `src/i18n` — ข้อความไทย (`th.ts`, ภาษาหลักต้องครบ) + EN/中文 แบบ fallback ไทย (D-11, DR-07) + `problem.*` key เดียวกับเว็บ · ใน component ใช้ `useT()` (เปลี่ยนภาษาได้ทันทีไม่ต้อง restart) · ยังไม่จำภาษาข้ามการเปิดแอป
- `src/api` — ชั้น API (`createDriverApi`): `/v1` ชุดเดียวกับเว็บและลูกค้า (API-first) · `X-App-Version` + `Idempotency-Key` · 426 → บังคับอัปเดต · 401 → refresh → S5 · problem+json → `problem.<code>` · token ใน expo-secure-store (`platform.ts` ต่อของจริง)
- `src/offline` — ฐานในเครื่อง (expo-sqlite + SQLCipher ต่อ tenant, กุญแจใน Keystore) + outbox engine (`sync.ts`) + cache งานวันนี้ (`todayCache.ts`) — โค้ด TS ล้วน test ใน node ด้วย node:sqlite (`testing.ts`) · `device.ts` ต่อของจริง
- `src/session` — การเข้าใช้ (P2D-ST3-T02): `controller.ts` สถานะ signedOut → M1 → M10 → M2 + dialog S5 / บังคับอัปเดต (426) + เปิด outbox ใหม่ต่อ session (ปิดทันทีเมื่อ S5) · คิวค้างของคนขับคนอื่น = `foreignOwner` ไม่ส่ง/ไม่ให้ UI ใช้ (DRV-254 — เจ้าของเก็บในฐาน `outbox.driver_id` + `meta.ownerDriverId`) + `signOut()` (DRV-246 ส่งคิวก่อน ค้าง = ไม่ออก · ออกสำเร็จลบฐาน tenant) · `prefs.ts` เบอร์ล่าสุด / ผล M10 (`noticeVersion`) ใน secure storage · `permissions.ts` + `devicePermissions.ts` สิทธิ์ของเครื่อง · `device.ts` ต่อของจริง · `testing.ts` ของปลอมสำหรับ flow test
- สิทธิ์ที่แอปขอ (M10 — ขอทีละตัวเมื่อคนขับกด "อนุญาต"): **ตำแหน่งขณะใช้แอป** (`expo-location` foreground — บันทึกเวลา/พิกัดถึงจุด DRV-242 · ระหว่างมีเที่ยวส่งตำแหน่งด้วย foreground service ของ Android ซึ่งใช้สิทธิ์นี้ — ไม่ขอ "ตำแหน่งตลอดเวลา") · **กล้อง** (`expo-camera` — รูป POD/ใบเสร็จ; ไม่ขอไมโครโฟน) · **การแจ้งเตือน** (`expo-notifications` — งานใหม่/ข้อความจากฝ่ายจัดรถ ไม่บังคับ) · `app.json` บล็อก `RECORD_AUDIO` และ `ACCESS_BACKGROUND_LOCATION` · ไม่ให้ตำแหน่งยังใช้แอปได้ (DRV-243)
- `src/gps` — ตำแหน่งระหว่างมีเที่ยว (P2D-ST6-T04 · docs/04 E2.2 GPS adaptive / Background location · DRV-062/242/243): `policy.ts` โหมด ใกล้จุด < 2 กม. ทุก 15 วิ / ห่าง ทุก 2 นาทีหรือ ≥ 1 กม. / จอด ≥ 3 นาที ทุก 5 นาที (ฟังก์ชันล้วน) · `tracker.ts` เริ่มเฉพาะเมื่อมีเที่ยวกำลังวิ่ง (`active.ts` จาก /today + event ในเครื่อง) หยุดเมื่อจบเที่ยว/ออกจากระบบ/S5/426/บริษัทปิดแอปคนขับ · คิวตาราง `positions` ในฐานของ tenant → `POST /v1/driver/positions` ชุด ≤ 100 (ครบ 50 จุด / รอ 2 นาที) · `deviceBackground.ts` ของจริง: `expo-location` `startLocationUpdatesAsync` + `foregroundService` (การแจ้งเตือนค้าง) + `expo-task-manager` (`defineGpsTask()` ใน `index.ts`) — **ไม่ขอ ACCESS_BACKGROUND_LOCATION** (`app.json` ยังบล็อก) · iOS ใช้ `watchPositionAsync` เฉพาะตอนเปิดแอป (เฟส 3)
- `src/me` — ข้อมูล M9 (`GET /v1/driver/me`) + M18 (`/v1/driver/notifications`) ต่อ session: cache ในฐานของ tenant (เปิดออฟไลน์ได้) · อ่านแล้วส่งทีหลังเมื่อออฟไลน์ · ดึงเมื่อเปิดแอป/กลับมาหน้าจอ/ทุก 4 นาที/ได้ push
- `src/push` — push (P2D-ST2-T06): `PushGateway` + `syncPushToken` (ส่ง token เมื่อเปลี่ยน → `PUT /v1/driver/me/devices/current/push-token`) · `devicePush.ts` ของจริง (expo-notifications, ช่อง Android `jobs`/`messages`) · **FCM จริงต้องมี `google-services.json` ของ Firebase project (X-13) ใน build** — ไม่มี = ขอ token ไม่ได้ แอป poll เหมือนเดิม
- `src/offline/queueView.ts` — รายการของ M17 จากฐานในเครื่อง (อ่านอย่างเดียว)
- `src/navigation` — React Navigation (native stack)
- `src/screens` — จอตามรหัสในต้นแบบ: `LoginScreen` (M1 เบอร์ → OTP → เลือกบริษัท), `PermScreen` (M10), `SessionOverlay` (S5 / บังคับอัปเดต), `HomeScreen` (M2 งานวันนี้ + S1 + S2 + เปลี่ยนรถ), `JobScreen` (M3 รายละเอียดงาน: stepper, นำทาง, โทร, ปุ่มตามขั้น + geofence), `QueueScreen` (M17 คิวส่งข้อมูล + S4 — P2D-ST3-T04), `MeScreen` (M9 ของฉัน — P2D-ST6-T01), `NotifScreen` (M18 ข้อความจากฝ่ายจัดรถ — P2D-ST6-T02), `SoonScreen` (ปลายทางชั่วคราวของแท็บที่ยังไม่มีจอ)
- `src/screens/exec` — งานหน้างาน (P2D-ST4): `LoadScreen` (M12 ขึ้นของ: นับ/พิมพ์/สแกน ซ้ำไม่นับ + รูป → LOADED `payload.lines` + DEPART จุดถัดไป) · `WaitScreen` (M14 เวลารอ: เริ่ม/เสร็จลงของ = NOTE + marker — DR-15, ไม่มีแก้เวลา) · `PodScreen` (M4 POD ตาม `podRequirements` ของลูกค้า: รูป/ลายเซ็น/รูปใบส่งของ/ชื่อ/จำนวนจริง/ข้อของลูกค้า/สแกน/น้ำหนัก — หลาย DO ใช้หลักฐานร่วม แยก `pods[]` ต่อ DO) · `FailScreen` (M13 ส่งไม่สำเร็จ/บางส่วน: เหตุผลจาก `stopReasons`, รูปตามธง, นัดส่งใหม่ = UNDELIVERED_RETAIN) · `DoneScreen` (M5) · `EndScreen` (M16 เลขไมล์ปิด → `odometerReadings[]`, ไม่เปลี่ยนสถานะเที่ยว) · `CameraScreen` (กล้องในแอป — คลังภาพเฉพาะ `allowGalleryPhotos`) · `model.ts` กฎ POD/ผลส่งไม่สำเร็จ (test ได้) · ทุกปุ่มบันทึกลง outbox ก่อน (ออฟไลน์ได้) · `SignaturePad` (ช่องลายเซ็นของ M4/M13) วาดด้วย Pan ของ **react-native-gesture-handler** (รุ่นตาม Expo SDK 58 — `~3.3.0`; ตัดสินบน UI thread ของ native จึงไม่แพ้ ScrollView แม่เมื่อลากเร็ว · ไม่ใช้ reanimated) — ต้องอยู่ใต้ `GestureHandlerRootView` ที่รากแอป (`App.tsx`) · jest ใช้ `react-native-gesture-handler/jestSetup` + `jest-utils` (`createGestureController`)
- `src/media` — รูป (P2D-ST4-T01 · DR-06): `pipeline.ts` ย่อด้านยาว ≤ 1600 (เหลือที่ < 200 MB → 1024) · JPEG q 0.8→0.5 จน ≤ 1 MB · ลายน้ำเวลา/พิกัดมุมล่าง · `exif.ts` เขียน EXIF (DateTimeOriginal/Offset/GPS/Make/Model) ด้วย TS · `upload.ts` อัปโหลดไฟล์ของ outbox (`POST /v1/documents` ด้วย `clientDocumentId` เดียวกับที่หลักฐานอ้าง → PUT `uploadUrl`) · `device.tsx` ของจริง (expo-camera, expo-image-manipulator, react-native-view-shot วาดลายน้ำ, expo-file-system เก็บใน `Paths.document/tms-media`, expo-image-picker) · `testing.tsx` ของปลอม
- **ตรวจบนเครื่อง (ยังไม่อยู่ใน ci:local):** ลายน้ำบนรูปจริง (pixel มุมล่าง) · เวลาประมวลผลต่อรูปบนเครื่องรุ่นเก่า < 2 วิ · ขนาด APK ≤ 40 MB หลังเพิ่ม native module (`scripts/build-apk.sh`) · ลายเซ็น → PNG (`toDataURL`) · สแกนบาร์โค้ด · Maestro นับขั้นต่อจุด ≤ 4
- `src/jobs` — ข้อมูลของ M2/M3 (P2D-ST3-T03): `store.ts` งานวันนี้จาก cache (ETag) + event ในเครื่อง (outbox — optimistic) + สถานะ GPS · ดึงเมื่อเปิดจอ/กลับมาที่แอป/ดึงลง/เน็ตกลับมา/ทุก 5 นาทีเฉพาะตอนแอปอยู่หน้าจอ (ไม่ดึงเบื้องหลัง) · `derive.ts` สถานะจุด/เที่ยว · `geo.ts` geofence (ในรัศมี/นอกรัศมี/ไม่มี GPS/สถานที่ไม่มีพิกัด) · `links.ts` Google Maps URL + dialer · `location.ts` + `deviceLocation.ts` ตำแหน่ง (expo-location foreground)
- `src/components/Icon.tsx` — ไอคอน lucide 0.460.0 (รุ่นเดียวกับต้นแบบ) วาดด้วย react-native-svg · เฉพาะที่ใช้ใน `icons.gen.ts` — เพิ่มไอคอน: แก้รายการใน `scripts/gen-icons.mjs` แล้ว `pnpm --filter @tms/driver icons:gen`
- `src/components` — component พื้นฐานตามต้นแบบ: `AppBar` (แถบหัว 56), `BottomBar` (ปุ่มหลัก 56 + ปุ่มรอง, `P()` กดไม่ได้พร้อมเหตุผล), `BottomTabs`, `ListRow`/`SectionLabel`, `Callout` (1 อันต่อจอ), `StatusBadge` (`BM`), `BottomSheet`/`SheetOption`, `Segmented`, `TextField`, `OutlineButton`, `Toast` (3 วินาที + บรรทัดรอง)
- `src/theme/tokens.test.ts` — ทุกสี/ขนาดตัวอักษร/radius/ระยะ ต้องหาเจอในต้นแบบ + snapshot
- `plugins/with-unbundled-barcode.js` — config plugin: สแกนบาร์โค้ดของ expo-camera ใช้ ML Kit แบบ unbundled (Play services) แทน bundled เพื่อให้ APK ≤ 40 MB (ตัด libbarhopper ~5 MB/ABI)
- Android minSdk 26 (Android 8.0+, docs/04) ตั้งใน `app.json` ผ่าน `expo-build-properties`

ฟอนต์ IBM Plex Sans Thai Looped (OFL-1.1) มาจาก `@expo-google-fonts/ibm-plex-sans-thai-looped` น้ำหนัก 400/500/600 ตามต้นแบบ — ประกาศสัญญาอนุญาต `assets/fonts/OFL-IBM-Plex-Sans-Thai-Looped.txt`
