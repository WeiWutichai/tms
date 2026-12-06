// Expo config plugin (P2D-ST4 · review MAJOR 5 — APK ≤ 40 MB docs/04 E2.2)
// expo-camera ใช้ ML Kit barcode แบบ bundled (`com.google.mlkit:barcode-scanning` = libbarhopper ~5 MB + โมเดล ~0.9 MB ต่อ ABI)
// → เปลี่ยนเป็นแบบ unbundled ของ Google Play services (`play-services-mlkit-barcode-scanning` — API/แพ็กเกจเดียวกัน
// โมเดลดาวน์โหลดผ่าน Play services ตอนติดตั้ง) · ประกาศ meta-data ให้ดาวน์โหลดโมเดลตอนติดตั้งแอป
// [DECISION — lead 6 ธ.ค. 2569, ย้อนได้] spec/12 §3 "กล้องและรูป" — เครื่องไม่มี Play services = สแกนไม่ได้ (นับ/พิมพ์เองได้)
const { withAppBuildGradle, withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

const UNBUNDLED = 'com.google.android.gms:play-services-mlkit-barcode-scanning:18.3.1';
const MARK = '// tms: unbundled ML Kit barcode';

module.exports = function withUnbundledBarcode(config) {
  config = withAppBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) {
      c.modResults.contents += `
${MARK}
configurations.all {
    exclude group: 'com.google.mlkit', module: 'barcode-scanning'
}
dependencies {
    implementation '${UNBUNDLED}'
}
`;
    }
    return c;
  });
  return withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    // expo-camera ประกาศ `barcode_ui` (Google code scanner) ไว้แล้ว → รวมเป็นค่าเดียวและให้ค่าของแอปชนะตอน merge manifest
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(
      app,
      'com.google.mlkit.vision.DEPENDENCIES',
      'barcode_ui,barcode',
    );
    const item = app['meta-data'].find(
      (m) => m.$['android:name'] === 'com.google.mlkit.vision.DEPENDENCIES',
    );
    item.$['tools:replace'] = 'android:value';
    c.modResults.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    return c;
  });
};
