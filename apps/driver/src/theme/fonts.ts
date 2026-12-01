import { IBMPlexSansThaiLooped_400Regular } from '@expo-google-fonts/ibm-plex-sans-thai-looped/400Regular';
import { IBMPlexSansThaiLooped_500Medium } from '@expo-google-fonts/ibm-plex-sans-thai-looped/500Medium';
import { IBMPlexSansThaiLooped_600SemiBold } from '@expo-google-fonts/ibm-plex-sans-thai-looped/600SemiBold';
import { fontFamily } from './tokens';

/** ไฟล์ฟอนต์ที่ bundle ในแอป (น้ำหนัก 400/500/600 ตาม Google Fonts URL ของต้นแบบ) — ส่งเข้า useFonts() */
export const fontAssets = {
  [fontFamily.regular]: IBMPlexSansThaiLooped_400Regular,
  [fontFamily.medium]: IBMPlexSansThaiLooped_500Medium,
  [fontFamily.semibold]: IBMPlexSansThaiLooped_600SemiBold,
};
