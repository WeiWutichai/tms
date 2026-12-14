import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { RootNavigator } from './src/navigation/RootNavigator';
import { AppProvider } from './src/session/context';
import type { AppController } from './src/session/controller';
import { color, fontAssets } from './src/theme';

/** แอปคนขับบนเครื่องจริง — controller ต่อ secure storage / SQLCipher / สิทธิ์ของเครื่อง (src/session/device.ts) */
export default function App() {
  const [app] = useState<AppController>(() =>
    (require('./src/session/device') as typeof import('./src/session/device')).createDeviceApp(),
  );
  return <AppRoot app={app} />;
}

/**
 * ฟอนต์ bundle ในแอป โหลดเสร็จก่อนแสดงจอ (ใช้ offline ได้)
 * `app` = controller การเข้าใช้ (P2D-ST3-T02) — test ส่งตัวที่ต่อ transport ปลอม (src/session/testing.ts)
 */
export function AppRoot({ app }: { app: AppController }) {
  useEffect(() => {
    void app.boot();
  }, [app]);
  const [loaded, error] = useFonts(fontAssets);
  if (!loaded && !error) return <View style={{ flex: 1, backgroundColor: color.screenBg }} />;
  return (
    // ราก gesture ของ native (react-native-gesture-handler) — ช่องลายเซ็นแย่งนิ้วจาก ScrollView บน UI thread ได้ต้องอยู่ใต้ view นี้
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {/* แถบสถานะพื้นขาวตามต้นแบบ (status bar ของกรอบจอ background:#FFFFFF) — Android แสดงแบบ edge-to-edge จึงทาสีด้วย safe area ด้านบน */}
        <SafeAreaView edges={['top']} style={{ backgroundColor: color.surface }} />
        <StatusBar style="dark" />
        <AppProvider app={app}>
          <RootNavigator />
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
