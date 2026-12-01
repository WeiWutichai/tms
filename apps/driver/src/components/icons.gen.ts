// สร้างอัตโนมัติโดย scripts/gen-icons.mjs จาก lucide 0.460.0 — อย่าแก้มือ
export type IconChild = readonly [string, Readonly<Record<string, string | number>>];

export const ICON_NODES = {
  truck: [
    ['path', { d: 'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2' }],
    ['path', { d: 'M15 18H9' }],
    [
      'path',
      { d: 'M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14' },
    ],
    ['circle', { cx: '17', cy: '18', r: '2' }],
    ['circle', { cx: '7', cy: '18', r: '2' }],
  ],
  'message-square': [
    ['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }],
  ],
} as const satisfies Record<string, readonly IconChild[]>;

export type IconName = keyof typeof ICON_NODES;
