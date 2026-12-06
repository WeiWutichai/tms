import { NavigationContainer, DefaultTheme, type Theme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';
import { JobsProvider } from '../jobs/context';
import { MeProvider } from '../me/context';
import { HomeScreen } from '../screens/HomeScreen';
import { JobScreen } from '../screens/JobScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { MeScreen } from '../screens/MeScreen';
import { NotifScreen } from '../screens/NotifScreen';
import { PermScreen } from '../screens/PermScreen';
import { QueueScreen } from '../screens/QueueScreen';
import { SessionOverlay } from '../screens/SessionOverlay';
import { SoonScreen } from '../screens/SoonScreen';
import { CameraScreen } from '../screens/exec/CameraScreen';
import { DoneScreen } from '../screens/exec/DoneScreen';
import { EndScreen } from '../screens/exec/EndScreen';
import { FailScreen } from '../screens/exec/FailScreen';
import { LoadScreen } from '../screens/exec/LoadScreen';
import { PodScreen } from '../screens/exec/PodScreen';
import { WaitScreen } from '../screens/exec/WaitScreen';
import { AdvScreen } from '../screens/ops/AdvScreen';
import { DvirScreen } from '../screens/ops/DvirScreen';
import { ExpScreen } from '../screens/ops/ExpScreen';
import { IssueScreen } from '../screens/ops/IssueScreen';
import { NewJobScreen } from '../screens/ops/NewJobScreen';
import { useApp } from '../session/context';
import { color } from '../theme';
import { navigationRef } from './ref';
import type { RootStackParamList } from './types';

export type { RootStackParamList } from './types';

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

/**
 * จอตามสถานะการเข้าใช้ (src/session/controller.ts): ยังไม่เข้าสู่ระบบ = M1 · ยังไม่ผ่าน M10 = M10 · ผ่านแล้ว = M2
 * (กำหนดชุดจอตามสถานะ — กดย้อนกลับจาก M2 ไป M1/M10 ไม่ได้) · dialog S5 / บังคับอัปเดต ทับทุกจอ
 */
export function RootNavigator({ gallery = galleryEnabled() }: { gallery?: boolean }) {
  const { snap } = useApp();
  const showGallery = gallery && GalleryScreen !== null;
  if (snap.phase === 'booting' && !showGallery) return <View style={s.boot} testID="screen-boot" />;
  const nav = (
    <NavigationContainer ref={navigationRef} theme={theme}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {showGallery && GalleryScreen ? (
          <Stack.Screen name="Gallery" component={GalleryScreen} />
        ) : snap.phase === 'ready' ? (
          <>
            <Stack.Screen name="Home" component={HomeScreen} />
            <Stack.Screen name="Job" component={JobScreen} />
            <Stack.Screen name="Soon" component={SoonScreen} />
            {/* P2D-ST4 งานหน้างาน: M12 / M14 / M4 / M13 / M5 / M16 + จอกล้อง */}
            <Stack.Screen name="Load" component={LoadScreen} />
            <Stack.Screen name="Wait" component={WaitScreen} />
            <Stack.Screen name="Pod" component={PodScreen} />
            <Stack.Screen name="Fail" component={FailScreen} />
            <Stack.Screen name="Done" component={DoneScreen} options={{ gestureEnabled: false }} />
            <Stack.Screen name="End" component={EndScreen} />
            <Stack.Screen name="Camera" component={CameraScreen} />
            <Stack.Screen name="Queue" component={QueueScreen} />
            <Stack.Screen name="Notif" component={NotifScreen} />
            <Stack.Screen name="Me" component={MeScreen} options={{ animation: 'none' }} />
            <Stack.Screen name="Perm" component={PermScreen} />
            <Stack.Screen name="Issue" component={IssueScreen} />
            <Stack.Screen name="Adv" component={AdvScreen} />
            <Stack.Screen name="Exp" component={ExpScreen} />
            <Stack.Screen name="Dvir" component={DvirScreen} />
            <Stack.Screen name="NewJob" component={NewJobScreen} />
          </>
        ) : snap.phase === 'perm' ? (
          <Stack.Screen name="Perm" component={PermScreen} />
        ) : (
          <Stack.Screen name="Login" component={LoginScreen} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
  return (
    <View style={s.root}>
      {/* M2/M3 ใช้ข้อมูลงานชุดเดียวกัน (store ต่อ session) — มีเฉพาะชุดจอ "ready" */}
      {snap.phase === 'ready' && !showGallery ? (
        <JobsProvider>
          <MeProvider>{nav}</MeProvider>
        </JobsProvider>
      ) : (
        nav
      )}
      <SessionOverlay />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  boot: { flex: 1, backgroundColor: color.screenBg },
});
