import { NavigationContainer, DefaultTheme, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { ComponentType } from 'react';
import { LoginScreen } from '../screens/LoginScreen';
import { color } from '../theme';

/** รายชื่อจอ (M1–M18 ตามต้นแบบ — เพิ่มทีละงานใน backlog เฟส 2) */
export type RootStackParamList = {
  Login: undefined;
  Gallery: undefined;
};

/** จอ gallery ของ component (P2D-ST1-T02) — dev เท่านั้น: `EXPO_PUBLIC_DRIVER_GALLERY=1 pnpm --filter @tms/driver start` */
export function galleryEnabled(
  flag: string | undefined = process.env.EXPO_PUBLIC_DRIVER_GALLERY,
  dev: boolean = __DEV__,
): boolean {
  return dev && flag === '1';
}

/**
 * จอ gallery ไม่ถูก import ใน release: Metro แทน __DEV__ เป็น false แล้วตัด require ทิ้งก่อนเก็บ dependency
 * (scripts/check-bundle.mjs ตรวจ bundle production ทุกครั้งที่ build — ต้องไม่มี gallery)
 */
const GalleryScreen: ComponentType | null = __DEV__
  ? (require('../dev/GalleryScreen') as typeof import('../dev/GalleryScreen')).GalleryScreen
  : null;

const Stack = createNativeStackNavigator<RootStackParamList>();

const theme: Theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: color.accent,
    background: color.screenBg,
    card: color.surface,
    text: color.text,
    border: color.lineSoft,
    notification: color.err,
  },
};

export function RootNavigator({ gallery = galleryEnabled() }: { gallery?: boolean }) {
  const showGallery = gallery && GalleryScreen !== null;
  return (
    <NavigationContainer theme={theme}>
      <Stack.Navigator
        initialRouteName={showGallery ? 'Gallery' : 'Login'}
        screenOptions={{ headerShown: false }}
      >
        <Stack.Screen name="Login" component={LoginScreen} />
        {showGallery && GalleryScreen ? (
          <Stack.Screen name="Gallery" component={GalleryScreen} />
        ) : null}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
