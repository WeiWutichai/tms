import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { RootNavigator } from './src/navigation/RootNavigator';
import { color, fontAssets } from './src/theme';

/** แอปคนขับ (P2D-ST1-T01 โครงแอป) — ฟอนต์ bundle ในแอป โหลดเสร็จก่อนแสดงจอ (ใช้ offline ได้) */
export default function App() {
  const [loaded, error] = useFonts(fontAssets);
  if (!loaded && !error) return <View style={{ flex: 1, backgroundColor: color.screenBg }} />;
  return (
    <SafeAreaProvider>
      {/* แถบสถานะพื้นขาวตามต้นแบบ (status bar ของกรอบจอ background:#FFFFFF) — Android แสดงแบบ edge-to-edge จึงทาสีด้วย safe area ด้านบน */}
      <SafeAreaView edges={['top']} style={{ backgroundColor: color.surface }} />
      <StatusBar style="dark" />
      <RootNavigator />
    </SafeAreaProvider>
  );
}
