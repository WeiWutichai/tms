import { createNavigationContainerRef } from '@react-navigation/native';
import type { RootStackParamList } from './types';

/** เปิดจอจากนอก component (แตะการแจ้งเตือน push → M18 — P2D-ST2-T06) */
export const navigationRef = createNavigationContainerRef<RootStackParamList>();
