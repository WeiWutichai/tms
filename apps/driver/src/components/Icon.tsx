import type { ComponentType } from 'react';
import Svg, { Circle, Ellipse, Line, Path, Polygon, Polyline, Rect } from 'react-native-svg';
import { ICON_NODES, type IconName } from './icons.gen';

/**
 * ไอคอนตามชื่อ kebab-case ของต้นแบบ (`<lu-i n="truck" s="22">`) — ชุดเดียวกับต้นแบบ (lucide 0.460.0, เส้น 2px)
 * วาดจาก icon node ด้วย react-native-svg (เทียบ packages/ui/src/Icon.tsx ของเว็บ) · bundle เฉพาะไอคอนที่ใช้ (icons.gen.ts)
 */
// attrs ของ lucide เป็น string/number ล้วน (d, cx, r, points ...) จึงส่งต่อเป็น props ของ element svg ได้ตรง ๆ
const TAGS = {
  path: Path,
  circle: Circle,
  ellipse: Ellipse,
  line: Line,
  polygon: Polygon,
  polyline: Polyline,
  rect: Rect,
} as unknown as Record<string, ComponentType<Record<string, string | number>> | undefined>;

export function Icon({ n, s = 24, color }: { n: IconName; s?: number; color: string }) {
  return (
    <Svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessible={false}
      testID={`icon-${n}`}
    >
      {ICON_NODES[n].map(([tag, attrs], i) => {
        const C = TAGS[tag];
        return C ? <C key={i} {...attrs} /> : null;
      })}
    </Svg>
  );
}
